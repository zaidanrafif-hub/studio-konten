"use strict";
// Menguji KONTRAK permintaan lapisan REST (jalur, filter, header, enkripsi). Bukan uji terhadap Supabase sungguhan.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createSupabaseDb } = require("../publishing/supabase-db.cjs");
const { createVault } = require("../publishing/vault.cjs");

const KEY = "SERVICE-KEY-UNTUK-UJI";
const URL_ = "https://proyek.supabase.co";

function fake(responder) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const c = { url, method: init.method || "GET", headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(c);
    const r = (await responder(c)) ?? { status: 200, json: [] };
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => (r.json === undefined ? "" : JSON.stringify(r.json)), json: async () => r.json, headers: new Map() };
  };
  return { calls, fetchImpl };
}
const mk = (responder, vault) => { const f = fake(responder); return { ...f, db: createSupabaseDb({ url: URL_ + "/", serviceKey: KEY, vault, fetchImpl: f.fetchImpl }) }; };

test("kunci service_role hanya dikirim sebagai header, tidak pernah di URL atau body", async () => {
  const { db, calls } = mk(() => ({ status: 200, json: [{ id: 7 }] }));
  await db.addAttempt({ job_id: "j", user_id: "u", attempt_no: 1 });
  await db.addLog({ user_id: "u", job_id: "j", level: "info", message: "x", data: {} });
  for (const c of calls) {
    assert.equal(c.headers.apikey, KEY);
    assert.equal(c.headers.Authorization, `Bearer ${KEY}`);
    assert.ok(!c.url.includes(KEY));
    assert.ok(!JSON.stringify(c.body || {}).includes(KEY));
  }
});

test("addAttempt mengembalikan id dan meminta representasi", async () => {
  const { db, calls } = mk(() => ({ status: 201, json: [{ id: 42 }] }));
  assert.equal(await db.addAttempt({ job_id: "j" }), 42);
  assert.equal(calls[0].url, `${URL_}/rest/v1/publishing_attempts`);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers.Prefer, "return=representation");
});

test("updateJob dan finishAttempt memakai PATCH dengan filter id yang di-encode", async () => {
  const { db, calls } = mk(() => ({ status: 204, json: undefined }));
  await db.updateJob("a/b?c", { status: "failed" });
  await db.finishAttempt(5, { ok: true });
  assert.equal(calls[0].url, `${URL_}/rest/v1/publishing_jobs?id=eq.a%2Fb%3Fc`);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[1].url, `${URL_}/rest/v1/publishing_attempts?id=eq.5`);
});

test("upsertPost memakai on_conflict=job_id (satu job = satu postingan)", async () => {
  const { db, calls } = mk(() => ({ status: 201, json: undefined }));
  await db.upsertPost({ job_id: "j", external_id: "e" });
  assert.equal(calls[0].url, `${URL_}/rest/v1/published_posts?on_conflict=job_id`);
  assert.match(calls[0].headers.Prefer, /resolution=merge-duplicates/);
});

test("claimJob memanggil RPC dan menerima baris pertama atau null", async () => {
  let rows = [{ id: "j1" }];
  const { db, calls } = mk(() => ({ status: 200, json: rows }));
  assert.deepEqual(await db.claimJob("w1", 10), { id: "j1" });
  assert.equal(calls[0].url, `${URL_}/rest/v1/rpc/publishing_claim_job`);
  assert.deepEqual(calls[0].body, { p_worker: "w1", p_stale_minutes: 10 });
  rows = [];
  assert.equal(await db.claimJob("w1"), null);
});

test("galat database dilaporkan dengan status, tanpa membocorkan kunci", async () => {
  const { db } = mk(() => ({ status: 401, json: { message: "JWT invalid" } }));
  await assert.rejects(() => db.updateJob("j", {}), (e) => /401/.test(e.message) && !e.message.includes(KEY));
});

