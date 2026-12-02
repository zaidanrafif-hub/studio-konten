"use strict";
// Uji mesin publikasi dengan platform tiruan. Tidak ada panggilan jaringan, tidak ada unggahan publik.
const test = require("node:test");
const assert = require("node:assert/strict");

const { processJob, runOnce, PENDING_MAX_MS } = require("../publishing/engine.cjs");
const { getAdapter } = require("../publishing/providers/index.cjs");
const { BLOCKED_PREFIX, PublishError } = require("../publishing/errors.cjs");
const { setup, drain, jobOf, GOOD_VIDEO, SECRET_TOKENS } = require("./helpers/fixtures.cjs");

const outcomes = (rs) => rs.map((r) => r.outcome);

// ---------------------------------------------------------------- jalur sukses
for (const platform of ["instagram", "tiktok", "youtube"]) {
  test(`${platform}: jalur sukses menghasilkan satu postingan dan status published`, async () => {
    const ctx = setup({ platform });
    const rs = await drain(ctx);
    assert.deepEqual(outcomes(rs), ["published"]);
    const j = jobOf(ctx);
    assert.equal(j.status, "published");
    assert.equal(j.step, "done");
    assert.equal(j.locked_at, null);
    assert.equal(ctx.db.posts.length, 1);
    assert.equal(ctx.db.posts[0].platform, platform);
    assert.equal(ctx.db.posts[0].job_id, j.id);
    assert.equal(ctx.db.posts[0].visibility, "public");
    assert.deepEqual(ctx.mock.calls, ["upload", "publish"]);
  });
}

test("runOnce mengembalikan null bila antrean kosong", async () => {
  const ctx = setup({ job: { status: "draft" } });
  assert.equal(await runOnce(ctx.deps, "w1"), null);
});

// ---------------------------------------------------------------- retry + backoff
test("gagal sementara: dicoba lagi dengan exponential backoff 30s lalu 60s, lalu berhasil", async () => {
  const ctx = setup({ mock: { failUpload: 2 } });
  const first = await runOnce(ctx.deps, "w1");
  assert.equal(first.outcome, "retry");
  assert.equal(first.delaySec, 30);
  let j = jobOf(ctx);
  assert.equal(j.status, "scheduled");
  assert.equal(j.attempts, 1);
  assert.equal(j.last_error_code, "NETWORK");
  assert.equal(j.locked_at, null);
  assert.equal(new Date(j.next_attempt_at).getTime(), ctx.clock.now().getTime() + 30_000);

  // Belum waktunya: tidak boleh diambil.
  assert.equal(await runOnce(ctx.deps, "w1"), null);
  ctx.clock.advanceSec(29);
  assert.equal(await runOnce(ctx.deps, "w1"), null);
  ctx.clock.advanceSec(1);

  const second = await runOnce(ctx.deps, "w1");
  assert.equal(second.outcome, "retry");
  assert.equal(second.delaySec, 60);
  ctx.clock.advanceSec(60);

  const third = await runOnce(ctx.deps, "w1");
  assert.equal(third.outcome, "published");
  j = jobOf(ctx);
  assert.equal(j.status, "published");
  assert.equal(j.last_error, null, "galat lama harus dibersihkan setelah berhasil");
  assert.equal(ctx.db.posts.length, 1);
});

test("riwayat percobaan dan log tercatat lengkap", async () => {
  const ctx = setup({ mock: { failUpload: 1 } });
  await drain(ctx);
  assert.deepEqual(ctx.db.attempts.map((a) => a.outcome), ["retry", "published"]);
  assert.deepEqual(ctx.db.attempts.map((a) => a.attempt_no), [1, 2]);
  assert.equal(ctx.db.attempts[0].ok, false);
  assert.equal(ctx.db.attempts[0].error_code, "NETWORK");
  assert.equal(ctx.db.attempts[1].ok, true);
  assert.ok(ctx.db.attempts.every((a) => a.finished_at), "setiap percobaan harus punya waktu selesai");
  assert.ok(ctx.db.logs.some((l) => l.level === "warn" && /coba lagi/.test(l.message)));
  assert.ok(ctx.db.logs.some((l) => l.level === "info" && /Terbit/.test(l.message)));
  assert.ok(ctx.db.logs.every((l) => l.job_id === ctx.job.id && l.user_id === "u1"));
});

