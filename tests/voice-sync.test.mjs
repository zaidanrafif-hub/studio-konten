import test from "node:test";
import assert from "node:assert/strict";
import { speechFlags, sceneCuts, buildTimeline } from "../js/anim-scenes.js";

// Sinyal sintetis: tiap kata = nada 0.3 dtk, jeda antar kata 0.12 dtk, jeda antar adegan 0.6 dtk.
test("titik potong adegan jatuh di jeda antar kalimat", () => {
  const SR = 16000;
  const words = [6, 3, 9];
  const narrations = words.map((n) => Array.from({ length: n }, (_, i) => "kata" + i).join(" "));
  let t = 0.3;
  const bursts = [];
  const lastEnd = [];
  words.forEach((n) => {
    for (let w = 0; w < n; w++) {
      bursts.push([t, t + 0.3]);
      if (w === n - 1) lastEnd.push(t + 0.3);
      t += 0.3 + (w === n - 1 ? 0 : 0.12);
    }
    t += 0.6;
  });
  const samples = new Float32Array(Math.ceil((t + 0.2) * SR));
  for (const [a, b] of bursts) for (let i = Math.floor(a * SR); i < Math.floor(b * SR); i++) samples[i] = 0.25 * Math.sin((2 * Math.PI * 180 * i) / SR);
  const an = speechFlags(samples, SR);
  const cuts = sceneCuts(an, narrations);
  assert.ok(cuts);
  assert.ok(Math.abs(cuts[1] - lastEnd[0]) < 0.25, `adegan 2 meleset ${cuts[1] - lastEnd[0]}`);
  assert.ok(Math.abs(cuts[2] - lastEnd[1]) < 0.25, `adegan 3 meleset ${cuts[2] - lastEnd[1]}`);
});

test("timeline memakai titik potong dan tanpa suara tetap perilaku lama", () => {
  const scenes = [{ narration: "satu dua tiga", seconds: 3 }, { narration: "empat lima", seconds: 3 }];
  const tl = buildTimeline(scenes, 6, 0.6, { ending: false, cuts: [0, 2.5] });
  assert.equal(tl.scenes[1].start, 2.5);
  assert.ok(Math.abs(tl.duration - 6.6) < 1e-6);
  assert.equal(sceneCuts(null, ["a"]), null);
});

import { wordTimes, sceneTiming, chunkTimes } from "../js/anim-scenes.js";
test("potongan subtitel mulai saat kata pertamanya diucapkan", () => {
  const SR = 16000;
  const narrations = ["satu dua tiga empat lima enam", "tujuh delapan sembilan"];
  // Setiap kata 0.3 dtk, jeda 0.12 dtk antar kata, 0.6 dtk antar adegan.
  let t = 0.3;
  const bursts = [];
  narrations.forEach((n, si) => {
    const c = n.split(" ").length;
    for (let w = 0; w < c; w++) { bursts.push([t, t + 0.3]); t += 0.3 + (w === c - 1 ? 0 : 0.12); }
    t += 0.6;
  });
  const samples = new Float32Array(Math.ceil((t + 0.2) * SR));
  for (const [a, b] of bursts) for (let i = Math.floor(a * SR); i < Math.floor(b * SR); i++) samples[i] = 0.25 * Math.sin((2 * Math.PI * 180 * i) / SR);
  const an = speechFlags(samples, SR);
  const tm = sceneTiming(an, narrations);
  assert.ok(tm && tm.wt && tm.wt[0].length === 6 && tm.wt[1].length === 3);
  // kata pertama adegan 2 harus dekat dengan burst ke-7
  assert.ok(Math.abs(tm.wt[1][0] - bursts[6][0]) < 0.1, `kata 7 meleset ${tm.wt[1][0] - bursts[6][0]}`);
  const scenes = narrations.map((n) => ({ narration: n, caption: n, highlight: [], seconds: 3 }));
  const tl = buildTimeline(scenes, t, 0.6, { ending: false, cuts: tm.cuts, wt: tm.wt });
  const ch = chunkTimes(tl.scenes[1], tl.scenes[1].dur);
  assert.ok(ch.length >= 1);
  assert.ok(Math.abs(tl.scenes[1].start + ch[0].start - tm.wt[1][0]) < 0.05, 'potongan pertama tidak mulai di kata pertama');
});

import { withEnding, endingScene, ENDING_SPOKEN } from "../js/anim-scenes.js";
test("kalimat penutup dibacakan dan menjadi adegan terakhir yang sinkron", () => {
  const scenes = [{ narration: "satu dua tiga", caption: "satu dua tiga", seconds: 3 }];
  const full = withEnding(scenes, ENDING_SPOKEN);
  assert.equal(full.length, 2);
  assert.equal(full[1].narration, ENDING_SPOKEN);
  assert.equal(full[1].caption, ENDING_SPOKEN);
  // tanpa kalimat: tetap diam dengan teks bawaan
  const silent = endingScene(2.5, "");
  assert.equal(silent.narration, "");
  assert.match(silent.caption, /Ikuti untuk bagian berikutnya/);
  // suara: total = suara + ekor, adegan penutup mulai di titik potongnya
  const words = full.map((s) => s.narration);
  const an = null;
  const tl = buildTimeline(full, 5, 0.6, { ending: false, cuts: [0, 2.0] });
  assert.equal(tl.scenes.length, 2);
  assert.ok(Math.abs(tl.duration - 5.6) < 1e-6);
  assert.equal(tl.scenes[1].start, 2.0);
});
