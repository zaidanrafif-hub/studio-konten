import { test } from "node:test";
import assert from "node:assert/strict";
import { wordSchedule, sanitizeScene, autoScenes } from "../js/anim-scenes.js";

test("jadwal kata memakai waktu suara bila jumlah kata cocok", () => {
  const sc = { narration: "Padi tumbuh di sawah", caption: "Padi tumbuh di sawah", start: 10, dur: 2, wt: [10.2, 10.6, 11.0, 11.4] };
  const s = wordSchedule(sc);
  assert.deepEqual(s.map((x) => x.w), ["Padi", "tumbuh", "di", "sawah"]);
  assert.ok(Math.abs(s[0].start - 0.2) < 1e-9);
  assert.ok(Math.abs(s[2].start - 1.0) < 1e-9);
});

test("jadwal kata: kata pertama mulai saat diucapkan, urut naik, berakhir di durasi adegan", () => {
  const sc = { caption: "Satu dua tiga empat", narration: "Satu dua tiga empat", start: 5, dur: 3, wt: [5.3, 5.9, 6.4, 7.0] };
  const s = wordSchedule(sc);
  assert.equal(s.length, 4);
  assert.ok(Math.abs(s[0].start - 0.3) < 0.01);
  for (let i = 1; i < s.length; i++) assert.ok(s[i].start >= s[i - 1].start);
  assert.ok(Math.abs(s[s.length - 1].end - 3) < 0.01);
});

test("jadwal kata tanpa waktu suara dibagi sebanding dengan panjang kata", () => {
  const sc = { caption: "a bbbbbbbb cc", narration: "a bbbbbbbb cc", dur: 4 };
  const s = wordSchedule(sc);
  assert.equal(s.length, 3);
  assert.equal(s[0].start, 0);
  assert.ok(s[1].start > s[0].start && s[2].start > s[1].start);
  assert.ok(Math.abs(s[2].end - 4) < 1e-9);
  assert.ok(s[1].end - s[1].start > s[0].end - s[0].start, "kata lebih panjang mendapat waktu lebih lama");
});

test("naskah kosong menghasilkan jadwal kosong", () => {
  assert.deepEqual(wordSchedule({ narration: "", dur: 2 }), []);
});

test("latar alam diterima dan dipilih otomatis dari kata kunci", () => {
  assert.equal(sanitizeScene({ narration: "x", bg: "alam" }, 0).bg, "alam");
  const scenes = autoScenes("Petani pergi ke sawah pagi hari.");
  assert.ok(scenes.some((s) => s.bg === "3d"), "kata kunci alam/desa memilih latar 3D");
});

import { buildSrtWords, buildTimeline } from "../js/anim-scenes.js";

test("SRT kata per kata: satu cue per kata, waktu naik, format SRT", () => {
  const tl = buildTimeline([
    { narration: "Satu dua tiga", caption: "Satu dua tiga", bg: "kota", seconds: 3 },
    { narration: "Empat lima", caption: "Empat lima", bg: "kota", seconds: 2 },
  ], 0, 0.6, { ending: false });
  const srt = buildSrtWords(tl);
  const blocks = srt.trim().split(/\n\n/);
  assert.equal(blocks.length, 5);
  assert.match(blocks[0], /^1\n\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}\nSatu$/);
  assert.match(blocks[4], /^5\n/);
  assert.ok(blocks[4].includes("lima"));
  // Kata pertama adegan kedua mulai tepat setelah adegan pertama berakhir.
  assert.ok(blocks[3].includes("00:00:03,"), blocks[3]);
});

import { splitWordTimes, timingFor } from "../js/anim-scenes.js";

test("splitWordTimes membagi waktu kata menurut jumlah kata tiap adegan", () => {
  const out = splitWordTimes([0, 0.5, 1.0, 1.5, 2.0], ["satu dua", "tiga", "empat lima"]);
  assert.deepEqual(out, [[0, 0.5], [1.0], [1.5, 2.0]]);
});

test("splitWordTimes menolak jumlah tidak cocok, urutan turun, atau adegan kosong", () => {
  assert.equal(splitWordTimes([0, 1], ["satu dua tiga"]), null);
  assert.equal(splitWordTimes([0, 2, 1], ["satu dua tiga"]), null);
  assert.equal(splitWordTimes([0, 1], ["satu dua", ""]), null);
  assert.equal(splitWordTimes([0, NaN], ["satu dua"]), null);
});

test("timingFor memakai waktu kata AI bila valid, dan cut mulai dari kata pertama tiap adegan", () => {
  const t = timingFor(null, ["satu dua", "tiga"], [1.0, 1.4, 2.5]);
  assert.deepEqual(t.wt, [[1.0, 1.4], [2.5]]);
  assert.equal(t.cuts[0], 0);
  assert.ok(Math.abs(t.cuts[1] - 2.35) < 1e-9);
});

test("timingFor jatuh ke analisis suara kalau waktu AI tidak valid", () => {
  const t = timingFor(null, ["satu dua", "tiga"], [1.0, 0.5, 2.5]);
  assert.equal(t, null, "tanpa analisis suara dan tanpa waktu AI yang valid, hasilnya kosong");
});