test("batas percobaan habis: job menjadi failed dan tidak dicoba lagi", async () => {
  const ctx = setup({ mock: { failUpload: 99 }, job: { max_attempts: 3 } });
  const rs = await drain(ctx);
  assert.deepEqual(outcomes(rs), ["retry", "retry", "failed"]);
  const j = jobOf(ctx);
  assert.equal(j.status, "failed");
  assert.equal(j.attempts, 3);
  assert.equal(j.last_error_code, "NETWORK");
  assert.equal(ctx.db.posts.length, 0);
  // Setelah failed, worker tidak boleh mengambilnya lagi.
  ctx.clock.advanceSec(86400);
  assert.equal(await runOnce(ctx.deps, "w1"), null);
});

test("penolakan permanen dari platform: langsung failed tanpa retry", async () => {
  const ctx = setup({ mock: { rejectPermanent: true } });
  const rs = await drain(ctx);
  assert.deepEqual(outcomes(rs), ["failed"]);
  assert.equal(jobOf(ctx).last_error_code, "PLATFORM_REJECTED");
  assert.equal(ctx.db.attempts.length, 1);
  assert.equal(ctx.db.posts.length, 0);
});

test("retryAfterSec dari platform dipakai sebagai jeda (mis. rate limit)", async () => {
  const adapter = { async publish() { throw new PublishError("Terlalu banyak permintaan", { code: "RATE_LIMIT", retryAfterSec: 120 }); } };
  const ctx = setup({ adapter });
  const r = await runOnce(ctx.deps, "w1");
  assert.equal(r.outcome, "retry");
  assert.equal(r.delaySec, 120);
});

test("error tak dikenal dianggap sementara (retry), bukan membunuh job", async () => {
  const adapter = { async publish() { throw new Error("ECONNRESET"); } };
  const ctx = setup({ adapter });
  const r = await runOnce(ctx.deps, "w1");
  assert.equal(r.outcome, "retry");
  assert.equal(jobOf(ctx).last_error, "ECONNRESET");
});

// ---------------------------------------------------------------- validasi
test("validasi gagal: tidak ada panggilan ke platform dan tidak ada retry", async () => {
  const ctx = setup({ platform: "instagram", video: { ...GOOD_VIDEO, seconds: 120 } });
  const rs = await drain(ctx);
  assert.deepEqual(outcomes(rs), ["failed"]);
  const j = jobOf(ctx);
  assert.equal(j.last_error_code, "VALIDATION");
  assert.match(j.last_error, /Durasi/);
  assert.deepEqual(ctx.mock.calls, [], "platform tidak boleh disentuh bila video tidak valid");
});

test("TikTok tanpa pilihan privasi ditolak (tidak ada nilai bawaan)", async () => {
  const ctx = setup({ platform: "tiktok", job: { payload: { caption: "x", hashtags: [] } } });
  await drain(ctx);
  assert.equal(jobOf(ctx).last_error_code, "VALIDATION");
  assert.match(jobOf(ctx).last_error, /privasi/i);
  assert.deepEqual(ctx.mock.calls, []);
});

// ---------------------------------------------------------------- akun & token
test("akun tidak ada: failed ACCOUNT", async () => {
  const ctx = setup({ job: { account_id: "tidak-ada" } });
  await drain(ctx);
  assert.equal(jobOf(ctx).status, "failed");
  assert.equal(jobOf(ctx).last_error_code, "ACCOUNT");
  assert.deepEqual(ctx.mock.calls, []);
});

