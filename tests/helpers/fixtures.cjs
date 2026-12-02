"use strict";
// Perakitan lingkungan uji: jam palsu, database memori, platform tiruan, dan akun/job contoh.

const { MemoryDb, makeClock } = require("./memory-db.cjs");
const { MockPlatform } = require("../../publishing/providers/mock.cjs");
const { runOnce } = require("../../publishing/engine.cjs");

const GOOD_VIDEO = { seconds: 30, width: 1080, height: 1920, fps: 30 };

const PAYLOADS = {
  instagram: { caption: "Halo dunia", hashtags: ["#konten", "tips"], ai_disclosure: true },
  tiktok: { caption: "Halo dunia", hashtags: ["tips"], privacy: "SELF_ONLY", ai_disclosure: true },
  youtube: { title: "Judul Shorts", description: "Deskripsi singkat", hashtags: ["shorts"], privacy: "private", ai_disclosure: true },
};

const SECRET_TOKENS = { access_token: "SECRET-ACCESS-TOKEN-123", refresh_token: "SECRET-REFRESH-TOKEN-456" };

function setup({ platform = "instagram", mock = {}, account = {}, job = {}, video = GOOD_VIDEO, tokens = null, random = () => 0.5, adapter = null } = {}) {
  const clock = makeClock();
  const db = new MemoryDb(clock);
  const platformMock = new MockPlatform({ ...mock, now: clock.now });
  const acc = db.addAccount({
    id: "acc-1", user_id: "u1", platform, is_mock: true, status: "connected", token_expires_at: null, capabilities: {}, ...account,
  });
  if (tokens) db.setTokens(acc.id, tokens);
  const j = db.addJob({ platform, payload: PAYLOADS[platform], ...job });
  const deps = {
    db,
    getAdapter: (a) => adapter || platformMock.adapter(a.platform),
    getVideo: async () => video,
    now: clock.now,
    random,
  };
  return { clock, db, mock: platformMock, deps, job: j, account: acc };
}

// Jalankan worker sampai job selesai: bila belum waktunya, majukan jam sampai next_attempt_at.
async function drain(ctx, { max = 40, workerId = "w1" } = {}) {
  const results = [];
  for (let i = 0; i < max; i++) {
    const r = await runOnce(ctx.deps, workerId);
    if (r) { results.push(r); continue; }
    const j = ctx.db.jobs.get(ctx.job.id);
    if (!["scheduled", "processing"].includes(j.status)) break;
    const wait = new Date(j.next_attempt_at).getTime() - ctx.clock.now().getTime();
    if (wait <= 0) break; // tidak bisa diambil karena alasan lain; hindari loop tak berujung
    ctx.clock.advance(wait);
  }
  return results;
}

const jobOf = (ctx) => ctx.db.jobs.get(ctx.job.id);

module.exports = { setup, drain, jobOf, GOOD_VIDEO, PAYLOADS, SECRET_TOKENS };
