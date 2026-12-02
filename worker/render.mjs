#!/usr/bin/env node
// Worker render video 9:16 (1080x1920, MP4).
//
// Mengambil antrean "render_jobs" dari Supabase, mengunduh klip dan suara, menyusun video
// dengan ffmpeg (adegan + voice-over + subtitle + musik latar), lalu mengunggah hasilnya.
// Tidak butuh npm install. Syarat: Node 20.12+ dan ffmpeg (dengan libass) di PATH.
//
// Pakai:
//   node worker/render.mjs                    jalan terus, cek antrean tiap 5 detik
//   node worker/render.mjs --once             kerjakan satu job lalu berhenti
//   node worker/render.mjs --local spec.json out.mp4   uji tanpa Supabase (klip berupa path lokal)
//
// Isi worker/.env (JANGAN di-commit, JANGAN dipasang di Vercel):
//   SUPABASE_URL=https://xxxx.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY=...

import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const W = 1080, H = 1920, FPS = 30;
const BUCKET = "konten-aset";
const here = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Pembantu
// ---------------------------------------------------------------------------
function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => reject(new Error(e.code === "ENOENT" ? `${cmd} tidak ditemukan. Pasang ffmpeg lebih dulu.` : e.message)));
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} gagal (${code}): ${err.slice(-600)}`))));
  });
}
const ffmpeg = (args, cwd) => run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { cwd });
const probeDuration = async (file) => Number((await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file])).trim());

const isImage = (f) => /\.(jpe?g|png|webp)(\?|$)/i.test(f);
const words = (s) => String(s || "").trim().split(/\s+/).filter(Boolean);

// Cegah worker diminta mengunduh dari jaringan internal (SSRF).
function assertPublicHttps(u) {
  const url = new URL(u);
  if (url.protocol !== "https:") throw new Error(`Hanya tautan https yang diizinkan: ${u}`);
  const h = url.hostname;
  if (h === "localhost" || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(h) || h.includes(":") || h.endsWith(".local") || h.endsWith(".internal")) {
    throw new Error(`Alamat internal tidak diizinkan: ${h}`);
  }
}

async function download(url, dest) {
  assertPublicHttps(url);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Gagal mengunduh (${r.status}): ${url.slice(0, 80)}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 200 * 1048576) throw new Error("Berkas terlalu besar (>200 MB).");
  await writeFile(dest, buf);
}

const fmtTime = (s) => {
  const ms = Math.round(s * 1000);
  const p = (n, l = 2) => String(n).padStart(l, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

// Bagi narasi tiap adegan menjadi potongan pendek (maks 6 kata) untuk subtitle.
export function buildSrt(scenes, durations) {
  let t = 0, n = 1, srt = "";
  scenes.forEach((sc, i) => {
    const ws = words(sc.text);
    const chunks = [];
    for (let k = 0; k < ws.length; k += 6) chunks.push(ws.slice(k, k + 6).join(" "));
    const total = ws.length || 1;
    let at = t;
    chunks.forEach((c) => {
      const len = (durations[i] * words(c).length) / total;
      srt += `${n++}\n${fmtTime(at)} --> ${fmtTime(at + len - 0.04)}\n${c}\n\n`;
      at += len;
    });
    t += durations[i];
  });
  return srt;
}

// Durasi adegan: kalau ada suara, bagi durasi suara menurut jumlah kata; kalau tidak, pakai detik dari storyboard.
export function planDurations(scenes, audioSec) {
  if (!audioSec) return scenes.map((s) => Math.max(1.5, Number(s.seconds) || 4));
  const total = scenes.reduce((a, s) => a + (words(s.text).length || 1), 0);
  const padded = audioSec + 0.5;
  return scenes.map((s) => Math.max(1.2, (padded * (words(s.text).length || 1)) / total));
}

function validate(spec) {
  if (!spec || !Array.isArray(spec.scenes) || !spec.scenes.length) throw new Error("Spec tidak punya adegan.");
  if (spec.scenes.length > 24) throw new Error("Maksimal 24 adegan.");
  const total = spec.scenes.reduce((a, s) => a + (Number(s.seconds) || 4), 0);
  if (total > 240) throw new Error("Durasi total melebihi 240 detik.");
}

// ---------------------------------------------------------------------------
// Inti render. `fetchAsset(ref, destPath)` menyalin aset ke disk (url, path storage, atau path lokal).
// ---------------------------------------------------------------------------
export async function renderSpec(spec, outFile, fetchAsset, log = () => {}) {
  validate(spec);
  const dir = await mkdtemp(join(tmpdir(), "render-"));
  try {
    // 1. Suara (opsional) menentukan panjang video.
    let voiceFile = null, audioSec = 0;
    if (spec.voice) {
      voiceFile = join(dir, "voice.mp3");
      await fetchAsset(spec.voice, voiceFile);
      audioSec = await probeDuration(voiceFile);
      log(`suara ${audioSec.toFixed(1)} dtk`);
    }
    const durations = planDurations(spec.scenes, audioSec);

    // 2. Satu segmen per adegan: dipotong/diperbesar ke 1080x1920, tanpa audio.
    const vf = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${FPS},setsar=1,format=yuv420p`;
    const enc = ["-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21"];
    const segs = [];
    for (let i = 0; i < spec.scenes.length; i++) {
      const sc = spec.scenes[i];
      const seg = `seg${i}.mp4`;
      const t = durations[i].toFixed(3);
      let input = null;
      if (sc.clip) {
        const src = join(dir, `src${i}${isImage(sc.clip) ? ".jpg" : ".mp4"}`);
        try {
          await fetchAsset(sc.clip, src);
          input = src;
        } catch (e) {
          log(`adegan ${i + 1}: klip gagal diambil (${e.message}), pakai latar polos`);
        }
      }
      if (input && isImage(input)) {
        await ffmpeg(["-loop", "1", "-i", input, "-t", t, "-vf", vf, ...enc, seg], dir);
      } else if (input) {
        await ffmpeg(["-stream_loop", "-1", "-i", input, "-t", t, "-vf", vf, ...enc, seg], dir);
      } else {
        await ffmpeg(["-f", "lavfi", "-i", `color=c=0x171A33:s=${W}x${H}:r=${FPS}`, "-t", t, "-vf", "format=yuv420p", ...enc, seg], dir);
      }
      segs.push(seg);
      log(`adegan ${i + 1}/${spec.scenes.length}`);
    }

    // 3. Gabung segmen.
    await writeFile(join(dir, "list.txt"), segs.map((s) => `file '${s}'`).join("\n"));
    await ffmpeg(["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "video.mp4"], dir);

    // 4. Subtitle + suara + musik dalam satu kali encode akhir.
    await writeFile(join(dir, "subs.srt"), buildSrt(spec.scenes, durations));
    const style = "FontSize=11,Bold=1,Alignment=2,MarginV=48,MarginL=40,MarginR=40,Outline=2,Shadow=0,PrimaryColour=&H00FFFFFF&,OutlineColour=&H00000000&";
    const args = ["-i", "video.mp4"];
    const filters = [`[0:v]subtitles=subs.srt:force_style='${style}'[v]`];
    let audioMap = null;
    let n = 1;
    if (voiceFile) {
      args.push("-i", voiceFile);
      n++;
    }
    if (spec.music) {
      const music = join(dir, "music.mp3");
      await fetchAsset(spec.music, music);
      args.push("-stream_loop", "-1", "-i", music);
      const vol = Math.min(0.5, Math.max(0, Number(spec.musicVolume ?? 0.12)));
      if (voiceFile) {
        filters.push(`[1:a]aformat=sample_rates=44100:channel_layouts=stereo[a1]`, `[2:a]volume=${vol},aformat=sample_rates=44100:channel_layouts=stereo[a2]`, `[a1][a2]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`);
      } else {
        filters.push(`[1:a]volume=${vol},aformat=sample_rates=44100:channel_layouts=stereo[a]`);
      }
      audioMap = "[a]";
    } else if (voiceFile) {
      audioMap = "1:a";
    }
    const total = durations.reduce((a, b) => a + b, 0);
    const final = ["-filter_complex", filters.join(";"), "-map", "[v]"];
    // Audio AAC 48 kHz stereo dan GOP tertutup 2 dtk: sesuai spesifikasi Instagram Reels (dibaca 25 Nov 2026).
    if (audioMap) final.push("-map", audioMap, "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2");
    final.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-g", String(FPS * 2), "-flags", "+cgop", "-t", total.toFixed(3), "-movflags", "+faststart", "out.mp4");
    await ffmpeg([...args, ...final], dir);

    await writeFile(outFile, await readFile(join(dir, "out.mp4")));
    return { seconds: total, bytes: (await stat(outFile)).size };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Mode lokal (uji tanpa Supabase)
// ---------------------------------------------------------------------------
async function localMode(specPath, outPath) {
  const spec = JSON.parse(await readFile(specPath, "utf8"));
  const res = await renderSpec(
    spec,
    outPath,
    async (ref, dest) => {
      if (/^https?:/i.test(ref)) return download(ref, dest);
      await writeFile(dest, await readFile(ref));
    },
    console.log,
  );
  console.log(`Selesai: ${outPath} (${res.seconds.toFixed(1)} dtk, ${(res.bytes / 1048576).toFixed(1)} MB)`);
}

// ---------------------------------------------------------------------------
// Mode antrean Supabase
// ---------------------------------------------------------------------------
async function queueMode(once) {
  if (existsSync(join(here, ".env"))) process.loadEnvFile(join(here, ".env"));
  const url = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !key) throw new Error("Isi SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY di worker/.env");
  const H_ = { apikey: key, Authorization: `Bearer ${key}` };
  const rest = (path, init = {}) => fetch(`${url}/rest/v1/${path}`, { ...init, headers: { ...H_, "content-type": "application/json", ...(init.headers || {}) } });

  const patch = async (id, body) => {
    const r = await rest(`render_jobs?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(body) });
    if (!r.ok) console.error("Gagal memperbarui job:", await r.text());
  };

  async function claim() {
    const r = await rest("render_jobs?status=eq.queued&order=created_at.asc&limit=1&select=*");
    if (!r.ok) throw new Error(`Tidak bisa membaca antrean (${r.status}): ${await r.text()}`);
    const [job] = await r.json();
    if (!job) return null;
    // Ambil job hanya jika masih "queued" (aman bila ada lebih dari satu worker).
    const c = await rest(`render_jobs?id=eq.${job.id}&status=eq.queued`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ status: "running" }) });
    const rows = c.ok ? await c.json() : [];
    return rows[0] || null;
  }

  const fetchAsset = async (ref, dest) => {
    if (/^https?:/i.test(ref)) return download(ref, dest);
    // Selain URL, anggap path di bucket pribadi.
    const r = await fetch(`${url}/storage/v1/object/${BUCKET}/${ref}`, { headers: H_ });
    if (!r.ok) throw new Error(`Gagal mengambil ${ref} (${r.status})`);
    await writeFile(dest, Buffer.from(await r.arrayBuffer()));
  };

  console.log("Worker render siap. Menunggu antrean… (Ctrl+C untuk berhenti)");
  for (;;) {
    let job = null;
    try {
      job = await claim();
    } catch (e) {
      console.error(e.message);
    }
    if (!job) {
      if (once) return console.log("Tidak ada job.");
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    console.log(`Job ${job.id} dimulai`);
    const out = join(tmpdir(), `${job.id}.mp4`);
    try {
      const res = await renderSpec(job.spec, out, fetchAsset, (m) => console.log("  " + m));
      const path = `${job.user_id}/${job.content_id}/video-${job.id}.mp4`;
      const up = await fetch(`${url}/storage/v1/object/${BUCKET}/${path}`, {
        method: "POST",
        headers: { ...H_, "content-type": "video/mp4", "x-upsert": "true" },
        body: await readFile(out),
      });
      if (!up.ok) throw new Error(`Gagal mengunggah hasil (${up.status}): ${(await up.text()).slice(0, 200)}`);
      await patch(job.id, { status: "done", output_path: path, error: null });
      console.log(`Job ${job.id} selesai (${res.seconds.toFixed(1)} dtk, ${(res.bytes / 1048576).toFixed(1)} MB)`);
    } catch (e) {
      console.error(`Job ${job.id} gagal: ${e.message}`);
      await patch(job.id, { status: "failed", error: String(e.message).slice(0, 500) });
    } finally {
      await rm(out, { force: true });
    }
    if (once) return;
  }
}

// ---------------------------------------------------------------------------
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [, , a, b, c] = process.argv;
  const job = a === "--local" ? localMode(b, c) : queueMode(a === "--once");
  job.catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