for (const status of ["expired", "revoked", "error"]) {
  test(`akun berstatus ${status}: failed ACCOUNT, tidak ada unggahan`, async () => {
    const ctx = setup({ account: { status } });
    await drain(ctx);
    assert.equal(jobOf(ctx).last_error_code, "ACCOUNT");
    assert.deepEqual(ctx.mock.calls, []);
  });
}

test("akun sungguhan tanpa token tersimpan: AUTH_INVALID dan akun ditandai expired", async () => {
  const ctx = setup({ account: { is_mock: false }, tokens: null });
  await drain(ctx);
  assert.equal(jobOf(ctx).last_error_code, "AUTH_INVALID");
  assert.equal(ctx.db.accounts.get("acc-1").status, "expired");
  assert.deepEqual(ctx.mock.calls, []);
});

test("akun contoh (is_mock) tidak butuh token", async () => {
  const ctx = setup({ account: { is_mock: true }, tokens: null });
  const rs = await drain(ctx);
  assert.deepEqual(outcomes(rs), ["published"]);
});

test("token hampir kedaluwarsa: diperbarui sebelum mengunggah, lalu berhasil", async () => {
  const ctx = setup({
    account: { is_mock: false, token_expires_at: new Date("2026-11-26T03:00:30Z").toISOString() }, // 30 dtk lagi
    tokens: SECRET_TOKENS,
  });
  const rs = await drain(ctx);
  assert.deepEqual(outcomes(rs), ["published"]);
  assert.deepEqual(ctx.mock.calls, ["refresh", "upload", "publish"]);
  const acc = ctx.db.accounts.get("acc-1");
  assert.equal(acc.status, "connected");
  assert.ok(new Date(acc.token_expires_at) > ctx.clock.now(), "masa berlaku harus diperpanjang");
});

test("pembaruan token gagal: failed AUTH_EXPIRED, akun expired, tidak mengunggah", async () => {
  const ctx = setup({
    account: { is_mock: false, token_expires_at: "2026-11-25T00:00:00Z" },
    tokens: SECRET_TOKENS,
    mock: { refreshFails: true },
  });
  const rs = await drain(ctx);
  assert.deepEqual(outcomes(rs), ["failed"]);
  assert.equal(jobOf(ctx).last_error_code, "AUTH_EXPIRED");
  assert.equal(ctx.db.accounts.get("acc-1").status, "expired");
  assert.deepEqual(ctx.mock.calls, ["refresh"]);
  assert.equal(ctx.db.posts.length, 0);
});

test("token ditolak di tengah publikasi (401): diperbarui sekali lalu dilanjutkan", async () => {
  const ctx = setup({ account: { is_mock: false }, tokens: SECRET_TOKENS, mock: { authExpiredOnce: true } });
  const rs = await drain(ctx);
  assert.deepEqual(outcomes(rs), ["published"]);
  assert.deepEqual(ctx.mock.calls, ["auth-rejected", "refresh", "upload", "publish"]);
  assert.equal(ctx.db.posts.length, 1);
});

test("token tetap ditolak setelah diperbarui: hanya SATU kali refresh, lalu failed", async () => {
  let refreshes = 0;
  const adapter = {
    async publish() { throw new PublishError("401", { code: "AUTH_EXPIRED", retryable: false }); },
    async refresh() { refreshes++; return { tokens: null, expiresAt: "2027-01-01T00:00:00Z" }; },
  };
  const ctx = setup({ account: { is_mock: false }, tokens: SECRET_TOKENS, adapter });
  await drain(ctx);
  assert.equal(refreshes, 1);
  assert.equal(jobOf(ctx).status, "failed");
  assert.equal(jobOf(ctx).last_error_code, "AUTH_EXPIRED");
});

