"use strict";
// Mesin publikasi: mengerjakan SATU job dari awal sampai selesai atau gagal.
//
// Prinsip:
//  * Idempoten: setiap ID dari platform (upload/container/publish) disimpan di job.step_state SEGERA
//    setelah didapat. Percobaan ulang melanjutkan dari tahap terakhir, tidak memposting ulang.
//  * published_posts unik per job, jadi satu job tidak pernah menghasilkan dua postingan.
//  * Gagal sementara -> dijadwalkan ulang dengan exponential backoff; gagal permanen -> failed.
//  * "Menunggu platform memproses" bukan kegagalan dan tidak menambah hitungan percobaan.
//
// Semua akses dunia luar lewat `deps` (database, adapter, video, jam) supaya bisa diuji dengan mock.

const { PublishError, wrap } = require("./errors.cjs");
const { validate } = require("./rules.cjs");

const BACKOFF_BASE_SEC = 30;
const BACKOFF_MAX_SEC = 3600;
const PENDING_MAX_MS = 45 * 60 * 1000;
const TOKEN_SKEW_MS = 60 * 1000;

// 30 dtk, 1 mnt, 2 mnt, 4 mnt ... maksimal 1 jam, dengan jitter ±20% agar job tidak serentak.
function backoffSeconds(failedAttempts, random = Math.random) {
  const base = Math.min(BACKOFF_MAX_SEC, BACKOFF_BASE_SEC * 2 ** (failedAttempts - 1));
  return Math.round(base * (0.8 + 0.4 * random()));
}

