"use strict";
// Database dalam memori + jam palsu untuk menguji mesin publikasi tanpa Supabase.
// `claimJob` meniru syarat fungsi SQL publishing_claim_job (supabase/migrations/002_publishing.sql);
// kebenaran fungsi SQL-nya sendiri diuji terpisah di tests/sql (Postgres sungguhan).

const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));

function makeClock(startIso = "2026-11-26T03:00:00Z") {
  let t = new Date(startIso).getTime();
  return {
    now: () => new Date(t),
    advance(ms) { t += ms; },
    advanceSec(s) { t += s * 1000; },
    iso: () => new Date(t).toISOString(),
  };
}

class MemoryDb {
  constructor(clock) {
    this.clock = clock;
    this.jobs = new Map();
    this.accounts = new Map();
    this.tokens = new Map();
    this.attempts = [];
    this.logs = [];
    this.posts = [];
    this._seq = 0;
  }

  // ---- penyiapan data uji ----
  addAccount(a) { this.accounts.set(a.id, clone(a)); return this.accounts.get(a.id); }
  setTokens(accountId, t) { this.tokens.set(accountId, clone(t)); }
  addJob(j) {
    const now = this.clock.iso();
    const row = {
      id: `job-${++this._seq}`, user_id: "u1", content_id: "c1", account_id: "acc-1", platform: "instagram",
      status: "scheduled", step: "queued", step_state: {}, attempts: 0, max_attempts: 5,
      next_attempt_at: now, pending_since: null, locked_at: null, locked_by: null, last_error: null, last_error_code: null,
      idempotency_key: `idem-${this._seq}`, scheduled_at: now, created_at: now, payload: {}, ...clone(j),
    };
    this.jobs.set(row.id, row);
    return row;
  }

  // ---- antarmuka yang dipakai engine ----
  async addAttempt(row) { const id = this.attempts.length + 1; this.attempts.push({ id, ok: null, outcome: null, ...clone(row) }); return id; }
  async finishAttempt(id, patch) { Object.assign(this.attempts.find((a) => a.id === id), clone(patch)); }
  async addLog(row) { this.logs.push({ id: this.logs.length + 1, created_at: this.clock.iso(), ...clone(row) }); }
  async getPostByJob(jobId) { return clone(this.posts.find((p) => p.job_id === jobId)) || null; }
  async upsertPost(row) {
    // Meniru constraint unik pada published_posts: job_id, dan (platform, external_id).
    const i = this.posts.findIndex((p) => p.job_id === row.job_id);
    if (i >= 0) this.posts[i] = { ...this.posts[i], ...clone(row) };
    else {
      if (this.posts.some((p) => p.platform === row.platform && p.external_id === row.external_id)) throw new Error("unique violation (platform, external_id)");
      this.posts.push({ id: `post-${this.posts.length + 1}`, ...clone(row) });
    }
  }
  async updateJob(id, patch) { Object.assign(this.jobs.get(id), clone(patch)); }
  async getAccount(id) { return clone(this.accounts.get(id)) || null; }
  async updateAccount(id, patch) { Object.assign(this.accounts.get(id), clone(patch)); }
  async getTokens(accountId) { return clone(this.tokens.get(accountId)) || null; }
  async saveTokens(accountId, t) { this.tokens.set(accountId, clone(t)); }

  async claimJob(workerId, staleMinutes = 15) {
    const now = this.clock.now().getTime();
    const ts = (v) => new Date(v).getTime();
    const ready = [...this.jobs.values()]
      .filter((j) =>
        (j.status === "scheduled" && ts(j.scheduled_at || j.created_at) <= now && ts(j.next_attempt_at) <= now) ||
        (j.status === "processing" && j.locked_at == null && ts(j.next_attempt_at) <= now) ||
        (j.status === "processing" && j.locked_at != null && ts(j.locked_at) < now - staleMinutes * 60e3))
      .sort((a, b) => ts(a.scheduled_at || a.created_at) - ts(b.scheduled_at || b.created_at));
    const j = ready[0];
    if (!j) return null;
    j.status = "processing";
    j.locked_at = this.clock.iso();
    j.locked_by = workerId;
    return clone(j);
  }
}

module.exports = { MemoryDb, makeClock, clone };