test("refresh yang mengembalikan token baru menyimpannya lewat saveTokens", async () => {
  const adapter = {
    async publish({ tokens }) {
      if (tokens.access_token === "TOKEN-LAMA") throw new PublishError("401", { code: "AUTH_EXPIRED", retryable: false });
      return { status: "published", externalId: "ext-1", visibility: "public" };
    },
    async refresh() { return { tokens: { access_token: "TOKEN-BARU" }, expiresAt: "2027-01-01T00:00:00Z" }; },
  };
  const ctx = setup({ account: { is_mock: false }, tokens: { access_token: "TOKEN-LAMA", refresh_token: "R" }, adapter });
  await drain(ctx);
  assert.equal(jobOf(ctx).status, "published");
  const saved = await ctx.db.getTokens("acc-1");
  assert.equal(saved.access_token, "TOKEN-BARU");
  assert.equal(saved.refresh_token, "R", "refresh token lama dipertahankan bila platform tidak mengirim yang baru");
});

test("token tidak pernah bocor ke log, riwayat percobaan, atau pesan galat", async () => {
  const adapter = { async publish() { throw new PublishError("Gagal unggah", { code: "NETWORK" }); } };
  const ctx = setup({ account: { is_mock: false }, tokens: SECRET_TOKENS, adapter, job: { max_attempts: 2 } });
  await drain(ctx);
  const dump = JSON.stringify({ logs: ctx.db.logs, attempts: ctx.db.attempts, job: jobOf(ctx), posts: ctx.db.posts });
  assert.ok(!dump.includes("SECRET-ACCESS-TOKEN-123"));
  assert.ok(!dump.includes("SECRET-REFRESH-TOKEN-456"));
});

// ---------------------------------------------------------------- integrasi nyata belum tersedia
for (const platform of ["instagram", "tiktok", "youtube"]) {
  test(`${platform}: adapter sungguhan memberi BLOCKED — CREDENTIALS/APPROVAL REQUIRED, bukan klaim berhasil`, async () => {
    const ctx = setup({ platform, account: { is_mock: false }, tokens: SECRET_TOKENS });
    ctx.deps.getAdapter = (a) => getAdapter(a);
    const rs = await drain(ctx);
    assert.deepEqual(outcomes(rs), ["failed"]);
    const j = jobOf(ctx);
    assert.equal(j.status, "failed");
    assert.equal(j.last_error_code, "BLOCKED");
    assert.ok(j.last_error.startsWith(BLOCKED_PREFIX), j.last_error);
    assert.equal(ctx.db.posts.length, 0, "tidak boleh ada postingan palsu");
    assert.equal(ctx.db.attempts.length, 1, "BLOCKED tidak boleh dicoba berulang");
  });
}

// ---------------------------------------------------------------- idempotensi
test("publish putus setelah platform menerima: dicoba lagi TIDAK membuat postingan ganda", async () => {
  const ctx = setup({ mock: { failPublishAfterAccept: 1 } });
  const rs = await drain(ctx);
  assert.deepEqual(outcomes(rs), ["retry", "published"]);
  assert.equal(ctx.mock.posts.length, 1, "platform hanya boleh menerima satu postingan");
  assert.equal(ctx.mock.duplicatePublishAttempts, 0);
  assert.equal(ctx.db.posts.length, 1);
  assert.deepEqual(ctx.mock.calls, ["upload", "publish", "reconcile-found"], "tidak boleh upload/publish ulang");
  assert.equal(ctx.db.posts[0].external_id, ctx.mock.posts[0].id);
});

test("uji pelindung: platform tiruan memang menolak publish ganda (uji idempotensi tidak kosong)", async () => {
  const ctx = setup();
  const adapter = ctx.mock.adapter("instagram");
  const state = {};
  const save = async (p) => Object.assign(state, p);
  const job = { id: "x", idempotency_key: "k", payload: {} };
  await adapter.publish({ job, state, save, account: {} });
  // Meniru adapter naif yang lupa menyimpan externalId lalu publish lagi untuk unggahan yang sama.
  const naive = { uploadId: state.uploadId, processed: true, publishStartedAt: null };
  await assert.rejects(() => adapter.publish({ job, state: naive, save: async () => {}, account: {} }), /sudah dipublikasikan/);
  assert.equal(ctx.mock.duplicatePublishAttempts, 1);
});

