// AI Media Studio: ruang kerja satu proyek, dari brief sampai video animasi karakter yang bisa diunduh.
// Semua hasil disimpan di item.pipeline (kolom JSON "pipeline" di tabel contents).
// Video dibuat dan diekspor di browser (js/anim.js): tanpa worker, tanpa ffmpeg, tanpa stok video.
import { callAgent, callVoice, alignVoice } from "./agents.js";
import { initPublishing, publishingHTML, onPublishOpened } from "./publishing.js";
import { esc, platformOf, PLATFORMS, STAGES, todayStr, fmtShort, stageIndex, blankItem, MAX_FILE_MB, formatBytes } from "./model.js";
import { VOCAB, WPS, sanitizeScene, sanitizeScenes, autoScenes, wordCount, buildSrt, buildSrtWords, buildPlainSubtitle, buildTimeline, speechFlags, sceneTiming, timingFor, withEnding, ENDING_SPOKEN, VOICE_STYLES } from "./anim-scenes.js";
import { Player, exportVideo, canExport, pickMime, audioDuration, makeTimeline, preloadFonts } from "./anim.js";

// Kalimat penutup dari panel suara (kosong = tidak dibacakan).
const closingOf = (p) => (p.voice?.closing ?? ENDING_SPOKEN).trim();

const subtitleFiles = (p, voiceDur, an, aiWords = null) => {
  const scenes = withEnding(sanitizeScenes(p.scenes || []), closingOf(p));
  const tm = timingFor(an, scenes.map((s) => s.narration || ""), aiWords);
  const tl = buildTimeline(scenes, voiceDur || 0, 0.6, { ending: false, cuts: tm?.cuts ?? null, wt: tm?.wt ?? null });
  const srt = p.anim?.caption === "kata" ? buildSrtWords(tl) : buildSrt(tl);
  return { srt, plain: buildPlainSubtitle(scenes) };
};

// Analisis sinyal suara (dekode sekali): bagian yang ada suaranya, untuk sinkron adegan.
async function analyzeVoice(file) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  const ac = new Ctx();
  try {
    const buf = await ac.decodeAudioData(await file.arrayBuffer());
    const len = buf.length;
    const mono = new Float32Array(len);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) mono[i] += d[i] / buf.numberOfChannels;
    }
    return speechFlags(mono, buf.sampleRate);
  } catch {
    return null;
  } finally {
    ac.close();
  }
}

export const STEPS = [
  { id: "brief", label: "Brief" },
  { id: "research", label: "Riset (opsional)" },
  { id: "hooks", label: "Hook" },
  { id: "script", label: "Naskah" },
  { id: "scenes", label: "Adegan" },
  { id: "animate", label: "Animasi dan unduh" },
  { id: "caption", label: "Caption dan jadwal" },
  { id: "publish", label: "Publikasi" },
  { id: "analytics", label: "Performa" },
];

const stepDone = (p, id) => ({
  brief: () => Boolean(p.brief),
  research: () => Boolean(p.research),
  hooks: () => Boolean(p.hooks?.list?.length),
  script: () => Boolean(p.script?.text),
  scenes: () => Boolean(p.scenes?.length),
  animate: () => p.render?.status === "done" || Boolean(p.anim?.exported),
  caption: () => Boolean(p.pack),
  publish: () => Boolean(p.published && Object.keys(p.published).length),
  analytics: () => Boolean(p.metrics?.length),
})[id]();

const ideaOf = (p) => p.research?.ideas?.[p.ideaPick ?? 0];
const hookOf = (p) => p.hooks?.list?.[p.hookPick ?? p.hooks?.best ?? 0];

const S = {
  id: null,
  step: "brief",
  running: new Set(),
  errors: {},
  notes: {}, // pesan non-error per langkah
  instr: {},
  auto: null,
  urls: {}, // url bertanda tangan untuk video tersimpan
  // Keadaan animasi (tidak disimpan ke database): pemutar, berkas suara/musik, hasil ekspor.
  anim: { player: null, canvas: null, tl: null, voiceFile: null, voiceUrl: "", voiceDur: 0, voiceAn: null, musicFile: null, musicUrl: "", exporting: false, abort: null, result: null, hidden: false, photos: {}, saving: false, photosLoaded: false },
};

let ctx; // diisi oleh initStudio
let saveChain = Promise.resolve();

export function initStudio(c) {
  ctx = c;
  const v = ctx.view;
  v.addEventListener("click", onClick);
  v.addEventListener("change", onChange);
  v.addEventListener("input", (e) => {
    const t = e.target.closest("[data-instr]");
    if (t) S.instr[t.dataset.instr] = t.value;
    if (e.target.matches("[data-anim-seek]") && S.anim.player?.tl) {
      S.anim.player.pause();
      S.anim.player.seek((Number(e.target.value) / 1000) * S.anim.player.tl.duration);
    }
  });
  v.addEventListener("submit", (e) => {
    const f = e.target.closest("[data-metric-form]");
    if (!f) return;
    e.preventDefault();
    addMetric(new FormData(f));
  });
  // Tampilan dibangun ulang sebagai HTML; pasang pemutar ke kanvas baru setiap kali ia muncul.
  new MutationObserver(() => {
    const cv = ctx.view.querySelector("#anim-canvas");
    if (cv !== S.anim.canvas) mountAnim(cv);
    if (cv && !S.anim.photosLoaded) loadScenePhotos();
  }).observe(v, { childList: true, subtree: true });
  initPublishing({
    view: v,
    get store() {
      return ctx.store;
    },
    toast: ctx.toast,
    errMsg: ctx.errMsg,
    repaint,
    persist,
    getItem: item,
    isActive: () => ctx.state.view === "studio" && S.step === "publish",
  });
}

export function openStudio(id, step) {
  const it = ctx.byId(id);
  if (!it) return;
  if (S.id !== id) resetAnim();
  S.id = id;
  S.step = step || (stepDone(it.pipeline, "brief") ? firstOpenStep(it.pipeline) : "brief");
  S.urls = {};
  S.errors = {};
  S.notes = {};
  ctx.state.view = "studio";
  ctx.state.studioId = id;
  ctx.render();
  window.scrollTo({ top: 0 });
  loadSavedVoice(it);
}

// Suara yang sudah tersimpan di proyek dimuat ulang dan dianalisis, supaya tetap sinkron setelah refresh.
async function loadSavedVoice(it) {
  const A = S.anim;
  const path = it.pipeline?.voice?.path;
  if (!path || A.voiceFile || A.loadingVoice === it.id) return;
  A.loadingVoice = it.id;
  try {
    const url = await ctx.store.fileUrl({ path });
    const blob = await (await fetch(url)).blob();
    const isMp3 = /\.mp3$/i.test(path);
    const file = new File([blob], `suara-tersimpan.${isMp3 ? "mp3" : "wav"}`, { type: blob.type || (isMp3 ? "audio/mpeg" : "audio/wav") });
    if (ctx.state.studioId !== it.id) return;
    A.voiceFile = file;
    A.voiceUrl = URL.createObjectURL(file);
    A.voiceDur = await audioDuration(file);
    A.voiceAn = await analyzeVoice(file);
    const vv = it.pipeline?.voice;
    A.voiceWords = vv && vv.wordsFor === path && Array.isArray(vv.words) ? vv.words : null;
    if (ctx.state.studioId === it.id) { rebuildAnim(); repaint(); }
  } catch {
    // Kalau gagal, proyek tetap bisa dipakai; suara bisa dibuat ulang.
  } finally {
    A.loadingVoice = null;
  }
}

const firstOpenStep = (p) => STEPS.find((s) => !stepDone(p, s.id))?.id || "publish";
const item = () => ctx.byId(S.id);

// ---------------------------------------------------------------------------
// Penyimpanan (berurutan, selalu menyimpan keadaan terbaru)
// ---------------------------------------------------------------------------
function persist(extra = {}) {
  const it = item();
  if (!it) return Promise.resolve();
  Object.assign(it, extra);
  saveChain = saveChain
    .then(async () => {
      const row = await ctx.store.update(it.id, { pipeline: structuredClone(it.pipeline), ...extra });
      it.updated_at = row.updated_at;
    })
    .catch((err) => ctx.toast(ctx.errMsg(err), "error"));
  return saveChain;
}

function repaint() {
  const y = window.scrollY;
  ctx.render();
  window.scrollTo({ top: y });
}

// ---------------------------------------------------------------------------
// Menjalankan langkah
// ---------------------------------------------------------------------------
const cut = (s, n) => (String(s).length <= n ? String(s) : String(s).slice(0, n).replace(/\s+\S*$/, ""));
// Judul pendek untuk pita di adegan pertama: buang awalan perintah seperti "Buatkan video tentang".
const ribbonTitle = (s) => cut(String(s || "").replace(/^(buatkan|buat)\s+(sebuah\s+)?(video|konten)\s+(tentang\s+)?/i, "").replace(/[.?!]+$/, "").trim(), 40);

// Pastikan adegan dari AI valid dan tidak mengubah naskah; kalau tidak, pecah otomatis.
function fixScenes(list, script, title) {
  let scenes = sanitizeScenes(list);
  const have = scenes.reduce((a, s) => a + wordCount(s.narration), 0);
  const want = wordCount(script);
  let fallback = false;
  if (!scenes.length || Math.abs(have - want) > want * 0.25) {
    scenes = autoScenes(script, { title: ribbonTitle(title) });
    fallback = true;
  }
  if (scenes[0] && !scenes[0].title && title) scenes[0].title = ribbonTitle(title);
  return { scenes, fallback };
}

