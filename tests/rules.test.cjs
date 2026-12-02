"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validate, buildText } = require("../publishing/rules.cjs");
const { backoffSeconds, BACKOFF_MAX_SEC } = require("../publishing/engine.cjs");
const { wrap, PublishError } = require("../publishing/errors.cjs");
const { GOOD_VIDEO, PAYLOADS } = require("./helpers/fixtures.cjs");

const ok = (platform, video = GOOD_VIDEO, payload = PAYLOADS[platform], account = {}) => validate(platform, video, payload, account);
const has = (errs, re) => errs.some((e) => re.test(e));

test("video 9:16 1080×1920 30 dtk lolos di semua platform", () => {
  for (const p of ["instagram", "tiktok", "youtube"]) assert.deepEqual(ok(p), [], p);
});

test("Instagram: durasi 3–90 dtk", () => {
  assert.ok(has(ok("instagram", { ...GOOD_VIDEO, seconds: 2.5 }), /Durasi/));
  assert.ok(has(ok("instagram", { ...GOOD_VIDEO, seconds: 91 }), /Durasi/));
  assert.deepEqual(ok("instagram", { ...GOOD_VIDEO, seconds: 3 }), []);
  assert.deepEqual(ok("instagram", { ...GOOD_VIDEO, seconds: 90 }), []);
});

test("Instagram: resolusi minimum 540×960 dan rasio 9:16 s/d 16:9", () => {
  assert.ok(has(ok("instagram", { ...GOOD_VIDEO, width: 360, height: 640 }), /Lebar|Tinggi/));
  assert.deepEqual(ok("instagram", { ...GOOD_VIDEO, width: 540, height: 960 }), []);
  assert.deepEqual(ok("instagram", { ...GOOD_VIDEO, width: 1920, height: 1080 }), [], "16:9 masih diterima Instagram");
  assert.ok(has(ok("instagram", { ...GOOD_VIDEO, width: 2400, height: 1000 }), /terlalu lebar/));
  assert.ok(has(ok("instagram", { ...GOOD_VIDEO, width: 1000, height: 2400 }), /terlalu sempit/));
});

test("Instagram: frame rate 24–60", () => {
  assert.ok(has(ok("instagram", { ...GOOD_VIDEO, fps: 15 }), /fps/));
  assert.ok(has(ok("instagram", { ...GOOD_VIDEO, fps: 120 }), /fps/));
  assert.deepEqual(ok("instagram", { ...GOOD_VIDEO, fps: 29.97 }), []);
});

test("YouTube Shorts: harus vertikal/persegi dan maksimal 3 menit", () => {
  assert.ok(has(ok("youtube", { ...GOOD_VIDEO, width: 1920, height: 1080 }), /persegi atau vertikal/));
  assert.ok(has(ok("youtube", { ...GOOD_VIDEO, seconds: 181 }), /Durasi/));
  assert.deepEqual(ok("youtube", { ...GOOD_VIDEO, width: 1080, height: 1080 }), []);
});

test("YouTube: judul wajib, ≤100 karakter, deskripsi ≤5000", () => {
  const base = PAYLOADS.youtube;
  assert.ok(has(ok("youtube", GOOD_VIDEO, { ...base, title: "  " }), /Judul wajib/));
  assert.ok(has(ok("youtube", GOOD_VIDEO, { ...base, title: "a".repeat(101) }), /Judul maksimal 100/));
  assert.deepEqual(ok("youtube", GOOD_VIDEO, { ...base, title: "a".repeat(100) }), []);
  assert.ok(has(ok("youtube", GOOD_VIDEO, { ...base, description: "d".repeat(5001) }), /Deskripsi maksimal/));
});