test("postingan sudah tercatat tetapi status job belum diperbarui: job ditutup tanpa menyentuh platform", async () => {
  const ctx = setup();
  ctx.db.posts.push({ id: "post-0", job_id: ctx.job.id, platform: "instagram", external_id: "ext-lama", permalink: "https://x/1", visibility: "public", metadata: {} });
  const rs = await drain(ctx);
  assert.deepEqual(outcomes(rs), ["published"]);
  assert.equal(rs[0].reused, true);
  assert.deepEqual(ctx.mock.calls, []);
  assert.equal(ctx.db.posts.length, 1);
  assert.equal(jobOf(ctx).status, "published");
});

test("upsertPost tidak membuat duplikat untuk job yang sama", async () => {
  const ctx = setup();
  const row = { job_id: "j", platform: "instagram", external_id: "e1" };
  await ctx.db.upsertPost(row);
  await ctx.db.upsertPost({ ...row, permalink: "https://x" });
  assert.equal(ctx.db.posts.length, 1);
  assert.equal(ctx.db.posts[0].permalink, "https://x");
});

test("state tahap tersimpan di job, jadi worker baru melanjutkan tanpa mengunggah ulang", async () => {
  const ctx = setup({ mock: { failPublishAfterAccept: 1 } });
  await runOnce(ctx.deps, "worker-A");
  const saved = jobOf(ctx).step_state;
  assert.ok(saved.uploadId && saved.processed && saved.publishStartedAt, JSON.stringify(saved));
  ctx.clock.advanceSec(30);
  const r = await runOnce(ctx.deps, "worker-B");
  assert.equal(r.outcome, "published");
  assert.equal(ctx.mock.calls.filter((c) => c === "upload").length, 1);
});

// ---------------------------------------------------------------- penjadwalan
test("job terjadwal baru diambil setelah waktunya", async () => {
  const ctx = setup();
  const later = new Date(ctx.clock.now().getTime() + 60 * 60 * 1000).toISOString();
  Object.assign(jobOf(ctx), { scheduled_at: later, next_attempt_at: later });
  assert.equal(await runOnce(ctx.deps, "w1"), null);
  ctx.clock.advanceSec(59 * 60);
  assert.equal(await runOnce(ctx.deps, "w1"), null);
  ctx.clock.advanceSec(2 * 60);
  const r = await runOnce(ctx.deps, "w1");
  assert.equal(r.outcome, "published");
  assert.equal(jobOf(ctx).status, "published");
});

test("job terjadwal lebih awal dikerjakan lebih dulu", async () => {
  const ctx = setup();
  const t0 = ctx.clock.now().getTime();
  const a = ctx.db.addJob({ platform: "instagram", payload: jobOf(ctx).payload, scheduled_at: new Date(t0 - 60_000).toISOString(), next_attempt_at: new Date(t0 - 60_000).toISOString() });
  const r = await runOnce(ctx.deps, "w1");
  assert.equal(r.jobId, a.id);
});

for (const status of ["draft", "cancelled", "published", "failed"]) {
  test(`job berstatus ${status} tidak pernah diambil worker`, async () => {
    const ctx = setup({ job: { status } });
    ctx.clock.advanceSec(86400);
    assert.equal(await runOnce(ctx.deps, "w1"), null);
    assert.deepEqual(ctx.mock.calls, []);
  });
}