async function runStep(step, instruction = "") {
  const it = item();
  const p = it.pipeline;
  S.running.add(step);
  delete S.errors[step];
  delete S.notes[step];
  repaint();
  try {
    const base = { contentId: it.id, brief: p.brief || {}, instruction };
    if (step === "research") {
      const r = await callAgent(ctx.store, "research", base);
      p.research = { ...r.result, mock: r.mock, reason: r.reason };
      p.ideaPick = 0;
    } else if (step === "hooks") {
      const r = await callAgent(ctx.store, "hooks", { ...base, idea: ideaOf(p), research: p.research });
      p.hooks = { list: r.result.hooks || [], best: r.result.best ?? 0, mock: r.mock, reason: r.reason };
      p.hookPick = p.hooks.best;
    } else if (step === "script") {
      const r = await callAgent(ctx.store, "script", { ...base, idea: ideaOf(p), hook: hookOf(p), research: p.research });
      const text = String(r.result.script || "").trim();
      p.script = { title: r.result.title || "", text, claims: r.result.claims || [], mock: r.mock, reason: r.reason };
      await persist({ script: text, ...(r.result.title ? { title: r.result.title.slice(0, 200) } : {}) });
    } else if (step === "scenes") {
      if (!p.script?.text?.trim()) throw new Error("Tulis naskah dulu.");
      const r = await callAgent(ctx.store, "animscenes", { ...base, script: p.script.text });
      const f = fixScenes(r.result.scenes, p.script.text, it.title);
      p.scenes = f.scenes;
      p.scenesMock = Boolean(r.mock);
      if (f.fallback && !r.mock) S.notes[step] = "Jawaban AI tidak cocok dengan naskahmu, jadi adegan dipecah otomatis dari kata kunci.";
    } else if (step === "quick") {
      // Satu panggilan AI: naskah, hook, adegan animasi, dan caption sekaligus (hemat kuota).
      const r = await callAgent(ctx.store, "quick", { ...base, idea: ideaOf(p), hook: hookOf(p), research: p.research });
      const o = r.result || {};
      const text = String(o.script || "").trim();
      if (!text) throw new Error("AI tidak menghasilkan naskah. Coba jalankan lagi.");
      p.script = { title: o.title || "", text, claims: o.claims || [], mock: r.mock, reason: r.reason };
      if (!p.hooks) {
        p.hooks = { list: [{ type: "hook", text: o.hook || text.split(/(?<=[.!?])\s/)[0], score: 8, reason: "Dibuat bersama naskah." }], best: 0, mock: r.mock, reason: r.reason };
        p.hookPick = 0;
      }
      const f = fixScenes(o.scenes, text, o.title || it.title);
      p.scenes = f.scenes;
      p.scenesMock = Boolean(r.mock);
      p.pack = {
        caption: String(o.caption || ""),
        description: String(o.description || ""),
        hashtags: (Array.isArray(o.hashtags) ? o.hashtags : []).map((h) => String(h).replace(/^#/, "")).filter(Boolean),
        bestTimes: [],
        note: "Saran jam tayang belum dibuat. Jalankan langkah Caption dan jadwal bila perlu.",
        mock: r.mock,
        reason: r.reason,
      };
      await persist({ script: text, caption: packText(p.pack), ...(o.title ? { title: String(o.title).slice(0, 200) } : {}) });
    } else if (step === "caption") {
      const r = await callAgent(ctx.store, "caption", { ...base, idea: ideaOf(p), script: p.script?.text || "" });
      p.pack = { ...r.result, mock: r.mock, reason: r.reason };
      await persist({ caption: packText(p.pack) });
    } else if (step === "analytics") {
      const r = await callAgent(ctx.store, "insight", { ...base, hook: hookOf(p), script: p.script?.text || "", metrics: p.metrics || [] });
      p.insight = { ...r.result, mock: r.mock };
    }
    await persist();
    return { ok: true };
  } catch (err) {
    S.errors[step] = ctx.errMsg(err);
    return { error: err };
  } finally {
    S.running.delete(step);
    repaint();
  }
}

const packText = (k) => `${k.caption || ""}\n\n${(k.hashtags || []).map((h) => "#" + h.replace(/^#/, "")).join(" ")}`.trim();

// "Buat semuanya": tanpa naskah -> satu panggilan AI untuk semuanya. Sudah ada naskah -> adegan dan caption saja.
async function autopilot() {
  const it = item();
  const p = it.pipeline;
  if (S.auto) return;
  if (!p.brief) p.brief = { durationSec: 45, style: "edukasi" };
  S.auto = true;
  repaint();
  try {
    if (!p.script?.text?.trim()) {
      S.step = "script";
      const r = await runStep("quick");
      if (r.error) throw r.error;
    } else {
      if (!p.scenes?.length) {
        S.step = "scenes";
        const r = await runStep("scenes");
        if (r.error) throw r.error;
      }
      if (!p.pack) {
        const r = await runStep("caption");
        if (r.error) throw r.error;
      }
    }
    S.step = "animate";
    ctx.toast("Naskah dan adegan siap. Lihat pratinjau, lalu klik Ekspor video.");
  } catch (err) {
    ctx.toast(ctx.errMsg(err), "error");
  } finally {
    S.auto = null;
    repaint();
  }
}

// ---------------------------------------------------------------------------
// Animasi: pemutar pratinjau dan ekspor
// ---------------------------------------------------------------------------
function resetAnim() {
  const A = S.anim;
  A.player?.destroy();
  for (const u of [A.voiceUrl, A.musicUrl, A.result?.url]) if (u) URL.revokeObjectURL(u);
  for (const ph of Object.values(A.photos || {})) if (ph?.url) URL.revokeObjectURL(ph.url);
  Object.assign(A, { player: null, canvas: null, tl: null, voiceFile: null, voiceUrl: "", voiceDur: 0, voiceAn: null, musicFile: null, musicUrl: "", exporting: false, abort: null, result: null, hidden: false, photos: {}, saving: false, photosLoaded: false });
}

const animOpts = (p) => ({ style: p.anim?.style || "flat", musicVol: Number(p.anim?.musicVol ?? 0.15), caption: p.anim?.caption === "kata" ? "kata" : "frasa" });

// Foto adegan disimpan di penyimpanan (tanpa tabel baru) dan referensinya di pipeline.scenes[i].photo.
async function loadScenePhotos() {
  const A = S.anim;
  const it = item();
  if (!it || A.photosLoaded) return;
  A.photosLoaded = true;
  const list = it.pipeline?.scenes || [];
  for (let i = 0; i < list.length; i++) {
    const meta = list[i]?.photo;
    if (!meta?.path || A.photos[i]) continue;
    try {
      const url = await ctx.store.fileUrl(meta);
      const img = new Image();
      img.src = url;
      await img.decode();
      A.photos[i] = { url, img, path: meta.path, file: null };
    } catch {
      /* foto tidak bisa dimuat; adegan tetap memakai karakter */
    }
  }
  rebuildAnim(A.player?.t || 0);
  repaint();
}

function mountAnim(cv) {
  const A = S.anim;
  const t = A.player?.t || 0;
  A.player?.destroy();
  A.player = null;
  A.canvas = cv || null;
  if (!cv) return;
  A.player = new Player(cv);
  A.player.onTick = tick;
  rebuildAnim(t);
}

function rebuildAnim(keepT = 0) {
  const A = S.anim;
  const it = item();
  if (!A.player || !it) return;
  const base = sanitizeScenes(it.pipeline.scenes || []).map((sc, i) => ({ ...sc, photo: A.photos[i]?.img || null }));
  if (!base.length) return;
  const scenes = withEnding(base, closingOf(it.pipeline));
  const tm = timingFor(A.voiceAn, scenes.map((s) => s.narration || ""), A.voiceWords);
  A.tl = buildTimeline(scenes, A.voiceDur || 0, 0.6, { ending: false, cuts: tm?.cuts ?? null, wt: tm?.wt ?? null });
  A.tl.captionMode = animOpts(it.pipeline).caption;
  const o = animOpts(it.pipeline);
  A.player.setup(A.tl, o.style, A.voiceUrl, A.musicUrl, o.musicVol);
  if (keepT) A.player.seek(Math.min(keepT, A.tl.duration - 0.01));
  preloadFonts().then(() => A.player?.draw());
}

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function tick(t, playing) {
  const A = S.anim;
  const dur = A.tl?.duration || 0;
  const seek = ctx.view.querySelector("#anim-seek");
  const time = ctx.view.querySelector("#anim-time");
  const play = ctx.view.querySelector("#anim-play");
  if (seek && document.activeElement !== seek) seek.value = dur ? String(Math.round((t / dur) * 1000)) : "0";
  const strip = ctx.view.querySelector("#tl-strip");
  if (strip && A.tl) {
    const cur = A.tl.scenes.findIndex((r) => t >= r.start && t < r.end + 1e-6);
    strip.querySelectorAll(".tl-block").forEach((el, i) => el.classList.toggle("on", i === cur));
  }
  if (time && time.dataset.v !== mmss(t)) {
    time.dataset.v = mmss(t);
    time.textContent = `${mmss(t)} / ${mmss(dur)}`;
  }
  if (play && play.dataset.p !== String(playing)) {
    play.dataset.p = String(playing);
    play.textContent = playing ? "Jeda" : t >= dur - 0.05 && dur ? "Putar ulang" : "Putar";
  }
}

// Simpan hasil ekspor ke proyek yang dipilih. Berjalan di belakang: tombol dinonaktifkan selama proses.
async function saveVideoTo() {
  const A = S.anim;
  const r = A.result;
  const sel = ctx.view.querySelector("[data-save-target]");
  const stageId = sel?.value || "";
  if (!r?.blob) return ctx.toast("Ekspor video dulu.", "error");
  if (!ctx.store.canUpload) return ctx.toast("Simpan online butuh Supabase. Gunakan Unduh.", "error");
  // Video disimpan ke proyek yang sedang dikerjakan, lalu proyek dipindahkan ke tahap yang dipilih.
  const target = item();
  if (!target) return ctx.toast("Proyek tidak ditemukan.", "error");
  if (r.blob.size > MAX_FILE_MB * 1024 * 1024) {
    S.notes.animate = `Video ${formatBytes(r.blob.size)} melebihi batas ${MAX_FILE_MB} MB, jadi tidak bisa disimpan online. Unduh file-nya.`;
    return repaint();
  }
  A.saving = true;
  S.notes.animate = `Menyimpan ke "${target.title}"…`;
  repaint();
  try {
    const meta = await ctx.store.uploadFile(target, new File([r.blob], r.name, { type: r.blob.type || undefined }));
    const render = { status: "done", path: meta.path, size: meta.size, ext: r.ext, at: new Date().toISOString() };
    const row = await ctx.store.update(target.id, {
      files: [...(target.files || []), meta],
      pipeline: { ...(target.pipeline || {}), render },
      status: stageId || target.status,
    });
    ctx.mergeItem(row);
    A.result = { ...r, saved: true, savedTo: target.title };
    const tahap = STAGES.find((x) => x.id === (stageId || target.status))?.label || "";
    S.notes.animate = `Tersimpan ke proyek "${target.title}"${tahap ? `, tahap ${tahap}` : ""}.`;
    ctx.toast("Video tersimpan ke proyek.");
  } catch (err) {
    S.notes.animate = `Gagal menyimpan ke proyek: ${ctx.errMsg(err)} Unduh file-nya.`;
  } finally {
    A.saving = false;
    repaint();
  }
}

// Simpan video ke lokasi yang dipilih (File System Access API). Tanpa dukungan, pakai unduhan biasa.
async function pickSave(r) {
  if (!r) return ctx.toast("Ekspor video dulu.", "error");
  const mime = r.ext === "mp4" ? "video/mp4" : "video/webm";
  if (typeof window.showSaveFilePicker !== "function") {
    const a = document.createElement("a");
    a.href = r.url;
    a.download = r.name;
    a.click();
    return;
  }
  try {
    const handle = await window.showSaveFilePicker({ suggestedName: r.name, types: [{ description: "Video", accept: { [mime]: ["." + r.ext] } }] });
    const blob = await (await fetch(r.url)).blob();
    const w = await handle.createWritable();
    await w.write(blob);
    await w.close();
    ctx.toast("Video disimpan.");
  } catch (err) {
    if (err?.name !== "AbortError") ctx.toast(ctx.errMsg(err), "error");
  }
}

// Buat suara lewat ElevenLabs atau Gemini, simpan salinannya, lalu pakai sebagai suara video.
// Ubah audio menjadi WAV 8 kHz mono (ringan untuk dikirim). Cukup untuk menebak waktu kata.
async function wavForAI(file) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ac = new Ctx();
  const buf = await ac.decodeAudioData(await file.arrayBuffer());
  await ac.close();
  const sr = 8000;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(buf.duration * sr)), sr);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  const data = (await off.startRendering()).getChannelData(0);
  const out = new ArrayBuffer(44 + data.length * 2);
  const v = new DataView(out);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + data.length * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, data.length * 2, true);
  for (let i = 0; i < data.length; i++) {
    const s = Math.max(-1, Math.min(1, data[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  let bin = "";
  const bytes = new Uint8Array(out);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// Minta AI menebak waktu tiap kata dari suara yang sudah ada. Hasilnya disimpan di proyek bila lolos pemeriksaan.
async function alignVoiceWords() {
  const A = S.anim;
  const it = item();
  if (!it || !A.voiceFile) return ctx.toast("Buat atau unggah suara dulu.", "error");
  if (A.voiceDur > 170) return ctx.toast("Suara lebih dari 170 detik. Pisahkan naskahnya dulu.", "error");
  const p = it.pipeline;
  const scenes = withEnding(sanitizeScenes(p.scenes || []), closingOf(p));
  const words = scenes.flatMap((s) => String(s.narration || "").split(/\s+/).filter(Boolean));
  if (!words.length) return ctx.toast("Naskah kosong.", "error");
  S.running.add("align");
  delete S.errors.voice;
  repaint();
  try {
    const r = await alignVoice(ctx.store, { words, audioBase64: await wavForAI(A.voiceFile), duration: A.voiceDur });
    if (r.unavailable) {
      S.errors.voice = r.unavailable;
      return;
    }
    A.voiceWords = r.times;
    p.voice = { ...p.voice, words: r.times, wordsFor: p.voice?.path ?? null };
    await persist();
    rebuildAnim(S.anim.player?.t || 0);
    ctx.toast("Waktu kata dari AI dipakai untuk sinkron.");
  } catch (err) {
    S.errors.voice = ctx.errMsg(err);
  } finally {
    S.running.delete("align");
    repaint();
  }
}

async function makeVoice() {
  const it = item();
  const p = it.pipeline;
  const A = S.anim;
  const body = ((p.voice?.text || "").trim() || (p.script?.text || "").trim());
  if (!body) return ctx.toast("Tulis naskah dulu.", "error");
  const text = [body, closingOf(p)].filter(Boolean).join("\n\n");
  S.running.add("voice");
  delete S.errors.voice;
  delete S.notes.voice;
  repaint();
  try {
    const v = p.voice || {};
    const provider = v.provider === "elevenlabs" ? "elevenlabs" : "gemini";
    // Kalau ada adegan dengan gaya suara sendiri, tiap adegan dibuat terpisah lalu digabung (naskah per adegan).
    const list = sanitizeScenes(p.scenes || []);
    const sceneMode = provider === "gemini" && list.some((x) => x.voiceStyle);
    const scenes = sceneMode
      ? [...list.map((x) => ({ text: x.narration, style: x.voiceStyle })), ...(closingOf(p) ? [{ text: closingOf(p), style: "" }] : [])]
      : undefined;
    const r = await callVoice(ctx.store, { contentId: it.id, text, voiceId: v.voiceId || undefined, style: v.style || "netral", speed: Number(v.speed) || 1, provider, geminiVoice: v.geminiVoice || "Kore", geminiStyle: v.geminiStyle || "", scenes });
    if (r.unavailable) {
      S.notes.voice = r.unavailable;
      return;
    }
    const url = await ctx.store.signedUrl(r.voice.path);
    const blob = await (await fetch(url)).blob();
    const ext = String(r.voice.path).split(".").pop() || "mp3";
    const file = new File([blob], `suara-${provider}.${ext}`, { type: ext === "wav" ? "audio/wav" : "audio/mpeg" });
    if (A.voiceUrl) URL.revokeObjectURL(A.voiceUrl);
    A.voiceFile = file;
    A.voiceUrl = URL.createObjectURL(file);
    A.voiceDur = await audioDuration(file);
    A.voiceAn = await analyzeVoice(file);
    A.voiceWords = null;
    p.voice = { ...v, path: r.voice.path, at: new Date().toISOString(), words: null, wordsFor: null };
    await persist();
    rebuildAnim(S.anim.player?.t || 0);
    if (sceneMode) {
      const flags = Array.isArray(r.voice.styleApplied) ? r.voice.styleApplied : [];
      const ok = flags.filter(Boolean).length;
      S.notes.voice = `Gaya per adegan: diterapkan di ${ok} dari ${flags.length} bagian suara.${ok < flags.length ? " Bagian yang tidak didukung dibuat tanpa gaya." : ""}`;
    } else {
      const wantStyle = provider === "gemini" && (Boolean(v.geminiStyle?.trim()) || (v.style && v.style !== "netral"));
      if (wantStyle) S.notes.voice = r.voice.styleApplied ? "Gaya bicara diterapkan." : "Gaya bicara belum bisa diterapkan di server ini. Suara dibuat tanpa gaya; naskahnya tetap sama.";
    }
    ctx.toast("Suara dibuat dan dipakai di video.");
  } catch (err) {
    S.errors.voice = ctx.errMsg(err);
  } finally {
    S.running.delete("voice");
    repaint();
  }
}

async function exportAnim() {
  const A = S.anim;
  const it = item();
  const p = it.pipeline;
  if (A.exporting) return;
  if (!A.tl) return ctx.toast("Buat adegan dulu.", "error");
  if (!canExport()) return ctx.toast("Browser ini tidak bisa merekam video. Pakai Chrome atau Edge di komputer.", "error");
  A.player?.pause();
  if (A.result?.url) URL.revokeObjectURL(A.result.url);
  A.result = null;
  A.exporting = true;
  A.hidden = false;
  A.abort = new AbortController();
  delete S.errors.animate;
  repaint();
  const onVis = () => {
    if (document.hidden) A.hidden = true;
  };
  document.addEventListener("visibilitychange", onVis);
  const o = animOpts(p);
  try {
    const res = await exportVideo(A.tl, o.style, {
      voice: A.voiceFile,
      music: A.musicFile,
      musicVol: o.musicVol,
      signal: A.abort.signal,
      onProgress: (pr) => {
        const bar = ctx.view.querySelector("#anim-prog");
        const txt = ctx.view.querySelector("#anim-prog-text");
        if (bar) bar.value = pr;
        if (txt) txt.textContent = `Merekam… ${Math.round(pr * 100)}%`;
      },
    });
    const slug = (it.title || "video").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "video";
    A.result = { url: URL.createObjectURL(res.blob), ext: res.ext, size: res.blob.size, name: `${slug}.${res.ext}`, saved: false, hidden: A.hidden };
    p.anim = { ...p.anim, exported: true, at: new Date().toISOString() };
    // Ekspor TIDAK otomatis disimpan ke proyek. Kamu memilih proyek tujuan di bawah hasil.
    A.result.blob = res.blob;
    await persist();
    ctx.toast("Video selesai. Klik Unduh.");
  } catch (err) {
    if (err?.name === "AbortError") ctx.toast("Ekspor dibatalkan.");
    else S.errors.animate = ctx.errMsg(err);
  } finally {
    document.removeEventListener("visibilitychange", onVis);
    A.exporting = false;
    A.abort = null;
    repaint();
  }
}

// ---------------------------------------------------------------------------
// Tampilan
// ---------------------------------------------------------------------------
const sel = (list, v) => list.map((o) => `<option value="${o.id ?? o}"${(o.id ?? o) == v ? " selected" : ""}>${o.label ?? o}</option>`).join("");
const vopts = (k) => VOCAB[k].map(([id, label]) => ({ id, label }));
const mockBadge = (o) => (o?.mock ? `<p class="st-mock"><b>Contoh otomatis, bukan hasil AI.</b> ${esc(o.reason || "")}</p>` : "");

function runBar(step, label, again) {
  const busy = S.running.has(step);
  return `<div class="runbar">
    <label class="field"><span>Instruksi tambahan (opsional)</span>
      <textarea data-instr="${step}" rows="2" placeholder="Contoh: lebih santai, lebih singkat, fokus ke pelajar SMA">${esc(S.instr[step] || "")}</textarea></label>
    <button type="button" class="btn primary" data-st="run" data-step="${step}"${busy || S.auto ? " disabled" : ""}>${busy ? "Agen bekerja…" : again ? "Ulangi dengan instruksi" : label}</button>
  </div>${S.errors[step] ? `<p class="st-error" role="alert">${esc(S.errors[step])}</p>` : ""}${S.notes[step] ? `<p class="st-note">${esc(S.notes[step])}</p>` : ""}`;
}

function panelBrief(it) {
  const b = it.pipeline.brief || { durationSec: 45, style: "edukasi" };
  const busy = S.running.has("quick") || S.auto;
  return `<h2>Brief</h2>
  <p class="st-lead">Tulis topik atau perintahnya seperti ke asisten. Kosongkan kalau kamu ingin agen mencari topik sendiri.</p>
  <label class="field"><span>Perintah</span>
    <textarea data-brief="prompt" rows="4" placeholder="Contoh: Jelaskan kenapa dolar AS berpengaruh ke harga barang di sekitar kita.">${esc(b.prompt || "")}</textarea></label>
  <div class="st-grid">
    <label class="field"><span>Durasi</span><select data-brief="durationSec">${sel([30, 45, 60, 90].map((n) => ({ id: n, label: n + " detik" })), b.durationSec || 45)}</select></label>
    <label class="field"><span>Gaya bahasa</span><select data-brief="style">${sel([{ id: "edukasi", label: "Edukasi" }, { id: "sinematik", label: "Dokumenter sinematik" }], b.style || "edukasi")}</select></label>
    <label class="field"><span>Audiens</span><input type="text" data-brief="audience" value="${esc(b.audience || "")}" placeholder="Umum"></label>
    <label class="field"><span>Nada bicara</span><input type="text" data-brief="tone" value="${esc(b.tone || "")}" placeholder="Santai, seperti ke teman"></label>
  </div>
  <div class="runbar quick">
    <button type="button" class="btn primary" data-st="run-quick"${busy ? " disabled" : ""}>${S.running.has("quick") ? "Agen bekerja…" : "Buat naskah, adegan, dan caption sekaligus"}</button>
    <p class="st-note">Hanya <b>1 panggilan AI</b>, jadi hemat kuota gratis. Hasilnya langsung bisa dilihat di langkah Animasi.</p>
  </div>
  ${S.errors.quick ? `<p class="st-error" role="alert">${esc(S.errors.quick)}</p>` : ""}
  <p class="st-note">Tidak mau memakai AI? Lewati langkah ini, tulis naskahmu sendiri di langkah Naskah, lalu buat adegan otomatis.</p>
  <p class="st-note">Format keluaran: video vertikal 9:16, 1080 × 1920, dengan karakter animasi dan subtitle.</p>`;
}

function panelResearch(it) {
  const p = it.pipeline;
  const r = p.research;
  let out = "";
  if (r) {
    out = `${mockBadge(r)}<p class="st-summary">${esc(r.summary || "")}</p>
    <ol class="st-list">${(r.ideas || []).map((d, i) => `<li class="st-opt${(p.ideaPick ?? 0) === i ? " on" : ""}">
      <div class="st-opt-head"><strong>${esc(d.title)}</strong><span class="score" title="Potensi 1-10">${esc(d.potential)}/10</span></div>
      <p>${esc(d.angle || "")}${d.why ? " " + esc(d.why) : ""}</p>${d.risk ? `<p class="muted">Risiko: ${esc(d.risk)}</p>` : ""}
      <div class="st-opt-act"><button type="button" class="btn sm${(p.ideaPick ?? 0) === i ? " primary" : ""}" data-st="pick-idea" data-i="${i}">${(p.ideaPick ?? 0) === i ? "Dipakai" : "Pakai ide ini"}</button>
      <button type="button" class="btn sm" data-st="save-idea" data-i="${i}">Simpan ke papan</button></div></li>`).join("")}</ol>
    ${r.sources?.length ? `<h3>Sumber</h3><ul class="st-src">${r.sources.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a></li>`).join("")}</ul>` : ""}
    ${r.claims_to_verify?.length ? `<h3>Cek sebelum tayang</h3><ul>${r.claims_to_verify.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}`;
  }
  return `<h2>Riset dan ide <span class="muted">(opsional)</span></h2><p class="st-lead">Agen mencari informasi terbaru dan mengusulkan ide. Langkah ini boleh dilewati. Untuk topik berita atau angka, riset dan cek sumbernya sendiri sebelum tayang.</p>${runBar("research", p.brief?.prompt ? "Cari ide dan sumber" : "Cari ide otomatis", Boolean(r))}${out}`;
}

function panelHooks(it) {
  const p = it.pipeline;
  const h = p.hooks;
  const pick = p.hookPick ?? h?.best ?? 0;
  return `<h2>Hook</h2><p class="st-lead">Alternatif pembuka untuk 3 detik pertama. Skor menilai daya tarik dan kejujuran terhadap isi video.</p>
  ${runBar("hooks", "Buat hook", Boolean(h))}
  ${h ? `${mockBadge(h)}<ol class="st-list">${h.list.map((x, i) => `<li class="st-opt${pick === i ? " on" : ""}">
    <div class="st-opt-head"><strong>${esc(x.text)}</strong><span class="score">${esc(x.score)}/10</span></div>
    <p class="muted">${esc(x.type)}${i === h.best ? ", disarankan" : ""}. ${esc(x.reason || "")}</p>
    <div class="st-opt-act"><button type="button" class="btn sm${pick === i ? " primary" : ""}" data-st="pick-hook" data-i="${i}">${pick === i ? "Dipakai" : "Pakai hook ini"}</button></div></li>`).join("")}</ol>` : ""}`;
}

function panelScript(it) {
  const p = it.pipeline;
  const s = p.script;
  const dur = p.brief?.durationSec || 45;
  const text = s?.text || "";
  return `<h2>Naskah</h2><p class="st-lead">Narasi yang enak diucapkan. Tulis sendiri di bawah, atau minta AI. Perubahan tersimpan otomatis.</p>
  ${runBar("script", "Tulis naskah dengan AI", Boolean(s?.text))}
  ${s?.mock ? mockBadge(s) : ""}
  <label class="field"><span>Naskah</span><textarea data-script rows="12" placeholder="Tempel atau ketik naskahmu di sini. Contoh: Kamu mungkin tak pernah memegang dolar. Tapi dolar ikut menentukan harga di sekitarmu…">${esc(text)}</textarea></label>
  <p class="st-note" id="script-meta">${wordCount(text)} kata, sekitar ${Math.round(wordCount(text) / WPS)} detik (target ${dur} detik).${p.scenes?.length ? " Setelah menyunting, buat ulang Adegan." : ""}</p>
  ${s?.claims?.length ? `<h3>Klaim dalam naskah</h3><ul class="st-claims">${s.claims.map((c) => `<li class="${c.status === "perlu_dicek" ? "check" : ""}"><b>${c.status === "perlu_dicek" ? "Perlu dicek" : "Umum"}</b> ${esc(c.claim)}${c.note ? `<span class="muted"> ${esc(c.note)}</span>` : ""}</li>`).join("")}</ul>` : ""}`;
}

function sceneCard(s, i, total, first) {
  const f = (k, tag = "input", extra = "") => `data-scene-field="${k}" data-n="${s.n}"${extra}`;
  return `<article class="scene scene-edit"><header><b>Adegan ${s.n}</b><span class="muted">${s.seconds} dtk</span>
    <span class="scene-act"><button type="button" class="btn sm" data-st="scene-add" data-n="${s.n}">+ Tambah</button>${total > 1 ? `<button type="button" class="btn sm" data-st="scene-del" data-n="${s.n}">Hapus</button>` : ""}</span></header>
    <label class="field"><span>Narasi</span><textarea rows="3" ${f("narration")}>${esc(s.narration)}</textarea></label>
    <div class="st-grid sg-mini">
      <label class="field"><span>Latar</span><select ${f("bg")}>${sel(vopts("bg"), s.bg)}</select></label>
      <label class="field"><span>Ekspresi</span><select ${f("emotion")}>${sel(vopts("emotion"), s.emotion)}</select></label>
      <label class="field"><span>Gaya suara adegan</span><select ${f("voiceStyle")}>${sel(VOICE_STYLES, s.voiceStyle || "")}</select></label>
      <label class="field"><span>Gerakan</span><select ${f("action")}>${sel(vopts("action"), s.action)}</select></label>
      <label class="field"><span>Benda</span><select ${f("prop")}>${sel(vopts("prop"), s.prop)}</select></label>
    </div>
    <details class="scene-more"><summary>Atur detail</summary>
      <div class="st-grid sg-mini">
        <label class="field"><span>Kamera</span><select ${f("camera")}>${sel(vopts("camera"), s.camera)}</select></label>
        <label class="field"><span>Efek</span><select ${f("effect")}>${sel(vopts("effect"), s.effect)}</select></label>
        <label class="field"><span>Durasi (detik)</span><input type="number" min="2" max="10" step="0.5" ${f("seconds")} value="${s.seconds}"></label>
        <label class="field"><span>Kata disorot (pisah koma)</span><input type="text" ${f("highlight")} value="${esc(s.highlight.join(", "))}"></label>
      </div>
      <label class="field"><span>Teks subtitle khusus (kosong = pakai narasi)</span><input type="text" ${f("caption")} value="${esc(s.caption)}"></label>
      <label class="field"><span>Judul di atas layar (maks. 6 kata)</span><input type="text" ${f("title")} value="${esc(s.title)}"></label>
    </details></article>`;
}

function panelScenes(it) {
  const p = it.pipeline;
  const scenes = sanitizeScenes(p.scenes || []);
  const total = scenes.reduce((a, s) => a + s.seconds, 0);
  const busy = S.running.has("scenes");
  const has = Boolean(p.script?.text?.trim());
  return `<h2>Adegan animasi</h2><p class="st-lead">Naskah dipecah menjadi adegan. Tiap adegan menentukan latar, ekspresi, gerakan, dan benda yang dibawa karakter. Semua bisa kamu ubah.</p>
  ${has ? "" : `<p class="st-note">Tulis naskah dulu di langkah Naskah.</p>`}
  <div class="runbar">
    <label class="field"><span>Instruksi tambahan untuk AI (opsional)</span><textarea data-instr="scenes" rows="2" placeholder="Contoh: lebih banyak adegan bergerak, pakai latar kota">${esc(S.instr.scenes || "")}</textarea></label>
    <div class="st-opt-act">
      <button type="button" class="btn primary" data-st="run" data-step="scenes"${busy || S.auto || !has ? " disabled" : ""}>${busy ? "Agen bekerja…" : scenes.length ? "Buat ulang dengan AI" : "Buat adegan dengan AI"}</button>
      <button type="button" class="btn" data-st="scenes-auto"${busy || !has ? " disabled" : ""}>Buat otomatis tanpa AI</button>
    </div>
  </div>
  ${S.errors.scenes ? `<p class="st-error" role="alert">${esc(S.errors.scenes)}</p>` : ""}${S.notes.scenes ? `<p class="st-note">${esc(S.notes.scenes)}</p>` : ""}
  ${p.scenesMock ? mockBadge({ mock: true }) : ""}
  ${scenes.length ? `<p class="st-note">${scenes.length} adegan, sekitar ${Math.round(total)} detik. Tombol "Buat otomatis tanpa AI" membaca kata kunci di naskah (uang, naik, turun, belajar, malam, dan sebagainya) untuk memilih visual.</p>
  <div class="scenes">${scenes.map((s, i) => sceneCard(s, i, scenes.length)).join("")}</div>` : ""}`;
}

// Suara bawaan Gemini TTS yang didukung endpoint /api/voice.
const GEMINI_VOICE_LIST = ["Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar", "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat"];
const GEMINI_STYLE_LIST = [{ id: "netral", label: "Netral" }, { id: "ceria", label: "Ceria" }, { id: "tenang", label: "Tenang" }, { id: "serius", label: "Serius" }, { id: "semangat", label: "Semangat" }, { id: "berbisik", label: "Berbisik" }, { id: "dongeng", label: "Mendongeng" }, { id: "berita", label: "Pembawa berita" }];

// Blok timeline: lebar proporsional terhadap durasi adegan.
function timelineBlocks(scenes, tl) {
  const total = tl?.duration || scenes.reduce((a, s) => a + (Number(s.seconds) || 3), 0) || 1;
  return scenes.map((sc, i) => {
    const row = tl?.scenes?.[i];
    const dur = row ? row.dur : Number(sc.seconds) || 3;
    const start = row ? row.start : scenes.slice(0, i).reduce((a, s) => a + (Number(s.seconds) || 3), 0);
    const pct = Math.max(4, (dur / total) * 100);
    return `<div class="tl-block" role="listitem" data-tl-seek="${start.toFixed(3)}" style="width:${pct.toFixed(2)}%" title="Adegan ${i + 1}: ${dur.toFixed(1)} detik">
      <span class="tl-num">${i + 1}</span>
      <label class="tl-dur"><span class="sr-only">Durasi adegan ${i + 1} (detik)</span><input type="number" min="2" max="10" step="0.5" value="${Number(sc.seconds || dur).toFixed(1)}" data-tl-dur="${i}"${S.anim.exporting ? " disabled" : ""}></label>
    </div>`;
  }).join("");
}

function panelAnimate(it) {
  const p = it.pipeline;
  const A = S.anim;
  const scenes = p.scenes || [];
  const o = animOpts(p);
  const fmt = pickMime();
  if (!scenes.length)
    return `<h2>Animasi dan unduh</h2><p class="st-lead">Pratinjau video, tambahkan suara, lalu ekspor menjadi file yang bisa diunduh.</p><p class="st-note">Buat adegan dulu di langkah Adegan.</p>`;
  const r = A.result;
  const saved = p.render?.path;
  return `<h2>Animasi dan unduh</h2><p class="st-lead">Pratinjau di bawah dibuat langsung di browsermu. Tambahkan suara narasi (opsional), lalu ekspor menjadi file video yang bisa diunduh.</p>
  <div class="anim-layout">
    <div class="anim-stage">
      <canvas id="anim-canvas" class="anim-canvas" aria-label="Pratinjau video animasi"></canvas>
      <div class="anim-ctl">
        <button type="button" class="btn sm" id="anim-play" data-st="anim-play"${A.exporting ? " disabled" : ""}>Putar</button>
        <input type="range" id="anim-seek" data-anim-seek min="0" max="1000" value="0" aria-label="Posisi video"${A.exporting ? " disabled" : ""}>
        <span class="muted" id="anim-time">0:00</span>
      </div>
    </div>
    <div class="anim-side">
      <label class="field"><span>Gaya animasi</span><select data-anim-opt="style"${A.exporting ? " disabled" : ""}>${sel(vopts("style"), o.style)}</select></label>
      <label class="field"><span>Gaya caption</span><select data-anim-opt="caption"${A.exporting ? " disabled" : ""}>${sel([{ id: "frasa", label: "Frasa (beberapa kata sekaligus)" }, { id: "kata", label: "Kata per kata (kata yang diucapkan disorot)" }], o.caption)}</select></label>
      <div class="voice-box">
        <h3>Suara narasi</h3>
        <p class="st-note">Buat suara dengan ElevenLabs dari naskah, atau pilih file suaramu sendiri di bawah.</p>
        <label class="field"><span>Kalimat penutup (dibacakan di akhir)</span><textarea data-voice-opt="closing" rows="2" placeholder="Kosongkan kalau tidak mau ada penutup suara">${esc(p.voice?.closing ?? ENDING_SPOKEN)}</textarea></label>
        <label class="field"><span>Naskah yang dibacakan</span><textarea data-voice-opt="text" rows="5" placeholder="Kosong = pakai naskah dari langkah Naskah">${esc(p.voice?.text ?? p.script?.text ?? "")}</textarea></label>
        <label class="field"><span>Mesin suara</span><select data-voice-opt="provider">${sel([{ id: "gemini", label: "Gemini TTS (Google)" }, { id: "elevenlabs", label: "ElevenLabs" }], p.voice?.provider === "elevenlabs" ? "elevenlabs" : "gemini")}</select></label>
        ${p.voice?.provider === "elevenlabs" ? `<label class="field"><span>Voice ID ElevenLabs (opsional)</span><input type="text" data-voice-id value="${esc(p.voice?.voiceId || "")}" placeholder="Kosong = pakai suara bawaan Vercel"></label>` : `<label class="field"><span>Suara Gemini</span><select data-voice-opt="geminiVoice">${sel(GEMINI_VOICE_LIST.map((n) => ({ id: n, label: n })), p.voice?.geminiVoice || "Kore")}</select></label>`}
        <div class="st-grid sg-mini">
          <p class="st-note">Gaya bicara dikirim sebagai pengaturan terpisah, jadi tidak ikut dibacakan. Kalau server belum mendukungnya, suara dibuat tanpa gaya dan keterangannya muncul di bawah tombol.</p>
        <label class="field"><span>Gaya bicara</span><select data-voice-opt="style">${sel(p.voice?.provider === "elevenlabs" ? [{ id: "netral", label: "Netral" }, { id: "ekspresif", label: "Ekspresif (nada lebih hidup)" }, { id: "tenang", label: "Tenang" }] : GEMINI_STYLE_LIST, p.voice?.style || "netral")}</select></label>
          <label class="field"><span>Kecepatan</span><select data-voice-opt="speed">${sel([{ id: 0.9, label: "Lambat (0.9x)" }, { id: 1, label: "Normal (1x)" }, { id: 1.1, label: "Cepat (1.1x)" }], Number(p.voice?.speed) || 1)}</select></label>
        </div>
        ${p.voice?.provider === "elevenlabs" ? "" : `<label class="field"><span>Instruksi gaya sendiri (opsional)</span><input type="text" data-voice-opt="geminiStyle" maxlength="160" value="${esc(p.voice?.geminiStyle || "")}" placeholder="Contoh: bicara seperti guru yang sabar, sedikit tertawa"></label>`}
        <div class="st-opt-act">
          <button type="button" class="btn sm primary" data-st="anim-voice-ai"${S.running.has("voice") || A.exporting || ctx.store.mode === "demo" || !p.script?.text?.trim() ? " disabled" : ""}>${S.running.has("voice") ? "Membuat suara…" : (p.voice?.provider === "elevenlabs" ? "Buat suara dengan ElevenLabs" : "Buat suara dengan Gemini")}</button>
        </div>
        ${ctx.store.mode === "demo" ? `<p class="st-note">Suara AI butuh Supabase dan kunci ElevenLabs di Vercel.</p>` : ""}
        ${S.errors.voice ? `<p class="st-error" role="alert">${esc(S.errors.voice)}</p>` : ""}${S.notes.voice ? `<p class="st-note">${esc(S.notes.voice)}</p>` : ""}
      </div>
      <label class="field"><span>Atau pilih file suara sendiri</span><input type="file" accept="audio/*" data-anim-file="voice"${A.exporting ? " disabled" : ""}></label>
      ${A.voiceFile ? `<div class="st-opt-act"><button type="button" class="btn sm" data-st="anim-align"${S.running.has("align") || A.exporting || ctx.store.mode === "demo" ? " disabled" : ""}>${S.running.has("align") ? "Menganalisis kata…" : "Sinkron kata dengan AI (opsional)"}</button></div><p class="st-note">${A.voiceWords ? "Waktu kata dari AI sedang dipakai untuk sinkron." : "Sinkron kata memakai analisis suara biasa. Tombol di atas bisa mencoba waktu kata dari AI; hasilnya diperiksa dulu, dan kalau tidak masuk akal, tetap memakai cara biasa."}</p>` : ""}
      ${A.voiceFile ? `<p class="st-note">Suara dipakai: <b>${esc(A.voiceFile.name)}</b> (${mmss(A.voiceDur)}). Durasi adegan disesuaikan dengan suara. <button type="button" class="link" data-st="anim-clear" data-kind="voice">Hapus</button></p>` : `<p class="st-note">Rekam suaramu sendiri atau buat dengan alat suara gratis, lalu pilih filenya di sini. Tanpa suara, video tetap bisa diekspor (bisu).</p>`}
      <label class="field"><span>Musik latar (opsional)</span><input type="file" accept="audio/*" data-anim-file="music"${A.exporting ? " disabled" : ""}></label>
      ${A.musicFile ? `<p class="st-note">Musik: <b>${esc(A.musicFile.name)}</b> <button type="button" class="link" data-st="anim-clear" data-kind="music">Hapus</button></p>` : ""}
      <label class="field"><span>Volume musik</span><select data-anim-opt="musicVol"${A.exporting ? " disabled" : ""}>${sel([0.08, 0.15, 0.25].map((n) => ({ id: n, label: Math.round(n * 100) + "%" })), o.musicVol)}</select></label>
      <p class="st-note">Pakai musik yang bebas hak cipta atau milikmu sendiri.</p>
    </div>
  </div>
  <div class="runbar anim-export">
    ${A.exporting
      ? `<progress id="anim-prog" max="1" value="0"></progress><p class="st-note" id="anim-prog-text">Merekam…</p><p class="st-note"><b>Jangan pindah tab atau menutup halaman</b> sampai selesai. Perekaman berjalan sepanjang durasi video.</p><button type="button" class="btn" data-st="anim-cancel">Batalkan</button>`
      : `<button type="button" class="btn primary" data-st="anim-export"${fmt ? "" : " disabled"}>${r || p.render?.status === "done" ? "Ekspor ulang" : "Ekspor video"}</button>
         <p class="st-note">${fmt ? `Format hasil: <b>${fmt.ext.toUpperCase()}</b>.${fmt.ext === "webm" ? " Browser ini merekam WebM. Instagram dan TikTok lebih aman dengan MP4: pakai Chrome atau Edge terbaru di komputer, atau ubah ke MP4 lewat CapCut." : ""}` : "Browser ini tidak bisa merekam video. Pakai Chrome atau Edge di komputer."}</p>`}
  </div>
  <div class="sub-box">
    <h3>Subtitle</h3>
    <p class="st-note">Subtitle dibuat otomatis dari naskah dan waktunya mengikuti adegan. Salin atau unduh untuk dipakai di web atau aplikasi lain.</p>
    <div class="st-opt-act">
      <button type="button" class="btn sm" data-st="copy-srt">Salin subtitle (SRT)</button>
      <button type="button" class="btn sm" data-st="copy-plain">Salin teks saja</button>
      <button type="button" class="btn sm" data-st="dl-srt">Unduh subtitle (.srt)</button>
    </div>
  </div>
  <h3>Timeline</h3>
  <p class="st-note">Klik blok untuk melompat ke adegan itu. Ubah durasi per adegan (detik) untuk mengatur ritme video. Durasi juga mengikuti panjang suara bila ada.</p>
  <div class="tl-strip" id="tl-strip" role="list">${timelineBlocks(scenes, A.tl)}</div>
  <h3>Foto adegan (opsional)</h3>
  <p class="st-note">Pasang foto di adegan tertentu. Foto akan bergerak pelan dan menjadi latar adegan itu, menggantikan karakter. Foto tidak tersimpan di proyek, jadi pasang ulang setelah membuka proyek lagi.</p>
  <div class="photo-list">${scenes.map((sc, i) => {
    const ph = A.photos[i];
    return `<div class="photo-row"><span>Adegan ${i + 1}</span>${ph
      ? `<img src="${esc(ph.url)}" alt="Foto adegan ${i + 1}" class="photo-thumb"><button type="button" class="btn sm" data-st="photo-clear" data-idx="${i}"${A.exporting ? " disabled" : ""}>Hapus foto</button>`
      : `<input type="file" accept="image/*" data-photo="${i}"${A.exporting ? " disabled" : ""}>`}</div>`;
  }).join("")}</div>
  ${S.errors.animate ? `<p class="st-error" role="alert">${esc(S.errors.animate)}</p>` : ""}${S.notes.animate ? `<p class="st-note">${esc(S.notes.animate)}</p>` : ""}
  ${r
    ? `<h3>Hasil</h3><video class="st-video" controls playsinline src="${esc(r.url)}"></video>
       <p class="dl-row"><button type="button" class="btn primary sm" data-st="dl-pick">Simpan video…</button> <a class="btn sm" href="${esc(r.url)}" download="${esc(r.name)}">Unduh cepat ${esc(r.ext.toUpperCase())} (${formatBytes(r.size)})</a></p>
       <p class="st-note">"Simpan video…" memberi pilihan folder dan nama file (Chrome dan Edge di komputer). Browser lain memakai unduhan biasa.</p>
       ${r.saved ? `<p class="st-note">Tersimpan online di proyek: <b>${esc(r.savedTo || "")}</b>.</p>` : ""}
       <div class="save-to">
         <label class="field"><span>Pindahkan proyek ke tahap</span>
           <select data-save-target>
             <option value="">Tetap di tahap sekarang (${esc(STAGES[stageIndex(it.status)]?.label || "")})</option>
             ${STAGES.map((x) => `<option value="${x.id}"${x.id === it.status ? " selected" : ""}>${esc(x.label)}</option>`).join("")}
           </select>
         </label>
         <button type="button" class="btn sm" data-st="anim-save-to"${A.saving ? " disabled" : ""}>${A.saving ? "Menyimpan…" : "Simpan video ke proyek ini"}</button>
         <p class="st-note">Ekspor tidak otomatis tersimpan. Pilih tahap tujuan, lalu klik simpan. Video disimpan ke proyek ini dan proyek dipindahkan ke tahap itu. Penyimpanan berjalan di belakang, jadi kamu tetap bisa lanjut bekerja.</p>
       </div>
       ${r.hidden ? `<p class="st-note">Tab sempat disembunyikan saat merekam, jadi video bisa tersendat. Periksa hasilnya; kalau patah-patah, ekspor ulang dan biarkan tab terbuka.</p>` : ""}`
    : saved
      ? S.urls.video
        ? `<h3>Video tersimpan</h3><video class="st-video" controls playsinline src="${esc(S.urls.video)}"></video><p><a class="btn sm" href="${esc(S.urls.video)}" download="video.${esc(p.render.ext || "mp4")}">Unduh video tersimpan</a></p>`
        : `<p><button type="button" class="btn sm" data-st="load-video">Muat video yang pernah diekspor</button></p>`
      : ""}`;
}

function panelCaption(it) {
  const p = it.pipeline;
  const k = p.pack;
  return `<h2>Caption dan jadwal</h2><p class="st-lead">Caption, deskripsi, hashtag, dan rekomendasi waktu tayang untuk Instagram Reels dan TikTok.</p>
  ${runBar("caption", "Buat caption dan jadwal", Boolean(k))}
  ${k ? `${mockBadge(k)}<label class="field"><span>Caption</span><textarea rows="4" data-pack="caption">${esc(k.caption || "")}</textarea></label>
  <label class="field"><span>Hashtag (pisahkan dengan spasi)</span><input type="text" data-pack="hashtags" value="${esc((k.hashtags || []).map((h) => "#" + h.replace(/^#/, "")).join(" "))}"></label>
  <label class="field"><span>Deskripsi</span><textarea rows="2" data-pack="description">${esc(k.description || "")}</textarea></label>
  <button type="button" class="btn sm" data-st="copy-pack">Salin caption dan hashtag</button>
  ${k.bestTimes?.length ? `<h3>Waktu tayang yang disarankan</h3>
  <ul class="st-times">${k.bestTimes.map((t, i) => `<li><b>${esc(platformOf(t.platform).label)}</b> ${esc(fmtShort(t.date))}, ${esc(t.time)} WIB <span class="muted">${esc(t.reason || "")}</span>
    <button type="button" class="btn sm${it.publish_date === t.date ? " primary" : ""}" data-st="use-time" data-i="${i}">${it.publish_date === t.date ? "Dipakai" : "Pakai jadwal ini"}</button></li>`).join("")}</ul>` : ""}
  ${k.note ? `<p class="st-note">${esc(k.note)}</p>` : ""}` : ""}`;
}

// Langkah Publikasi = Publishing Center (js/publishing.js). Penandaan manual lama tetap ada sebagai cadangan di dalamnya.
function panelPublish(it) {
  return publishingHTML(it);
}

function panelAnalytics(it) {
  const p = it.pipeline;
  const m = p.metrics || [];
  const n = (id, label) => `<label class="field"><span>${label}</span><input type="number" min="0" name="${id}" inputmode="numeric"></label>`;
  const ins = p.insight;
  return `<h2>Performa</h2><p class="st-lead">Catat angka dari Instagram atau TikTok, lalu minta agen membaca polanya untuk produksi berikutnya.</p>
  <form data-metric-form class="metric-form"><div class="st-grid">
    <label class="field"><span>Platform</span><select name="platform">${sel(PLATFORMS.slice(0, 4), "instagram")}</select></label>
    <label class="field"><span>Tanggal</span><input type="date" name="date" value="${todayStr()}"></label>
    ${n("views", "Penayangan")}${n("likes", "Suka")}${n("comments", "Komentar")}${n("shares", "Dibagikan")}${n("saves", "Disimpan")}${n("watch", "Rata-rata ditonton (%)")}
  </div><button type="submit" class="btn">Tambah catatan</button></form>
  ${m.length ? `<div class="table-wrap st-metrics"><table class="list"><thead><tr><th>Tanggal</th><th>Platform</th><th>Tayang</th><th>Suka</th><th>Komentar</th><th>Bagikan</th><th>Simpan</th><th>Tonton %</th></tr></thead><tbody>${m.map((x) => `<tr><td>${esc(fmtShort(x.date))}</td><td>${esc(platformOf(x.platform).label)}</td><td class="num">${x.views}</td><td class="num">${x.likes}</td><td class="num">${x.comments}</td><td class="num">${x.shares}</td><td class="num">${x.saves}</td><td class="num">${x.watch || "-"}</td></tr>`).join("")}</tbody></table></div>` : ""}
  ${runBar("analytics", "Analisis performa", Boolean(ins))}
  ${ins ? `${mockBadge(ins)}<p class="st-summary">${esc(ins.summary || "")}</p>
    ${ins.whatWorked?.length ? `<h3>Yang berhasil</h3><ul>${ins.whatWorked.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
    ${ins.whatToImprove?.length ? `<h3>Yang bisa diperbaiki</h3><ul>${ins.whatToImprove.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
    ${ins.nextIdeas?.length ? `<h3>Ide berikutnya</h3><ul>${ins.nextIdeas.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
    ${ins.caveat ? `<p class="st-note">${esc(ins.caveat)}</p>` : ""}` : ""}`;
}

const PANELS = { brief: panelBrief, research: panelResearch, hooks: panelHooks, script: panelScript, scenes: panelScenes, animate: panelAnimate, caption: panelCaption, publish: panelPublish, analytics: panelAnalytics };

export function studioHTML() {
  const it = item();
  if (!it) return `<p class="empty">Proyek tidak ditemukan.</p>`;
  const p = it.pipeline;
  if (!PANELS[S.step]) S.step = "brief";
  const doneN = STEPS.filter((s) => stepDone(p, s.id)).length;
  const demo = ctx.store.mode === "demo";
  const busyAuto = S.auto || S.running.has("quick");
  return `<div class="studio">
    <div class="studio-top">
      <button type="button" class="btn sm" data-st="back">Kembali ke papan</button>
      <div class="studio-title"><h1>${esc(it.title)}</h1><p class="muted">${platHTMLInline(it.platform)}${esc(STAGES[stageIndex(it.status)].label)}, ${doneN} dari ${STEPS.length} langkah</p></div>
      <div class="studio-actions">
        <button type="button" class="btn sm" data-st="open-detail">Detail dan file</button>
        <button type="button" class="btn primary" data-st="auto"${busyAuto ? " disabled" : ""}>${busyAuto ? "Agen bekerja…" : "Buat semuanya"}</button>
      </div>
    </div>
    ${demo ? `<p class="st-banner">Mode demo: agen memakai contoh otomatis, bukan AI. Animasi dan ekspor video tetap berfungsi. Sambungkan Supabase dan isi kunci AI di Vercel untuk hasil sungguhan (lihat README).</p>` : ""}
    <div class="studio-grid">
      <nav class="steps" aria-label="Langkah produksi"><ol>${STEPS.map((s, i) => {
        const run = S.running.has(s.id) || (s.id === "script" && S.running.has("quick"));
        const d = stepDone(p, s.id);
        return `<li><button type="button" class="step${S.step === s.id ? " cur" : ""}${d ? " done" : ""}${run ? " run" : ""}" data-st="goto" data-step="${s.id}"${S.step === s.id ? ' aria-current="step"' : ""}><span class="dot" aria-hidden="true">${d ? "✓" : i + 1}</span>${s.label}${run ? '<span class="sr"> sedang berjalan</span>' : ""}</button></li>`;
      }).join("")}</ol></nav>
      <section class="st-panel" aria-live="polite">${PANELS[S.step](it)}</section>
    </div>
  </div>`;
}

const platHTMLInline = (id) => `<span class="plat"><i style="background:${platformOf(id).color}"></i>${platformOf(id).label}</span> `;

export function studioListHTML(items) {
  if (!items.length) return `<p class="empty">Belum ada proyek. Tulis perintah di kolom kuning, lalu tekan "Buat dengan AI".</p>`;
  return `<div class="table-wrap"><table class="list"><thead><tr><th>Proyek</th><th>Platform</th><th>Langkah selesai</th><th></th></tr></thead><tbody>${[...items].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map((it) => {
    const n = STEPS.filter((s) => stepDone(it.pipeline, s.id)).length;
    return `<tr data-studio-open="${it.id}" tabindex="0"><td class="t-title"><strong>${esc(it.title)}</strong></td><td>${platHTMLInline(it.platform)}</td>
      <td><span class="stage-cell"><span class="pips">${STEPS.map((_, i) => `<i class="${i < n ? "on" : ""}"></i>`).join("")}</span>${n}/${STEPS.length}</span></td>
      <td><button type="button" class="btn sm" data-st="open" data-id-open="${it.id}">Buka Studio</button></td></tr>`;
  }).join("")}</tbody></table></div>`;
}

// ---------------------------------------------------------------------------
// Aksi
// ---------------------------------------------------------------------------
function renumber(list) {
  return list.map((s, i) => ({ ...s, n: i + 1 }));
}

async function onClick(e) {
  const open = e.target.closest("[data-studio-open]");
  if (open && !e.target.closest("button")) return openStudio(open.dataset.studioOpen);
  const tlBlock = e.target.closest("[data-tl-seek]");
  if (tlBlock && !e.target.closest("input")) {
    const A0 = S.anim;
    if (A0.player && A0.tl) {
      A0.player.pause();
      A0.player.seek(Number(tlBlock.dataset.tlSeek));
      tick(A0.player.t, false);
    }
    return;
  }
  const b = e.target.closest("[data-st]");
  if (!b) return;
  const a = b.dataset.st;
  const it = item();
  const p = it?.pipeline;
  if (a === "open") return openStudio(b.dataset.idOpen);
  if (!it) return;

  if (a === "back") {
    S.anim.player?.pause();
    ctx.state.view = "papan";
    ctx.render();
  } else if (a === "goto") {
    S.anim.player?.pause();
    S.step = b.dataset.step;
    repaint();
    if (S.step === "publish") onPublishOpened(it);
  } else if (a === "run") {
    runStep(b.dataset.step, S.instr[b.dataset.step] || "");
  } else if (a === "run-quick") {
    if (!p.brief) p.brief = { durationSec: 45, style: "edukasi" };
    const r = await runStep("quick");
    if (r.ok) {
      S.step = "animate";
      repaint();
    }
  } else if (a === "auto") {
    autopilot();
  } else if (a === "open-detail") {
    ctx.openDetail(it.id);
  } else if (a === "pick-idea") {
    p.ideaPick = Number(b.dataset.i);
    await persist();
    repaint();
  } else if (a === "save-idea") {
    const d = p.research.ideas[Number(b.dataset.i)];
    try {
      const row = await ctx.store.create(blankItem({ title: d.title, idea: [d.angle, d.why].filter(Boolean).join(". "), platform: it.platform, status: "ide", pipeline: { brief: { ...p.brief, prompt: d.title } } }));
      ctx.mergeItem(row);
      ctx.toast("Ide disimpan ke papan");
    } catch (err) {
      ctx.toast(ctx.errMsg(err), "error");
    }
  } else if (a === "pick-hook") {
    p.hookPick = Number(b.dataset.i);
    await persist();
    repaint();
  } else if (a === "scenes-auto") {
    if (!p.script?.text?.trim()) return;
    p.scenes = autoScenes(p.script.text, { title: ribbonTitle(it.title) });
    p.scenesMock = false;
    delete S.errors.scenes;
    S.notes.scenes = "Adegan dibuat otomatis dari kata kunci di naskah, tanpa AI.";
    await persist();
    repaint();
  } else if (a === "scene-add" || a === "scene-del") {
    const list = sanitizeScenes(p.scenes || []);
    const at = Number(b.dataset.n) - 1;
    if (a === "scene-add") list.splice(at + 1, 0, sanitizeScene({ narration: "Tulis narasi adegan ini.", seconds: 4, bg: list[at]?.bg, action: "diam" }, at + 1));
    else if (list.length > 1) list.splice(at, 1);
    p.scenes = renumber(list);
    await persist();
    repaint();
  } else if (a === "anim-play") {
    const pl = S.anim.player;
    if (!pl) return;
    pl.playing ? pl.pause() : pl.play();
  } else if (a === "copy-srt" || a === "copy-plain" || a === "dl-srt") {
    const f = subtitleFiles(p, S.anim.voiceDur, S.anim.voiceAn, S.anim.voiceWords);
    if (!f.plain.trim()) return ctx.toast("Naskah kosong. Buat adegan dulu.", "error");
    const text = a === "copy-plain" ? f.plain : f.srt;
    if (a === "dl-srt") {
      const slug = (it.title || "subtitle").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "subtitle";
      const url = URL.createObjectURL(new Blob([text], { type: "application/x-subrip;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${slug}.srt`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } else {
      try {
        await navigator.clipboard.writeText(text);
        ctx.toast(a === "copy-plain" ? "Teks subtitle disalin" : "Subtitle SRT disalin");
      } catch {
        ctx.toast("Tidak bisa menyalin otomatis. Pilih Unduh subtitle lalu buka filenya.", "error");
      }
    }
  } else if (a === "anim-voice-ai") {
    makeVoice();
  } else if (a === "anim-align") {
    alignVoiceWords();
  } else if (a === "anim-export") {
    exportAnim();
  } else if (a === "anim-cancel") {
    S.anim.abort?.abort();
  } else if (a === "anim-clear") {
    const A = S.anim;
    const k = b.dataset.kind;
    if (A[k + "Url"]) URL.revokeObjectURL(A[k + "Url"]);
    A[k + "File"] = null;
    A[k + "Url"] = "";
    if (k === "voice") { A.voiceDur = 0; A.voiceAn = null; A.voiceWords = null; }
    repaint();
  } else if (a === "load-video") {
    try {
      S.urls.video = await ctx.store.signedUrl(p.render.path);
      repaint();
    } catch (err) {
      ctx.toast(ctx.errMsg(err), "error");
    }
  } else if (a === "photo-clear") {
    const i = Number(b.dataset.idx);
    const ph = S.anim.photos[i];
    if (ph?.url) URL.revokeObjectURL(ph.url);
    delete S.anim.photos[i];
    const sc = item()?.pipeline?.scenes?.[i];
    if (sc?.photo) {
      const meta = sc.photo;
      delete sc.photo;
      await persist();
      if (ctx.store.canUpload) await ctx.store.removeFile(meta).catch(() => {});
    }
    rebuildAnim(0);
    repaint();
  } else if (a === "anim-save-to") {
    await saveVideoTo();
  } else if (a === "dl-pick") {
    await pickSave(S.anim.result);
  } else if (a === "copy-pack") {
    try {
      await navigator.clipboard.writeText(packText(p.pack));
      ctx.toast("Caption disalin");
    } catch {
      ctx.toast("Tidak bisa menyalin otomatis. Blok teksnya lalu salin manual.", "error");
    }
  } else if (a === "use-time") {
    const t = p.pack.bestTimes[Number(b.dataset.i)];
    const extra = { publish_date: t.date };
    if (stageIndex(it.status) < stageIndex("siap") && p.render?.status === "done") extra.status = "siap";
    await persist(extra);
    repaint();
    ctx.toast("Jadwal dipakai");
  } else if (a === "published") {
    p.published = { ...p.published, [b.dataset.platform]: todayStr() };
    const extra = { status: "terupload" };
    if (!it.publish_date) extra.publish_date = todayStr();
    await persist(extra);
    repaint();
    ctx.toast("Ditandai sudah tayang");
  }
}

async function onChange(e) {
  const it = item();
  if (!it || ctx.state.view !== "studio") return;
  const p = it.pipeline;
  const t = e.target;
  if (t.dataset.tlDur !== undefined) {
    const i = Number(t.dataset.tlDur);
    const v = Math.min(10, Math.max(2, Number(t.value) || 3));
    const sc = it.pipeline.scenes?.[i];
    if (!sc) return;
    sc.seconds = v;
    await persist({ scenes: it.pipeline.scenes });
    rebuildAnim(S.anim.player?.t || 0);
    repaint();
    return;
  }
  if (t.dataset.photo !== undefined && t.type === "file") {
    const i = Number(t.dataset.photo);
    const file = t.files?.[0];
    if (!file) return;
    try {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.src = url;
      await img.decode();
      S.anim.photos[i] = { file, url, img, path: "", file: null };
      if (ctx.store.canUpload) {
        const meta = await ctx.store.uploadFile(it, file);
        S.anim.photos[i].path = meta.path;
        it.pipeline.scenes[i].photo = meta;
        await persist();
      }
      S.errors.animate = "";
      rebuildAnim(0);
    } catch {
      S.errors.animate = "Foto tidak bisa dibaca. Pakai JPG, PNG, atau WebP.";
    }
    repaint();
    return;
  }
  if (t.dataset.brief) {
    p.brief = { durationSec: 45, style: "edukasi", ...p.brief };
    p.brief[t.dataset.brief] = t.dataset.brief === "durationSec" ? Number(t.value) : t.value.trim();
    const extra = {};
    if (t.dataset.brief === "prompt" && t.value.trim() && !p.script) extra.title = t.value.trim().slice(0, 80);
    persist(extra);
  } else if ("script" in t.dataset) {
    p.script = { ...p.script, text: t.value };
    persist({ script: t.value }).then(() => {
      const m = $meta();
      if (m) m.textContent = `${wordCount(t.value)} kata, sekitar ${Math.round(wordCount(t.value) / WPS)} detik.`;
    });
  } else if (t.dataset.sceneField) {
    const list = sanitizeScenes(p.scenes || []);
    const sc = list.find((s) => s.n === Number(t.dataset.n));
    if (!sc) return;
    const k = t.dataset.sceneField;
    if (k === "narration" && !t.value.trim()) {
      ctx.toast("Narasi tidak boleh kosong. Hapus adegannya bila tidak dipakai.", "error");
      return repaint();
    }
    if (k === "highlight") sc.highlight = t.value.split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
    else if (k === "seconds") sc.seconds = Number(t.value) || sc.seconds;
    else sc[k] = t.value;
    p.scenes = list.map((s) => sanitizeScene(s, s.n - 1));
    await persist();
    if (k === "seconds" || k === "narration") repaint();
  } else if ("voiceId" in t.dataset) {
    p.voice = { ...p.voice, voiceId: t.value.trim() };
    persist();
  } else if (t.dataset.voiceOpt) {
    const key = t.dataset.voiceOpt;
    const val = key === "speed" ? Number(t.value) : t.value;
    p.voice = { ...p.voice, [key]: val };
    persist();
  } else if (t.dataset.animOpt) {
    p.anim = { ...p.anim, [t.dataset.animOpt]: t.dataset.animOpt === "musicVol" ? Number(t.value) : t.value };
    persist();
    rebuildAnim(S.anim.player?.t || 0);
  } else if (t.dataset.animFile) {
    const f = t.files?.[0];
    const kind = t.dataset.animFile;
    const A = S.anim;
    if (!f) return;
    if (f.size > 80 * 1024 * 1024) return ctx.toast("File audio terlalu besar (maks. 80 MB).", "error");
    const dur = await audioDuration(f);
    if (!dur) return ctx.toast("File audio ini tidak bisa dibaca. Coba MP3, WAV, atau M4A.", "error");
    if (A[kind + "Url"]) URL.revokeObjectURL(A[kind + "Url"]);
    A[kind + "File"] = f;
    A[kind + "Url"] = URL.createObjectURL(f);
    if (kind === "voice") {
      A.voiceDur = dur;
      A.voiceAn = await analyzeVoice(f);
      A.voiceWords = null;
      rebuildAnim(S.anim.player?.t || 0);
    }
    repaint();
  } else if (t.dataset.pack) {
    if (t.dataset.pack === "hashtags") p.pack.hashtags = t.value.split(/\s+/).map((h) => h.replace(/^#/, "")).filter(Boolean);
    else p.pack[t.dataset.pack] = t.value;
    persist({ caption: packText(p.pack) });
  }
}
const $meta = () => document.getElementById("script-meta");

async function addMetric(fd) {
  const it = item();
  const num = (k) => Math.max(0, Number(fd.get(k)) || 0);
  const row = { platform: String(fd.get("platform")), date: String(fd.get("date")) || todayStr(), views: num("views"), likes: num("likes"), comments: num("comments"), shares: num("shares"), saves: num("saves"), watch: num("watch") };
  it.pipeline.metrics = [...(it.pipeline.metrics || []), row];
  await persist();
  repaint();
  ctx.toast("Catatan ditambahkan");
}