test("TikTok: privasi wajib dipilih, dan harus termasuk pilihan akun", () => {
  assert.ok(has(ok("tiktok", GOOD_VIDEO, { caption: "x" }), /Pilih privasi/));
  const acc = { capabilities: { privacy_options: ["SELF_ONLY"] } };
  assert.ok(has(ok("tiktok", GOOD_VIDEO, { caption: "x", privacy: "PUBLIC_TO_EVERYONE" }, acc), /tidak tersedia/));
  assert.deepEqual(ok("tiktok", GOOD_VIDEO, { caption: "x", privacy: "SELF_ONLY" }, acc), []);
});

test("TikTok: durasi mengikuti batas kreator dari creator_info bila lebih kecil", () => {
  const acc = { capabilities: { max_video_post_duration_sec: 60 } };
  assert.ok(has(ok("tiktok", { ...GOOD_VIDEO, seconds: 61 }, PAYLOADS.tiktok, acc), /Durasi/));
  assert.deepEqual(ok("tiktok", { ...GOOD_VIDEO, seconds: 60 }, PAYLOADS.tiktok, acc), []);
});

test("TikTok: caption maksimal 2200 karakter (termasuk hashtag)", () => {
  assert.ok(has(ok("tiktok", GOOD_VIDEO, { ...PAYLOADS.tiktok, caption: "a".repeat(2199), hashtags: ["tips"] }), /maksimal 2200/));
  assert.deepEqual(ok("tiktok", GOOD_VIDEO, { ...PAYLOADS.tiktok, caption: "a".repeat(2200), hashtags: [] }), []);
});

test("hashtag: dibatasi jumlahnya dan simbol # dinormalkan", () => {
  const many = Array.from({ length: 31 }, (_, i) => "t" + i);
  assert.ok(has(ok("instagram", GOOD_VIDEO, { caption: "x", hashtags: many }), /Maksimal 30 hashtag/));
  assert.equal(buildText({ caption: "Halo", hashtags: ["#a", "b", "", "#"] }, "instagram"), "Halo\n\n#a #b");
  assert.equal(buildText({ description: "Desk", caption: "tidak dipakai", hashtags: ["x"] }, "youtube"), "Desk\n\n#x");
});

test("video tidak terbaca (metadata hilang) ditolak, bukan dianggap lolos", () => {
  for (const v of [null, {}, { seconds: 10 }, { seconds: NaN, width: 1, height: 1 }]) {
    assert.ok(has(ok("instagram", v), /belum bisa dibaca/), JSON.stringify(v));
  }
});

test("platform tak dikenal ditolak", () => {
  assert.ok(has(validate("snapchat", GOOD_VIDEO, {}), /tidak dikenal/));
});

test("Instagram hanya menawarkan privasi public; nilai lain ditolak", () => {
  assert.ok(has(ok("instagram", GOOD_VIDEO, { caption: "x", privacy: "private" }), /tidak tersedia/));
});

// ---------------------------------------------------------------- backoff & error
test("backoff: 30s, 60s, 120s ... naik dua kali lipat, maksimal 1 jam", () => {
  const mid = () => 0.5;
  assert.deepEqual([1, 2, 3, 4].map((n) => backoffSeconds(n, mid)), [30, 60, 120, 240]);
  assert.equal(backoffSeconds(20, mid), BACKOFF_MAX_SEC);
});

test("backoff: jitter selalu dalam ±20%", () => {
  for (let n = 1; n <= 8; n++) {
    const base = Math.min(BACKOFF_MAX_SEC, 30 * 2 ** (n - 1));
    assert.ok(backoffSeconds(n, () => 0) >= Math.floor(base * 0.8));
    assert.ok(backoffSeconds(n, () => 0.999999) <= Math.ceil(base * 1.2));
  }
});

test("wrap: error biasa dianggap sementara; PublishError dipertahankan", () => {
  const e = wrap(new Error("putus"));
  assert.equal(e.retryable, true);
  assert.equal(e.code, "UNEXPECTED");
  const p = new PublishError("x", { code: "VALIDATION", retryable: false });
  assert.equal(wrap(p), p);
  assert.equal(wrap({ message: "m", code: "E1", retryable: false }).retryable, false);
  assert.equal(wrap("teks saja").message, "teks saja");
});