test("job yang sedang dikunci worker lain tidak diambil; kunci basi (>15 menit) diambil alih", async () => {
  const ctx = setup();
  const lockedAt = (minAgo) => new Date(ctx.clock.now().getTime() - minAgo * 60_000).toISOString();
  Object.assign(jobOf(ctx), { status: "processing", locked_at: lockedAt(5), locked_by: "worker-lain" });
  assert.equal(await runOnce(ctx.deps, "w1"), null, "kunci baru milik worker lain harus dihormati");
  Object.assign(jobOf(ctx), { locked_at: lockedAt(20) });
  const r = await runOnce(ctx.deps, "w1");
  assert.equal(r.outcome, "published", "worker yang mati tidak boleh menahan job selamanya");
  assert.equal(jobOf(ctx).locked_by, null);
});

test("dua worker bergantian: job yang sama tidak diambil dua kali", async () => {
  const ctx = setup();
  const [a, b] = [await ctx.db.claimJob("A"), await ctx.db.claimJob("B")];
  assert.ok(a);
  assert.equal(b, null);
});

// ---------------------------------------------------------------- pemrosesan di sisi platform
test("platform masih memproses: tidak dihitung gagal, dicek ulang sampai selesai", async () => {
  const ctx = setup({ mock: { processingPolls: 3 } });
  const first = await runOnce(ctx.deps, "w1");
  assert.equal(first.outcome, "pending");
  let j = jobOf(ctx);
  assert.equal(j.status, "processing");
  assert.equal(j.step, "processing_platform");
  assert.equal(j.attempts, 0, "menunggu platform bukan percobaan gagal");
  assert.equal(j.locked_at, null);
  assert.ok(j.pending_since);
  assert.equal(await runOnce(ctx.deps, "w1"), null, "belum waktunya cek lagi");

  const rest = await drain(ctx);
  assert.deepEqual(outcomes(rest), ["pending", "pending", "published"]);
  j = jobOf(ctx);
  assert.equal(j.status, "published");
  assert.equal(j.attempts, 0);
  assert.equal(ctx.db.posts.length, 1);
  assert.equal(ctx.mock.calls.filter((c) => c === "upload").length, 1, "tidak mengunggah ulang saat menunggu");
});

test("platform tidak selesai memproses dalam 45 menit: failed TIMEOUT", async () => {
  const ctx = setup({ mock: { processingPolls: 100000 } });
  assert.equal((await runOnce(ctx.deps, "w1")).outcome, "pending");
  ctx.clock.advance(PENDING_MAX_MS + 60_000);
  const r = await runOnce(ctx.deps, "w1");
  assert.equal(r.outcome, "failed");
  assert.equal(jobOf(ctx).last_error_code, "TIMEOUT");
  assert.equal(ctx.db.posts.length, 0);
});

// ---------------------------------------------------------------- aturan platform
test("TikTok belum diaudit: terbit sebagai PRIVAT dan dicatat peringatan, tidak diklaim publik", async () => {
  const ctx = setup({ platform: "tiktok", account: { capabilities: { can_publish_public: false } } });
  await drain(ctx);
  assert.equal(ctx.db.posts[0].visibility, "private");
  const warn = ctx.db.logs.find((l) => l.level === "warn" && /PRIVAT/.test(l.message));
  assert.ok(warn, "harus ada log peringatan privat");
  assert.equal(warn.data.platform, "tiktok");
});

test("payload dikirim apa adanya ke platform (caption, hashtag, privasi, penanda AI)", async () => {
  const ctx = setup({ platform: "tiktok" });
  await drain(ctx);
  assert.deepEqual(ctx.mock.posts[0].payload, jobOf(ctx).payload);
  assert.equal(jobOf(ctx).payload.ai_disclosure, true);
});

test("processJob dapat dipanggil langsung dan mengembalikan hasil terstruktur", async () => {
  const ctx = setup();
  const claimed = await ctx.db.claimJob("w1");
  const r = await processJob(claimed, ctx.deps);
  assert.equal(r.outcome, "published");
  assert.equal(r.post.externalId, ctx.db.posts[0].external_id);
});
