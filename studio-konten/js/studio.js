// AI Media Studio: ruang kerja satu proyek, dari brief sampai performa.
// Semua hasil agen disimpan di item.pipeline (kolom JSON "pipeline" di tabel contents).
import { callAgent, callVisuals, callVoice } from "./agents.js";
import { esc, platformOf, PLATFORMS, STAGES, todayStr, parseDate, toStr, fmtShort, stageIndex, blankItem } from "./model.js";

const WPS = 2.4;

export const STEPS = [
  { id: "brief", label: "Brief" },
  { id: "research", label: "Riset dan ide" },
  { id: "hooks", label: "Hook" },
  { id: "script", label: "Naskah" },
  { id: "storyboard", label: "Storyboard" },
  { id: "visuals", label: "Visual" },
  { id: "voice", label: "Suara" },
  { id: "render", label: "Render video" },
  { id: "caption", label: "Caption dan jadwal" },
  { id: "publish", label: "Publikasi" },
  { id: "analytics", label: "Performa" },
];

const stepDone = (p, id) => ({
  brief: () => Boolean(p.brief),
  research: () => Boolean(p.research),
  hooks: () => Boolean(p.hooks?.list?.length),
  script: () => Boolean(p.script?.text),
  storyboard: () => Boolean(p.scenes?.length),
  visuals: () => Boolean(p.scenes?.some((s) => s.clip)),
  voice: () => Boolean(p.voice?.path),
  render: () => p.render?.status === "done",
  caption: () => Boolean(p.pack),
  publish: () => Boolean(p.published && Object.keys(p.published).length),
  analytics: () => Boolean(p.metrics?.length),
})[id]();

const ideaOf = (p) => p.research?.ideas?.[p.ideaPick ?? 0];
const hookOf = (p) => p.hooks?.list?.[p.hookPick ?? p.hooks?.best ?? 0];
const wordCount = (s) => String(s || "").trim().split(/\s+/).filter(Boolean).length;

const S = {
  id: null,
  step: "brief",
  running: new Set(),
  errors: {},
  notes: {}, // pesan non-error per langkah (mis. "dilewati")
  instr: {},
  auto: null,
  urls: {}, // url bertanda tangan: voice, video
  poll: null,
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
  });
  v.addEventListener("submit", (e) => {
    const f = e.target.closest("[data-metric-form]");
    if (!f) return;
    e.preventDefault();
    addMetric(new FormData(f));
  });
}

export function openStudio(id, step) {
  const it = ctx.byId(id);
  if (!it) return;
  S.id = id;
  S.step = step || (stepDone(it.pipeline, "brief") ? firstOpenStep(it.pipeline) : "brief");
  S.urls = {};
  S.errors = {};
  S.notes = {};
  ctx.state.view = "studio";
  ctx.state.studioId = id;
  ctx.render();
  ensurePoll();
  window.scrollTo({ top: 0 });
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
  ensurePoll();
}