async function processJob(job, deps) {
  const { db } = deps;
  const now = () => (deps.now ? deps.now() : new Date());
  const iso = (d) => d.toISOString();
  const attemptNo = (job.attempts || 0) + 1;
  const attemptId = await db.addAttempt({ job_id: job.id, user_id: job.user_id, attempt_no: attemptNo, step: job.step, started_at: iso(now()) });
  const log = (level, message, data = {}) => db.addLog({ user_id: job.user_id, job_id: job.id, level, message, data });
  const finish = (patch) => db.finishAttempt(attemptId, { finished_at: iso(now()), ...patch });
  const unlock = { locked_at: null, locked_by: null };

  // `state` diubah di tempat (bukan diganti objek baru) supaya adapter, yang memegang referensi yang sama,
  // langsung melihat ID yang baru disimpan.
  const state = { ...(job.step_state || {}) };
  const save = async (patch, step) => {
    Object.assign(state, patch);
    await db.updateJob(job.id, { step_state: { ...state }, ...(step ? { step } : {}) });
  };

  const markPublished = async (post) => {
    const at = iso(now());
    await db.upsertPost({
      user_id: job.user_id, job_id: job.id, content_id: job.content_id, account_id: job.account_id,
      platform: job.platform, external_id: post.externalId, permalink: post.permalink || null,
      visibility: post.visibility || "unknown", metadata: post.metadata || {}, published_at: at,
    });
    await db.updateJob(job.id, { status: "published", step: "done", step_state: state, published_at: at, last_error: null, last_error_code: null, pending_since: null, ...unlock });
  };

  try {
    // Penjaga idempotensi: postingan sudah tercatat tetapi status job belum sempat diperbarui.
    const already = await db.getPostByJob(job.id);
    if (already) {
      await markPublished({ externalId: already.external_id, permalink: already.permalink, visibility: already.visibility, metadata: already.metadata });
      await log("info", "Postingan sudah tercatat sebelumnya; job ditandai selesai tanpa mengunggah ulang.");
      await finish({ ok: true, outcome: "published" });
      return { outcome: "published", reused: true };
    }

    let account = job.account_id ? await db.getAccount(job.account_id) : null;
    if (!account) throw new PublishError("Akun tidak ditemukan atau sudah diputuskan. Hubungkan ulang.", { code: "ACCOUNT", retryable: false });
    if (account.status !== "connected") throw new PublishError(`Akun tidak terhubung (status: ${account.status}). Hubungkan ulang.`, { code: "ACCOUNT", retryable: false });

    const adapter = deps.getAdapter(account);
    const video = await deps.getVideo(job);
    const problems = validate(job.platform, video, job.payload || {}, account);
    if (problems.length) throw new PublishError("Validasi gagal: " + problems.join(" "), { code: "VALIDATION", retryable: false });

    let tokens = null;
    if (!account.is_mock) {
      tokens = await db.getTokens(account.id);
      if (!tokens?.access_token) {
        await db.updateAccount(account.id, { status: "expired" });
        throw new PublishError("Token akun tidak ditemukan atau tidak valid. Hubungkan ulang akun.", { code: "AUTH_INVALID", retryable: false });
      }
    }

    // Perbarui token sekali per percobaan, baik karena hampir kedaluwarsa maupun ditolak platform.
    let refreshed = false;
    const refresh = async () => {
      if (refreshed) throw new PublishError("Token masih ditolak setelah diperbarui. Hubungkan ulang akun.", { code: "AUTH_EXPIRED", retryable: false });
      refreshed = true;
      const dead = async (why) => {
        await db.updateAccount(account.id, { status: "expired" });
        throw new PublishError(`${why} Hubungkan ulang akun.`, { code: "AUTH_EXPIRED", retryable: false });
      };
      if (typeof adapter.refresh !== "function") await dead("Token kedaluwarsa dan platform ini tidak mendukung pembaruan otomatis.");
      if (!account.is_mock && !tokens?.refresh_token) await dead("Token kedaluwarsa dan tidak ada refresh token.");
      let fresh;
      try {
        fresh = await adapter.refresh({ account, tokens });
      } catch (e) {
        await dead(`Gagal memperbarui token (${e.message}).`);
      }
      if (fresh.tokens) {
        tokens = { ...(tokens || {}), ...fresh.tokens };
        await db.saveTokens(account.id, tokens);
      }
      account = { ...account, token_expires_at: fresh.expiresAt };
      await db.updateAccount(account.id, { token_expires_at: fresh.expiresAt, status: "connected", last_checked_at: iso(now()) });
      await log("info", "Token akun diperbarui.");
    };

    if (account.token_expires_at && new Date(account.token_expires_at).getTime() - now().getTime() <= TOKEN_SKEW_MS) await refresh();

    let res;
    for (;;) {
      try {
        res = await adapter.publish({ job, payload: job.payload || {}, state, save, account, tokens, video, log, now });
        break;
      } catch (e) {
        if (e && e.code === "AUTH_EXPIRED" && !refreshed) {
          await refresh();
          continue;
        }
        throw e;
      }
    }

    if (res?.status === "published" && res.externalId) {
      await markPublished(res);
      if (res.visibility === "private") await log("warn", "Terbit sebagai PRIVAT. Akun/aplikasi belum diizinkan memposting publik oleh platform.", { platform: job.platform });
      await log("info", "Terbit.", { externalId: res.externalId, permalink: res.permalink });
      await finish({ ok: true, outcome: "published" });
      return { outcome: "published", post: res };
    }

    if (res?.status === "pending") {
      const since = job.pending_since ? new Date(job.pending_since) : now();
      if (now().getTime() - since.getTime() > PENDING_MAX_MS) {
        throw new PublishError("Platform terlalu lama memproses video (lebih dari 45 menit).", { code: "TIMEOUT", retryable: false });
      }
      const delay = Math.max(5, Number(res.retryAfterSec) || 30);
      await db.updateJob(job.id, {
        status: "processing", step: res.step || "processing_platform", step_state: state, pending_since: iso(since),
        next_attempt_at: iso(new Date(now().getTime() + delay * 1000)), ...unlock,
      });
      await log("info", `Platform masih memproses. Cek lagi dalam ${delay} detik.`);
      await finish({ ok: true, outcome: "pending" });
      return { outcome: "pending", delaySec: delay };
    }

    throw new PublishError("Adapter tidak mengembalikan hasil yang dikenal.", { code: "ADAPTER", retryable: false });
  } catch (raw) {
    const e = wrap(raw);
    const failedAttempts = attemptNo;
    const canRetry = e.retryable && failedAttempts < (job.max_attempts || 5);
    const common = { attempts: failedAttempts, last_error: e.message.slice(0, 500), last_error_code: e.code, step_state: state, ...unlock };
    if (canRetry) {
      const delay = e.retryAfterSec || backoffSeconds(failedAttempts, deps.random);
      await db.updateJob(job.id, { ...common, status: "scheduled", next_attempt_at: iso(new Date(now().getTime() + delay * 1000)) });
      await log("warn", `Gagal (${e.code}): ${e.message}. Percobaan ${failedAttempts}/${job.max_attempts || 5}, coba lagi dalam ${delay} detik.`);
      await finish({ ok: false, outcome: "retry", error: e.message.slice(0, 500), error_code: e.code });
      return { outcome: "retry", delaySec: delay, error: e };
    }
    await db.updateJob(job.id, { ...common, status: "failed" });
    await log("error", `Gagal permanen (${e.code}): ${e.message}`);
    await finish({ ok: false, outcome: "failed", error: e.message.slice(0, 500), error_code: e.code });
    return { outcome: "failed", error: e };
  }
}

// Ambil satu job yang siap lalu kerjakan. Mengembalikan null bila antrean kosong.
async function runOnce(deps, workerId = "worker") {
  const job = await deps.db.claimJob(workerId);
  if (!job) return null;
  return { jobId: job.id, ...(await processJob(job, deps)) };
}

module.exports = { processJob, runOnce, backoffSeconds, BACKOFF_BASE_SEC, BACKOFF_MAX_SEC, PENDING_MAX_MS };
