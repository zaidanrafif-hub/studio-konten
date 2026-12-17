import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeScene, sanitizeScenes, autoScenes, buildTimeline, captionChunks, chunkTimes, sceneAt, pickHighlights, WPS } from "../js/anim-scenes.js";

const SCRIPT = "Kamu mungkin tak pernah memegang dolar. Tapi dolar ikut menentukan harga di sekitarmu! Setiap hari dunia berdagang, berutang, dan menyimpan cadangan. Di Asia-Pasifik sekitar 74 persen ekspor ditagih dalam dolar. Apa artinya buat kita?";

test("nilai di luar daftar diganti bawaan", () => {
  const s = sanitizeScene({ narration: "Halo dunia", bg: "pantai", emotion: "marah", action: "terbang" }, 0);
  assert.equal(s.bg, "abstrak");
  assert.equal(s.emotion, "netral");
  assert.equal(s.action, "diam");
  assert.equal(s.prop, "tidak_ada");
});

test("durasi dijepit antara 2 dan 10 detik", () => {
  assert.equal(sanitizeScene({ narration: "a b", seconds: 0.1 }).seconds, 2);
  assert.equal(sanitizeScene({ narration: "a b", seconds: 99 }).seconds, 10);
});

test("adegan tanpa narasi dibuang dan nomor diurutkan ulang", () => {
  const list = sanitizeScenes([{ narration: "Satu." }, { narration: "" }, { narration: "Dua." }]);
  assert.deepEqual(list.map((s) => s.n), [1, 2]);
});

test("autoScenes: narasi tergabung kembali sama persis dengan naskah", () => {
  const sc = autoScenes(SCRIPT, { title: "Kenapa dolar" });
  const joined = sc.map((s) => s.narration).join(" ").replace(/\s+/g, " ");
  assert.equal(joined, SCRIPT.replace(/\s+/g, " ").trim());
  assert.equal(sc[0].title, "Kenapa dolar");
  assert.equal(sc[1].title, "");
});

test("autoScenes: kata kunci memilih latar dan benda", () => {
  const sc = autoScenes("Harga barang naik terus tahun ini sampai bulan depan nanti. Coba kamu buka aplikasi di ponsel sekarang juga ya kawan.");
  assert.equal(sc[0].prop, "grafik_naik");
  assert.ok(sc.some((s) => s.prop === "ponsel"));
});

test("highlight diambil dari kata yang ada di narasi", () => {
  const h = pickHighlights("Di Asia-Pasifik sekitar 74 persen ekspor ditagih dalam dolar");
  assert.ok(h.length >= 1 && h.length <= 2);
  assert.ok(h.every((w) => "Di Asia-Pasifik sekitar 74 persen ekspor ditagih dalam dolar".includes(w)));
});

test("buildTimeline: total pas dengan durasi suara", () => {
  const sc = autoScenes(SCRIPT);
  const tl = buildTimeline(sc, 20, 0.6);
  assert.ok(Math.abs(tl.duration - 20.6) < 0.01);
  assert.ok(Math.abs(tl.scenes.at(-1).end - tl.duration) < 0.01);
});

test("buildTimeline tanpa suara memakai durasi per adegan", () => {
  const tl = buildTimeline([{ seconds: 3, narration: "a" }, { seconds: 5, narration: "b" }], 0, 0.6, { ending: false });
  assert.equal(Math.round(tl.duration), 8);
});

test("sceneAt memilih adegan yang benar", () => {
  const tl = buildTimeline([{ seconds: 3, narration: "a" }, { seconds: 3, narration: "b" }], 0, 0.6, { ending: false });
  assert.equal(sceneAt(tl, 1), 0);
  assert.equal(sceneAt(tl, 4), 1);
  assert.equal(sceneAt(tl, 99), 1);
});

test("captionChunks: setiap potongan maks. 5 kata dan kata disorot ditandai", () => {
  const ch = captionChunks("Satu dua tiga empat lima enam tujuh", ["empat"]);
  assert.ok(ch.every((c) => c.words.length <= 5));
  const hit = ch.flatMap((c) => c.words).find((w) => w.hl);
  assert.equal(hit.w, "empat");
});

test("chunkTimes menjumlahkan durasi tepat sama dengan waktu adegan", () => {
  const scene = { narration: "Satu dua tiga empat lima enam tujuh delapan", highlight: [] };
  const times = chunkTimes(scene, 4);
  assert.ok(Math.abs(times.at(-1).end - 4) < 1e-9);
  assert.ok(times.every((c, i) => i === 0 || Math.abs(c.start - times[i - 1].end) < 1e-9));
});

test("WPS konsisten dengan agen", () => {
  assert.equal(WPS, 2.4);
});

test("adegan penutup otomatis ada di akhir dan bisa dimatikan", async () => {
  const { buildTimeline: bt, endingScene: es, ENDING_TEXT: ET } = await import("../js/anim-scenes.js");
  const on = bt([{ seconds: 3, narration: "a" }], 0);
  assert.equal(on.scenes.length, 2);
  assert.equal(on.scenes[1].caption, ET);
  assert.ok(on.scenes[1].dur > 0);
  const off = bt([{ seconds: 3, narration: "a" }], 0, 0.6, { ending: false });
  assert.equal(off.scenes.length, 1);
  assert.equal(es().bg, "abstrak");
});