// ---------------------------------------------------------------------------
// Menjalankan langkah
// ---------------------------------------------------------------------------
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
    } else if (step === "storyboard") {
      if (!p.script?.text) throw new Error("Tulis naskah dulu.");
      const r = await callAgent(ctx.store, "storyboard", { ...base, script: p.script.text });
      p.scenes = (r.result.scenes || []).map((s, i) => ({ ...s, n: i + 1 }));
      p.scenesMock = r.mock;
    } else if (step === "visuals") {
      if (!p.scenes?.length) throw new Error("Buat storyboard dulu.");
      const todo = p.scenes.filter((s) => !s.manual);
      const r = await callVisuals(ctx.store, todo.map((s) => ({ n: s.n, query: s.stockQuery, seconds: s.seconds })));
      if (r.unavailable) {
        S.notes[step] = r.unavailable + " Kamu tetap bisa menempel URL klip sendiri di tiap adegan.";
        return { skipped: r.unavailable };
      }
      for (const c of r.clips) {
        const sc = p.scenes.find((s) => s.n === c.n);
        if (!sc) continue;
        if (c.error) {
          sc.clipError = c.error;
          continue;
        }
        Object.assign(sc, { clip: c.url, clipThumb: c.thumb, credit: c.credit, page: c.page, clipError: "" });
      }
    } else if (step === "voice") {
      if (!p.script?.text) throw new Error("Tulis naskah dulu.");
      const r = await callVoice(ctx.store, { contentId: it.id, text: p.script.text, voiceId: p.voice?.voiceId || undefined });
      if (r.unavailable) {
        S.notes[step] = r.unavailable;
        return { skipped: r.unavailable };
      }
      p.voice = { ...p.voice, path: r.voice.path, size: r.voice.size, at: new Date().toISOString() };
      delete S.urls.voice;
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

// Autopilot: urutan utama berjalan satu per satu, lalu visual, suara, dan caption berjalan paralel.
async function autopilot() {
  const it = item();
  const p = it.pipeline;
  if (S.auto) return;
  if (!p.brief) p.brief = { durationSec: 45, style: "edukasi" };
  S.auto = true;
  repaint();
  const skipped = [];
  try {
    const serial = [["research", !p.research], ["hooks", !p.hooks], ["script", !p.script?.text], ["storyboard", !p.scenes?.length]];
    for (const [id, need] of serial) {
      if (!need) continue;
      S.step = id;
      const r = await runStep(id);
      if (r.error) throw r.error;
    }
    const parallel = [
      ["visuals", !p.scenes.some((s) => s.clip)],
      ["voice", !p.voice?.path],
      ["caption", !p.pack],
    ].filter(([, need]) => need);
    const results = await Promise.all(parallel.map(([id]) => runStep(id).then((r) => [id, r])));
    for (const [id, r] of results) if (r.skipped) skipped.push(STEPS.find((s) => s.id === id).label);
    S.step = "render";
    if (ctx.store.mode !== "demo" && p.render?.status !== "done" && !["queued", "running"].includes(p.render?.status)) await queueRender();
    ctx.toast(skipped.length ? `Selesai. Dilewati: ${skipped.join(", ")}.` : "Semua langkah selesai.");
  } catch (err) {
    ctx.toast(ctx.errMsg(err), "error");
  } finally {
    S.auto = null;
    repaint();
  }
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------
function renderSpec(p) {
  return {
    voice: p.voice?.path || null,
    music: p.renderOpts?.music || null,
    musicVolume: Number(p.renderOpts?.volume ?? 0.12),
    scenes: p.scenes.map((s) => ({ seconds: s.seconds, clip: s.clip || null, text: s.narration, onScreen: s.onScreenText || "" })),
  };
}

async function queueRender() {
  const it = item();
  const p = it.pipeline;
  if (!p.scenes?.length) throw new Error("Buat storyboard dulu.");
  S.running.add("render");
  repaint();
  try {
    const job = await ctx.store.createRenderJob(it.id, renderSpec(p));
    p.render = { jobId: job.id, status: "queued" };
    delete S.urls.video;
    await persist();
    ctx.toast("Masuk antrean render");
  } catch (err) {
    S.errors.render = ctx.errMsg(err);
  } finally {
    S.running.delete("render");
    repaint();
  }
}

function ensurePoll() {
  const it = item();
  const need = ctx.state.view === "studio" && it && ["queued", "running"].includes(it.pipeline.render?.status);
  if (need && !S.poll) {
    S.poll = setInterval(async () => {
      const cur = item();
      if (!cur || ctx.state.view !== "studio") return stopPoll();
      try {
        const job = await ctx.store.latestRenderJob(cur.id);
        if (job && job.id === cur.pipeline.render?.jobId && job.status !== cur.pipeline.render.status) {
          cur.pipeline.render = { jobId: job.id, status: job.status, path: job.output_path || undefined, error: job.error || undefined };
          await persist();
          repaint();
          if (job.status === "done") ctx.toast("Video selesai dirender");
          if (job.status === "failed") ctx.toast("Render gagal. Lihat detailnya di langkah Render.", "error");
        }
      } catch {
        /* coba lagi pada putaran berikutnya */
      }
    }, 4000);
  } else if (!need) stopPoll();
}
function stopPoll() {
  clearInterval(S.poll);
  S.poll = null;
}

// ---------------------------------------------------------------------------
// Tampilan
// ---------------------------------------------------------------------------
const sel = (list, v) => list.map((o) => `<option value="${o.id ?? o}"${(o.id ?? o) == v ? " selected" : ""}>${o.label ?? o}</option>`).join("");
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
  return `<h2>Brief</h2>
  <p class="st-lead">Tulis perintahnya seperti ke asisten. Kosongkan kalau kamu ingin agen mencari topik sendiri.</p>
  <label class="field"><span>Perintah</span>
    <textarea data-brief="prompt" rows="4" placeholder="Contoh: Buatkan video tentang bagaimana kecerdasan buatan akan mengubah dunia pendidikan dalam 10 tahun ke depan.">${esc(b.prompt || "")}</textarea></label>
  <div class="st-grid">
    <label class="field"><span>Durasi</span><select data-brief="durationSec">${sel([30, 45, 60, 90].map((n) => ({ id: n, label: n + " detik" })), b.durationSec || 45)}</select></label>
    <label class="field"><span>Gaya video</span><select data-brief="style">${sel([{ id: "edukasi", label: "Edukasi" }, { id: "sinematik", label: "Dokumenter sinematik" }], b.style || "edukasi")}</select></label>
    <label class="field"><span>Audiens</span><input type="text" data-brief="audience" value="${esc(b.audience || "")}" placeholder="Umum"></label>
    <label class="field"><span>Nada bicara</span><input type="text" data-brief="tone" value="${esc(b.tone || "")}" placeholder="Santai, seperti ke teman"></label>
  </div>
  <p class="st-note">Format keluaran: vertikal 9:16, 1080 × 1920, MP4.</p>`;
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
  return `<h2>Riset dan ide</h2><p class="st-lead">Agen mencari informasi terbaru, mengusulkan ide, dan menilai potensinya.</p>${runBar("research", p.brief?.prompt ? "Cari ide dan sumber" : "Cari ide otomatis", Boolean(r))}${out}`;
}

function panelHooks(it) {
  const p = it.pipeline;
  const h = p.hooks;
  const pick = p.hookPick ?? h?.best ?? 0;
  return `<h2>Hook</h2><p class="st-lead">Delapan alternatif pembuka untuk 3 detik pertama. Skor menilai daya tarik dan kejujuran terhadap isi video.</p>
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
  return `<h2>Naskah</h2><p class="st-lead">Narasi yang enak diucapkan. Kamu bebas menyuntingnya; perubahan tersimpan otomatis.</p>
  ${runBar("script", "Tulis naskah", Boolean(s))}
  ${s ? `${mockBadge(s)}<label class="field"><span>Naskah</span><textarea data-script rows="12">${esc(s.text)}</textarea></label>
    <p class="st-note" id="script-meta">${wordCount(s.text)} kata, sekitar ${Math.round(wordCount(s.text) / WPS)} detik (target ${dur} detik).${p.scenes?.length ? " Setelah menyunting, jalankan ulang Storyboard." : ""}</p>
    ${s.claims?.length ? `<h3>Klaim dalam naskah</h3><ul class="st-claims">${s.claims.map((c) => `<li class="${c.status === "perlu_dicek" ? "check" : ""}"><b>${c.status === "perlu_dicek" ? "Perlu dicek" : "Umum"}</b> ${esc(c.claim)}${c.note ? `<span class="muted"> ${esc(c.note)}</span>` : ""}</li>`).join("")}</ul>` : ""}` : ""}`;
}

function panelStoryboard(it) {
  const p = it.pipeline;
  const total = (p.scenes || []).reduce((a, s) => a + (Number(s.seconds) || 0), 0);
  return `<h2>Storyboard</h2><p class="st-lead">Naskah dipecah menjadi adegan lengkap dengan arahan visual dan kata kunci untuk video stok.</p>
  ${runBar("storyboard", "Buat storyboard", Boolean(p.scenes?.length))}
  ${p.scenes?.length ? `${p.scenesMock ? mockBadge({ mock: true }) : ""}<p class="st-note">${p.scenes.length} adegan, total sekitar ${total} detik.</p>
  <div class="scenes">${p.scenes.map((s) => `<article class="scene"><header><b>Adegan ${s.n}</b><span class="muted">${s.seconds} dtk</span></header>
    <p class="scene-narr">${esc(s.narration)}</p>
    <label class="field"><span>Arahan visual</span><textarea rows="2" data-scene-field="visual" data-n="${s.n}">${esc(s.visual || "")}</textarea></label>
    <label class="field"><span>Kata kunci video stok (bahasa Inggris)</span><input type="text" data-scene-field="stockQuery" data-n="${s.n}" value="${esc(s.stockQuery || "")}"></label></article>`).join("")}</div>` : ""}`;
}

function panelVisuals(it) {
  const p = it.pipeline;
  const busy = S.running.has("visuals");
  return `<h2>Visual</h2><p class="st-lead">Agen mencari klip vertikal gratis dari Pexels untuk tiap adegan. Punya klip hasil generator AI (Veo, Runway, Kling, dan sejenisnya)? Tempel URL https-nya di adegan yang sesuai, itu menggantikan klip stok.</p>
  ${p.scenes?.length ? `<div class="runbar"><button type="button" class="btn primary" data-st="run" data-step="visuals"${busy || S.auto ? " disabled" : ""}>${busy ? "Mencari klip…" : p.scenes.some((s) => s.clip) ? "Cari ulang klip stok" : "Cari video stok"}</button></div>` : `<p class="st-note">Buat storyboard dulu.</p>`}
  ${S.errors.visuals ? `<p class="st-error" role="alert">${esc(S.errors.visuals)}</p>` : ""}${S.notes.visuals ? `<p class="st-note">${esc(S.notes.visuals)}</p>` : ""}
  <div class="scenes">${(p.scenes || []).map((s) => `<article class="scene"><header><b>Adegan ${s.n}</b><span class="muted">${esc(s.stockQuery || "")}</span></header>
    ${s.clipThumb && !s.manual ? `<img class="thumb" src="${esc(s.clipThumb)}" alt="Pratinjau klip adegan ${s.n}" loading="lazy">` : ""}
    ${s.credit && !s.manual ? `<p class="muted">Video oleh ${esc(s.credit)} di <a href="${esc(s.page)}" target="_blank" rel="noopener noreferrer">Pexels</a></p>` : ""}
    ${s.clipError ? `<p class="st-error">${esc(s.clipError)}</p>` : ""}
    <label class="field"><span>URL klip sendiri (opsional)</span><input type="url" placeholder="https://" data-scene-field="manualClip" data-n="${s.n}" value="${s.manual ? esc(s.clip) : ""}"></label></article>`).join("")}</div>`;
}

function panelVoice(it) {
  const p = it.pipeline;
  const v = p.voice;
  return `<h2>Suara</h2><p class="st-lead">Voice-over bahasa Indonesia dari naskah, dibuat lewat ElevenLabs.</p>
  <label class="field"><span>Voice ID ElevenLabs (opsional jika sudah diisi di Vercel)</span><input type="text" data-voice-id value="${esc(v?.voiceId || "")}" placeholder="Salin dari pustaka suara ElevenLabs"></label>
  <div class="runbar"><button type="button" class="btn primary" data-st="run" data-step="voice"${S.running.has("voice") || S.auto || !p.script?.text ? " disabled" : ""}>${S.running.has("voice") ? "Membuat suara…" : v?.path ? "Buat ulang suara" : "Buat suara"}</button></div>
  ${S.errors.voice ? `<p class="st-error" role="alert">${esc(S.errors.voice)}</p>` : ""}${S.notes.voice ? `<p class="st-note">${esc(S.notes.voice)}</p>` : ""}
  ${v?.path ? `<div class="st-audio">${S.urls.voice ? `<audio controls src="${esc(S.urls.voice)}"></audio>` : `<button type="button" class="btn sm" data-st="play-voice">Muat pemutar</button>`}<span class="muted">${Math.round((v.size || 0) / 1024)} KB</span></div>` : ""}`;
}

function panelRender(it) {
  const p = it.pipeline;
  const r = p.render;
  const o = p.renderOpts || {};
  const demo = ctx.store.mode === "demo";
  const status = { queued: "Menunggu worker", running: "Sedang dirender", done: "Selesai", failed: "Gagal" }[r?.status];
  return `<h2>Render video</h2><p class="st-lead">Menyatukan adegan, voice-over, subtitle otomatis, dan musik latar menjadi MP4 vertikal 1080 × 1920.</p>
  ${demo ? `<p class="st-note">Render butuh Supabase dan worker. Di mode demo, bagian ini hanya menampilkan alurnya.</p>` : ""}
  <div class="st-grid">
    <label class="field"><span>Musik latar (URL https, opsional)</span><input type="url" data-render-opt="music" value="${esc(o.music || "")}" placeholder="https://… .mp3 bebas royalti"></label>
    <label class="field"><span>Volume musik</span><select data-render-opt="volume">${sel([0.06, 0.12, 0.2].map((n) => ({ id: n, label: Math.round(n * 100) + "%" })), o.volume ?? 0.12)}</select></label>
  </div>
  <div class="runbar"><button type="button" class="btn primary" data-st="queue-render"${demo || S.running.has("render") || S.auto || !p.scenes?.length || ["queued", "running"].includes(r?.status) ? " disabled" : ""}>${r?.status === "done" ? "Render ulang" : "Antrekan render"}</button></div>
  ${S.errors.render ? `<p class="st-error" role="alert">${esc(S.errors.render)}</p>` : ""}
  ${r ? `<p class="st-status ${r.status}"><b>${status}</b>${r.status === "failed" && r.error ? ": " + esc(r.error) : ""}${["queued", "running"].includes(r.status) ? ". Halaman ini memeriksa otomatis tiap beberapa detik." : ""}</p>` : ""}
  ${r?.status === "queued" ? `<p class="st-note">Worker belum mengambil pekerjaan ini. Jalankan <code>node worker/render.mjs</code> di komputer yang punya ffmpeg (lihat README).</p>` : ""}
  ${r?.status === "done" ? (S.urls.video ? `<video class="st-video" controls playsinline src="${esc(S.urls.video)}"></video><p><a class="btn sm" href="${esc(S.urls.video)}" download="video.mp4">Unduh MP4</a></p>` : `<button type="button" class="btn" data-st="load-video">Muat pratinjau dan unduhan</button>`) : ""}`;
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
  <h3>Waktu tayang yang disarankan</h3>
  <ul class="st-times">${(k.bestTimes || []).map((t, i) => `<li><b>${esc(platformOf(t.platform).label)}</b> ${esc(fmtShort(t.date))}, ${esc(t.time)} WIB <span class="muted">${esc(t.reason || "")}</span>
    <button type="button" class="btn sm${it.publish_date === t.date ? " primary" : ""}" data-st="use-time" data-i="${i}">${it.publish_date === t.date ? "Dipakai" : "Pakai jadwal ini"}</button></li>`).join("")}</ul>
  ${k.note ? `<p class="st-note">${esc(k.note)}</p>` : ""}` : ""}`;
}

function panelPublish(it) {
  const p = it.pipeline;
  const pub = p.published || {};
  const checks = [
    [p.render?.status === "done", "Video final sudah dirender"],
    [Boolean(p.pack), "Caption dan hashtag siap"],
    [Boolean(it.publish_date), `Jadwal tayang ditetapkan${it.publish_date ? ": " + fmtShort(it.publish_date) : ""}`],
  ];
  return `<h2>Publikasi</h2><p class="st-lead">Siapkan lalu unggah. Setelah tayang, tandai di sini supaya papan dan kalender ikut diperbarui.</p>
  <ul class="st-checks">${checks.map(([ok, t]) => `<li class="${ok ? "ok" : ""}"><span aria-hidden="true">${ok ? "✓" : "○"}</span> ${t}</li>`).join("")}</ul>
  <div class="st-pub">${["instagram", "tiktok"].map((id) => `<div><b>${platformOf(id).label}</b>
    ${pub[id] ? `<p class="due done">Tayang ${esc(fmtShort(pub[id]))}</p>` : `<button type="button" class="btn sm" data-st="published" data-platform="${id}">Tandai sudah diunggah</button>`}</div>`).join("")}</div>
  <p class="st-note">Posting otomatis ke Instagram dan TikTok belum aktif. Keduanya mewajibkan aplikasi developer yang disetujui dan token akun; lihat bagian "Tahap berikutnya" di README. Untuk sekarang, unduh MP4 dari langkah Render dan unggah dari aplikasinya.</p>`;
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

const PANELS = { brief: panelBrief, research: panelResearch, hooks: panelHooks, script: panelScript, storyboard: panelStoryboard, visuals: panelVisuals, voice: panelVoice, render: panelRender, caption: panelCaption, publish: panelPublish, analytics: panelAnalytics };

export function studioHTML() {
  const it = item();
  if (!it) return `<p class="empty">Proyek tidak ditemukan.</p>`;
  const p = it.pipeline;
  const doneN = STEPS.filter((s) => stepDone(p, s.id)).length;
  const demo = ctx.store.mode === "demo";
  return `<div class="studio">
    <div class="studio-top">
      <button type="button" class="btn sm" data-st="back">Kembali ke papan</button>
      <div class="studio-title"><h1>${esc(it.title)}</h1><p class="muted">${platHTMLInline(it.platform)}${esc(STAGES[stageIndex(it.status)].label)}, ${doneN} dari ${STEPS.length} langkah</p></div>
      <div class="studio-actions">
        <button type="button" class="btn sm" data-st="open-detail">Detail dan file</button>
        <button type="button" class="btn primary" data-st="auto"${S.auto ? " disabled" : ""}>${S.auto ? "Agen bekerja…" : "Jalankan semua langkah"}</button>
      </div>
    </div>
    ${demo ? `<p class="st-banner">Mode demo: agen memakai contoh otomatis, bukan AI. Sambungkan Supabase dan isi kunci di Vercel untuk hasil sungguhan (lihat README).</p>` : ""}
    <div class="studio-grid">
      <nav class="steps" aria-label="Langkah produksi"><ol>${STEPS.map((s, i) => {
        const run = S.running.has(s.id);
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
async function onClick(e) {
  const open = e.target.closest("[data-studio-open]");
  if (open && !e.target.closest("button")) return openStudio(open.dataset.studioOpen);
  const b = e.target.closest("[data-st]");
  if (!b) return;
  const a = b.dataset.st;
  const it = item();
  const p = it?.pipeline;
  if (a === "open") return openStudio(b.dataset.idOpen);
  if (!it) return;

  if (a === "back") {
    ctx.state.view = "papan";
    stopPoll();
    ctx.render();
  } else if (a === "goto") {
    S.step = b.dataset.step;
    repaint();
  } else if (a === "run") {
    runStep(b.dataset.step, S.instr[b.dataset.step] || "");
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
  } else if (a === "play-voice") {
    try {
      S.urls.voice = await ctx.store.signedUrl(p.voice.path);
      repaint();
    } catch (err) {
      ctx.toast(ctx.errMsg(err), "error");
    }
  } else if (a === "load-video") {
    try {
      S.urls.video = await ctx.store.signedUrl(p.render.path);
      repaint();
    } catch (err) {
      ctx.toast(ctx.errMsg(err), "error");
    }
  } else if (a === "queue-render") {
    queueRender();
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

function onChange(e) {
  const it = item();
  if (!it || ctx.state.view !== "studio") return;
  const p = it.pipeline;
  const t = e.target;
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
    const sc = p.scenes.find((s) => s.n === Number(t.dataset.n));
    if (!sc) return;
    if (t.dataset.sceneField === "manualClip") {
      const v = t.value.trim();
      if (v && !/^https:\/\//i.test(v)) {
        ctx.toast("URL klip harus diawali https://", "error");
        return;
      }
      if (v) Object.assign(sc, { clip: v, manual: true, clipThumb: "", credit: "", clipError: "" });
      else Object.assign(sc, { clip: "", manual: false });
    } else sc[t.dataset.sceneField] = t.value;
    persist().then(() => t.dataset.sceneField === "manualClip" && repaint());
  } else if (t.dataset.pack) {
    if (t.dataset.pack === "hashtags") p.pack.hashtags = t.value.split(/\s+/).map((h) => h.replace(/^#/, "")).filter(Boolean);
    else p.pack[t.dataset.pack] = t.value;
    persist({ caption: packText(p.pack) });
  } else if ("voiceId" in t.dataset) {
    p.voice = { ...p.voice, voiceId: t.value.trim() };
    persist();
  } else if (t.dataset.renderOpt) {
    p.renderOpts = { ...p.renderOpts, [t.dataset.renderOpt]: t.dataset.renderOpt === "volume" ? Number(t.value) : t.value.trim() };
    if (t.dataset.renderOpt === "music" && p.renderOpts.music && !/^https:\/\//i.test(p.renderOpts.music)) {
      ctx.toast("URL musik harus diawali https://", "error");
      p.renderOpts.music = "";
    }
    persist();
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