test("token dienkripsi sebelum dikirim ke database dan didekripsi saat dibaca", async () => {
  const vault = createVault(crypto.randomBytes(32).toString("base64"));
  let stored = null;
  const { db, calls } = mk((c) => {
    if (c.method === "POST") { stored = c.body; return { status: 201, json: undefined }; }
    return { status: 200, json: [stored] };
  }, vault);
  await db.saveTokens("acc-1", { access_token: "AKSES-RAHASIA", refresh_token: "REFRESH-RAHASIA" });
  const sent = JSON.stringify(calls[0].body);
  assert.ok(!sent.includes("AKSES-RAHASIA") && !sent.includes("REFRESH-RAHASIA"), "plaintext tidak boleh keluar dari server");
  assert.match(calls[0].url, /social_account_tokens\?on_conflict=account_id/);
  assert.deepEqual(await db.getTokens("acc-1"), { access_token: "AKSES-RAHASIA", refresh_token: "REFRESH-RAHASIA" });
});

test("token terikat ke akun: baris dipindah ke akun lain gagal dibuka (VAULT, tidak retry)", async () => {
  const vault = createVault(crypto.randomBytes(32).toString("base64"));
  const row = { access_token_enc: vault.encrypt("x", "acc-1"), refresh_token_enc: null };
  const { db } = mk(() => ({ status: 200, json: [row] }), vault);
  await assert.rejects(() => db.getTokens("acc-2"), (e) => e.code === "VAULT" && e.retryable === false);
});

test("tanpa TOKEN_ENCRYPTION_KEY: membuka token gagal jelas, tetapi tanpa baris token tidak error", async () => {
  const none = mk(() => ({ status: 200, json: [] }), null);
  assert.equal(await none.db.getTokens("a"), null);
  const has = mk(() => ({ status: 200, json: [{ access_token_enc: "v1.a.b.c" }] }), null);
  await assert.rejects(() => has.db.getTokens("a"), (e) => e.code === "VAULT" && /TOKEN_ENCRYPTION_KEY/.test(e.message));
});

test("expireDeadAccounts hanya menyentuh akun sungguhan yang lewat reconnect_by dan menulis log", async () => {
  const { db, calls } = mk((c) => c.method === "PATCH"
    ? { status: 200, json: [{ id: "a1", user_id: "u1", platform: "tiktok", username: "budi" }] }
    : { status: 201, json: undefined });
  const dead = await db.expireDeadAccounts(new Date("2026-11-26T00:00:00Z"));
  assert.equal(dead.length, 1);
  assert.match(calls[0].url, /social_accounts\?status=eq\.connected&is_mock=eq\.false&reconnect_by=lt\.2026-11-26T00%3A00%3A00\.000Z/);
  assert.deepEqual(calls[0].body.status, "expired");
  const log = calls.find((c) => c.url.endsWith("publication_logs"));
  assert.equal(log.body.user_id, "u1");
  assert.equal(log.body.job_id, null);
  assert.match(log.body.message, /tiktok @budi/);
});

test("signedUrl membentuk URL lengkap dari respons relatif", async () => {
  const { db, calls } = mk(() => ({ status: 200, json: { signedURL: "/object/sign/konten-aset/u/c/v.mp4?token=abc" } }));
  assert.equal(await db.signedUrl("konten-aset", "u/c/v.mp4", 600), `${URL_}/storage/v1/object/sign/konten-aset/u/c/v.mp4?token=abc`);
  assert.equal(calls[0].url, `${URL_}/storage/v1/object/sign/konten-aset/u/c/v.mp4`);
  assert.deepEqual(calls[0].body, { expiresIn: 600 });
});

test("tanpa URL atau kunci: gagal sejak awal", () => {
  assert.throws(() => createSupabaseDb({ url: "", serviceKey: "k" }), /wajib diisi/);
  assert.throws(() => createSupabaseDb({ url: "https://x", serviceKey: "" }), /wajib diisi/);
});
