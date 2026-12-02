#!/usr/bin/env node
// Worker publikasi: mengambil job dari antrean `publishing_jobs` dan menerbitkannya lewat mesin publikasi.
//
// Pakai:
//   node worker/publish.mjs          jalan terus, cek antrean tiap 5 detik
//   node worker/publish.mjs --once   kerjakan satu job lalu berhenti
//
// Syarat: Node 20.12+, ffprobe (bagian dari ffmpeg) di PATH.
// Isi worker/.env (JANGAN di-commit, JANGAN dipasang di Vercel):
//   SUPABASE_URL=https://xxxx.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY=...
//   TOKEN_ENCRYPTION_KEY=...   (hanya perlu untuk akun sungguhan; akun contoh tidak memakainya)
//
// Penting: penjadwalan dilakukan worker ini. Job terjadwal baru terbit bila worker sedang menyala.

import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { runOnce } = require("../publishing/engine.cjs");
const { getAdapter } = require("../publishing/providers/index.cjs");
const { createVault } = require("../publishing/vault.cjs");
const { createSupabaseDb } = require("../publishing/supabase-db.cjs");
const { PublishError } = require("../publishing/errors.cjs");

const BUCKET = "konten-aset";
const POLL_MS = 5000;
const ACCOUNT_CHECK_MS = 10 * 60 * 1000;
const CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_VIDEO_BYTES = 300 * 1048576;
const here = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// ffprobe
// ---------------------------------------------------------------------------
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => reject(new PublishError(e.code === "ENOENT" ? `${cmd} tidak ditemukan. Pasang ffmpeg lebih dulu.` : e.message, { code: "TOOLING", retryable: false })));
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new PublishError(`${cmd} gagal (${code}): ${err.slice(-300)}`, { code: "VIDEO_UNREADABLE", retryable: false }))));
  });
}

export function parseProbe(json) {
  const v = json.streams?.find((s) => s.codec_type === "video");
  const a = json.streams?.find((s) => s.codec_type === "audio");
  if (!v) return null;
  const [n, d] = String(v.avg_frame_rate && v.avg_frame_rate !== "0/0" ? v.avg_frame_rate : v.r_frame_rate || "0/1").split("/").map(Number);
  return {
    seconds: Number(json.format?.duration ?? v.duration),
    width: v.width,
    height: v.height,
    fps: d ? n / d : null,
    vcodec: v.codec_name || null,
    acodec: a?.codec_name || null,
    sampleRate: a ? Number(a.sample_rate) : null,
    channels: a?.channels ?? null,
    bytes: Number(json.format?.size) || null,
  };
}

// ---------------------------------------------------------------------------
// Video: diunduh sekali per job lalu dipakai ulang selama menunggu platform memproses.
// ---------------------------------------------------------------------------
export function createVideoSource(db) {
  const cache = new Map(); // key -> { dir, file, meta, at }

  async function get(job) {
    const path = job.payload?.video_path;
    // Pemeriksaan ulang (pertahanan berlapis; service_role melewati RLS): video harus milik konten ini.
    const prefix = `${job.user_id}/${job.content_id}/`;
    if (typeof path !== "string" || path.includes("..") || !path.startsWith(prefix)) {
      throw new PublishError("Video belum tersedia atau bukan milik konten ini. Render video dulu.", { code: "VALIDATION", retryable: false });
    }
    const key = `${job.id}:${path}`;
    let hit = cache.get(key);
    if (!hit) {
      const res = await db.downloadObject(BUCKET, path);
      const len = Number(res.headers.get("content-length") || 0);
      if (len > MAX_VIDEO_BYTES) throw new PublishError("Video terlalu besar (>300 MB).", { code: "VALIDATION", retryable: false });
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_VIDEO_BYTES) throw new PublishError("Video terlalu besar (>300 MB).", { code: "VALIDATION", retryable: false });
      const dir = await mkdtemp(join(tmpdir(), "pub-"));
      const file = join(dir, "video.mp4");
      await writeFile(file, buf);
      let meta = null;
      try {
        meta = parseProbe(JSON.parse(await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file])));
      } catch (e) {
        await rm(dir, { recursive: true, force: true });
        throw e;
      }
      if (!meta) {
        await rm(dir, { recursive: true, force: true });
        throw new PublishError("Berkas ini tidak berisi video yang bisa dibaca.", { code: "VIDEO_UNREADABLE", retryable: false });
      }
      hit = { dir, file, meta };
      cache.set(key, hit);
    }
    hit.at = Date.now();
    return { ...hit.meta, file: hit.file, path, signedUrl: (sec = 3600) => db.signedUrl(BUCKET, path, sec) };
  }

  async function sweep(all = false) {
    for (const [k, v] of cache) {
      if (all || Date.now() - v.at > CACHE_TTL_MS) {
        await rm(v.dir, { recursive: true, force: true });
        cache.delete(k);
      }
    }
  }
  return { get, sweep };
}

// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toLocaleTimeString("id-ID", { hour12: false });

async function main() {
  // WORKER_SKIP_ENV_FILE dipakai uji otomatis agar tidak pernah memuat kunci asli dari worker/.env.
  if (!process.env.WORKER_SKIP_ENV_FILE && existsSync(join(here, ".env"))) process.loadEnvFile(join(here, ".env"));
  const once = process.argv.includes("--once");
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Isi SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY di worker/.env");
  const vault = process.env.TOKEN_ENCRYPTION_KEY ? createVault(process.env.TOKEN_ENCRYPTION_KEY) : null;
  const db = createSupabaseDb({ url, serviceKey: key, vault });
  const video = createVideoSource(db);
  const deps = { db, getAdapter: (account) => getAdapter(account), getVideo: (job) => video.get(job) };
  const workerId = `publish-${process.pid}`;

  let stop = false;
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stop = true; console.log("\nBerhenti setelah job ini selesai…"); });

  console.log(`[${stamp()}] Worker publikasi siap (${vault ? "brankas token aktif" : "tanpa TOKEN_ENCRYPTION_KEY: hanya akun contoh"}). Ctrl+C untuk berhenti.`);
  let lastCheck = 0;
  while (!stop) {
    if (Date.now() - lastCheck > ACCOUNT_CHECK_MS) {
      lastCheck = Date.now();
      try {
        const dead = await db.expireDeadAccounts();
        if (dead.length) console.log(`[${stamp()}] ${dead.length} akun ditandai kedaluwarsa.`);
        await video.sweep();
      } catch (e) { console.error(`[${stamp()}] Pemantauan akun gagal: ${e.message}`); }
    }
    let r = null;
    try {
      r = await runOnce(deps, workerId);
    } catch (e) {
      // Biasanya database tidak terjangkau. Job yang terkunci akan diambil ulang otomatis (kunci basi 15 menit).
      console.error(`[${stamp()}] Worker error: ${e.message}`);
    }
    if (r) {
      const extra = r.error ? ` (${r.error.code}: ${r.error.message})` : r.delaySec ? ` (cek lagi ${r.delaySec} dtk)` : "";
      console.log(`[${stamp()}] job ${String(r.jobId).slice(0, 8)} → ${r.outcome}${extra}`);
      if (once) break;
      continue;
    }
    if (once) { console.log("Tidak ada job siap."); break; }
    await sleep(POLL_MS);
  }
  await video.sweep(true);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
