// Menguji pembaca metadata video dan penjaga jalur video di worker publikasi.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { parseProbe, createVideoSource } from "../worker/publish.mjs";

const require = createRequire(import.meta.url);
const { validate } = require("../publishing/rules.cjs");
const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

test("parseProbe membaca durasi, ukuran, fps, dan audio", () => {
  const m = parseProbe({
    streams: [{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920, avg_frame_rate: "30000/1001" }, { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2 }],
    format: { duration: "12.5", size: "1000" },
  });
  assert.equal(m.seconds, 12.5);
  assert.equal(m.width, 1080);
  assert.ok(Math.abs(m.fps - 29.97) < 0.01);
  assert.equal(m.acodec, "aac");
  assert.equal(m.sampleRate, 48000);
  assert.equal(parseProbe({ streams: [{ codec_type: "audio" }], format: {} }), null, "tanpa stream video = tidak bisa dibaca");
});

test("jalur video milik konten lain atau berisi .. ditolak sebelum mengunduh apa pun", async () => {
  let downloads = 0;
  const src = createVideoSource({ downloadObject: async () => { downloads++; throw new Error("tidak boleh dipanggil"); } });
  const job = { id: "j", user_id: "u1", content_id: "c1" };
  for (const video_path of ["u2/c1/v.mp4", "u1/c2/v.mp4", "u1/c1/../x.mp4", "", undefined, "u1/c1"]) {
    await assert.rejects(() => src.get({ ...job, payload: { video_path } }), (e) => e.code === "VALIDATION" && e.retryable === false, String(video_path));
  }
  assert.equal(downloads, 0);
});

test("video sungguhan: diunduh sekali, dibaca ffprobe, dipakai ulang, dan lolos aturan Reels", { skip: !haveFfmpeg && "ffmpeg tidak ada" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "wt-"));
  try {
    const f = join(dir, "t.mp4");
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=540x960:rate=30", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "4",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", "-ar", "48000", f]);
    assert.equal(r.status, 0, String(r.stderr));
    const bytes = readFileSync(f);
    let downloads = 0;
    const db = {
      downloadObject: async (bucket, path) => { downloads++; assert.equal(bucket, "konten-aset"); assert.equal(path, "u1/c1/v.mp4"); return { headers: { get: () => String(bytes.length) }, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }; },
      signedUrl: async (b, p, s) => `https://signed.test/${b}/${p}?exp=${s}`,
    };
    const src = createVideoSource(db);
    const job = { id: "j", user_id: "u1", content_id: "c1", payload: { video_path: "u1/c1/v.mp4" } };
    const v1 = await src.get(job);
    const v2 = await src.get(job);
    assert.equal(downloads, 1, "menunggu platform tidak boleh mengunduh ulang");
    assert.equal(v1.width, 540);
    assert.equal(v1.height, 960);
    assert.ok(Math.abs(v1.seconds - 4) < 0.3);
    assert.equal(v1.acodec, "aac");
    assert.equal(v1.sampleRate, 48000);
    assert.equal(v1.channels, 2);
    assert.equal(v2.file, v1.file);
    assert.equal(await v1.signedUrl(600), "https://signed.test/konten-aset/u1/c1/v.mp4?exp=600");
    assert.deepEqual(validate("instagram", v1, { caption: "x", hashtags: [] }, {}), []);
    await src.sweep(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("berkas yang bukan video ditolak dengan pesan jelas", { skip: !haveFfmpeg && "ffmpeg tidak ada" }, async () => {
  const junk = Buffer.from("ini bukan video");
  const db = { downloadObject: async () => ({ headers: { get: () => String(junk.length) }, arrayBuffer: async () => junk.buffer.slice(junk.byteOffset, junk.byteOffset + junk.byteLength) }) };
  const src = createVideoSource(db);
  await assert.rejects(() => src.get({ id: "j", user_id: "u1", content_id: "c1", payload: { video_path: "u1/c1/x.mp4" } }), (e) => e.code === "VIDEO_UNREADABLE");
});
