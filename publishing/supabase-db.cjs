"use strict";
// Lapisan database untuk mesin publikasi, lewat REST Supabase (PostgREST) dengan kunci service_role.
// HANYA untuk server/worker. Jangan pernah diimpor dari kode yang berjalan di browser.
//
// Antarmukanya sama dengan MemoryDb di tests/helpers, jadi mesin yang sama dipakai di uji dan di produksi.
// CATATAN: lapisan ini belum diuji terhadap Supabase sungguhan (hanya terhadap tiruan HTTP di tests/).

const { PublishError } = require("./errors.cjs");

const enc = encodeURIComponent;

function createSupabaseDb({ url, serviceKey, vault = null, fetchImpl = globalThis.fetch, timeoutMs = 20000 }) {
  const base = String(url || "").replace(/\/$/, "");
  if (!base || !serviceKey) throw new Error("SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY wajib diisi.");
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "content-type": "application/json" };

  async function call(method, path, { body, prefer } = {}) {
    const res = await fetchImpl(`${base}/rest/v1/${path}`, {
      method,
      headers: { ...headers, ...(prefer ? { Prefer: prefer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Database ${method} ${path.split("?")[0]} gagal (${res.status}): ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }
  const one = async (path) => (await call("GET", path))?.[0] || null;

  const needVault = () => {
    if (!vault) throw new PublishError("TOKEN_ENCRYPTION_KEY belum diisi di worker/.env, token akun tidak bisa dibuka.", { code: "VAULT", retryable: false });
    return vault;
  };

  return {
    // ---- percobaan & log ----
    async addAttempt(row) {
      const r = await call("POST", "publishing_attempts", { body: row, prefer: "return=representation" });
      return r[0].id;
    },
    async finishAttempt(id, patch) {
      await call("PATCH", `publishing_attempts?id=eq.${enc(id)}`, { body: patch });
    },
    async addLog(row) {
      // Gagal mencatat log tidak boleh menggagalkan publikasi.
      try { await call("POST", "publication_logs", { body: row }); } catch (e) { console.error("Gagal menulis log:", e.message); }
    },

    // ---- hasil terbit (unik per job) ----
    getPostByJob: (jobId) => one(`published_posts?job_id=eq.${enc(jobId)}&select=*&limit=1`),
    async upsertPost(row) {
      await call("POST", "published_posts?on_conflict=job_id", { body: row, prefer: "resolution=merge-duplicates,return=minimal" });
    },

    // ---- job ----
    async updateJob(id, patch) {
      await call("PATCH", `publishing_jobs?id=eq.${enc(id)}`, { body: patch });
    },
    async claimJob(workerId, staleMinutes = 15) {
      const rows = await call("POST", "rpc/publishing_claim_job", { body: { p_worker: workerId, p_stale_minutes: staleMinutes } });
      return Array.isArray(rows) ? rows[0] || null : rows || null;
    },

    // ---- akun & token ----
    getAccount: (id) => one(`social_accounts?id=eq.${enc(id)}&select=*&limit=1`),
    async updateAccount(id, patch) {
      await call("PATCH", `social_accounts?id=eq.${enc(id)}`, { body: patch });
    },
    async getTokens(accountId) {
      const row = await one(`social_account_tokens?account_id=eq.${enc(accountId)}&select=*&limit=1`);
      if (!row) return null;
      const v = needVault();
      try {
        return {
          access_token: v.decrypt(row.access_token_enc, accountId),
          refresh_token: row.refresh_token_enc ? v.decrypt(row.refresh_token_enc, accountId) : null,
        };
      } catch {
        // Kunci salah/berubah: JANGAN menandai akun kedaluwarsa, ini masalah konfigurasi server.
        throw new PublishError("Token tersimpan tidak bisa dibuka. TOKEN_ENCRYPTION_KEY mungkin berbeda dari saat akun dihubungkan.", { code: "VAULT", retryable: false });
      }
    },
    async saveTokens(accountId, tokens) {
      const v = needVault();
      const body = { account_id: accountId, access_token_enc: v.encrypt(tokens.access_token, accountId), updated_at: new Date().toISOString() };
      if (tokens.refresh_token) body.refresh_token_enc = v.encrypt(tokens.refresh_token, accountId);
      await call("POST", "social_account_tokens?on_conflict=account_id", { body, prefer: "resolution=merge-duplicates,return=minimal" });
    },

    // ---- pemantauan akun ----
    // Tandai kedaluwarsa akun sungguhan yang sudah melewati `reconnect_by`, dan beri tahu lewat log.
    async expireDeadAccounts(now = new Date()) {
      const rows = await call("PATCH", `social_accounts?status=eq.connected&is_mock=eq.false&reconnect_by=lt.${enc(now.toISOString())}`, {
        body: { status: "expired", last_checked_at: now.toISOString() }, prefer: "return=representation",
      });
      for (const a of rows || []) {
        await this.addLog({
          user_id: a.user_id, job_id: null, level: "warn",
          message: `Akun ${a.platform}${a.username ? " @" + a.username : ""} sudah kedaluwarsa. Hubungkan ulang agar publikasi bisa jalan.`,
          data: { account_id: a.id },
        });
      }
      return rows || [];
    },

    // ---- penyimpanan (video) ----
    async downloadObject(bucket, path) {
      const res = await fetchImpl(`${base}/storage/v1/object/${bucket}/${path.split("/").map(enc).join("/")}`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }, signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`Gagal mengambil berkas (${res.status}).`);
      return res;
    },
    // URL bertanda tangan berwaktu terbatas, mis. agar Meta/TikTok bisa menarik video dari bucket privat.
    async signedUrl(bucket, path, expiresInSec = 3600) {
      const res = await fetchImpl(`${base}/storage/v1/object/sign/${bucket}/${path.split("/").map(enc).join("/")}`, {
        method: "POST", headers, body: JSON.stringify({ expiresIn: expiresInSec }), signal: AbortSignal.timeout(timeoutMs),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.signedURL) throw new Error(`Gagal membuat URL bertanda tangan (${res.status}).`);
      return j.signedURL.startsWith("http") ? j.signedURL : `${base}/storage/v1${j.signedURL.startsWith("/") ? "" : "/"}${j.signedURL}`;
    },
  };
}

module.exports = { createSupabaseDb };
