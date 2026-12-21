// Data adegan animasi: kosakata yang dipahami mesin, pembersih keluaran AI, pembuat adegan otomatis
// (tanpa AI) dan perhitungan waktu. Semuanya fungsi murni tanpa canvas, jadi bisa dites di Node.
//
// PENTING: daftar nilai di VOCAB harus sama dengan yang disebut di prompt agen "animscenes" dan "quick"
// di api/_agents.js. Nilai di luar daftar otomatis diganti nilai bawaan oleh sanitizeScene().

export const WPS = 2.4; // kata per detik narasi bahasa Indonesia
export const MIN_SEC = 2;
export const MAX_SEC = 10;

export const VOCAB = {
  bg: [["kantor", "Kantor"], ["kota", "Kota malam"], ["kelas", "Kelas dan papan tulis"], ["kamar", "Kamar"], ["jalan", "Jalan"], ["alam", "Alam (desa, kebun, gunung)"], ["3d", "Padang 3D (Three.js)"], ["abstrak", "Abstrak (data)"]],
  emotion: [["netral", "Netral"], ["senang", "Senang"], ["kaget", "Kaget"], ["bingung", "Bingung"], ["sedih", "Sedih"], ["serius", "Serius"]],
  action: [["diam", "Berdiri"], ["jalan", "Berjalan"], ["tunjuk", "Menunjuk"], ["angkat_bahu", "Angkat bahu"], ["berpikir", "Berpikir"], ["rayakan", "Merayakan"], ["lambai", "Melambai"]],
  prop: [["tidak_ada", "Tanpa benda"], ["ponsel", "Ponsel"], ["kertas", "Kertas"], ["buku", "Buku"], ["grafik_naik", "Grafik naik"], ["grafik_turun", "Grafik turun"], ["koin", "Koin"], ["lampu", "Lampu ide"], ["tanya", "Tanda tanya"], ["seru", "Tanda seru"]],
  camera: [["diam", "Diam"], ["zoom_masuk", "Zoom masuk"], ["zoom_keluar", "Zoom keluar"], ["geser", "Geser"]],
  effect: [["tidak_ada", "Tanpa efek"], ["hujan", "Hujan"], ["bintang", "Bintang"]],
  style: [["flat", "Flat vector"], ["garis", "Garis neon"], ["papan", "Papan tulis"], ["pixel", "Pixel art"], ["komik", "Komik titik-titik"], ["lego", "LEGO (bata)"], ["3d", "3D lembut"]],
};

const ids = (k) => VOCAB[k].map((x) => x[0]);
const pick = (k, v, dflt) => (ids(k).includes(String(v)) ? String(v) : dflt);
// Gaya suara per adegan. Kosong = ikuti gaya umum di panel suara. Id sama dengan GEMINI_STYLES di api/voice.js.
export const VOICE_STYLES = [["", "Ikuti gaya umum"], ["netral", "Netral"], ["ceria", "Ceria"], ["tenang", "Tenang"], ["serius", "Serius"], ["semangat", "Semangat"], ["berbisik", "Berbisik"], ["dongeng", "Dongeng"], ["berita", "Berita"], ["ekspresif", "Ekspresif"]];
export const wordCount = (s) => String(s || "").trim().split(/\s+/).filter(Boolean).length;
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const norm = (w) => String(w).toLowerCase().replace(/[^\p{L}\p{N}%]/gu, "");

// Bersihkan satu adegan dari sumber mana pun (AI, tombol edit, data lama).
export function sanitizeScene(raw = {}, i = 0) {
  const narration = String(raw.narration ?? raw.text ?? "").replace(/\s+/g, " ").trim().slice(0, 600);
  const est = wordCount(narration) / WPS;
  const sec = Number(raw.seconds);
  const hl = Array.isArray(raw.highlight) ? raw.highlight : typeof raw.highlight === "string" ? raw.highlight.split(/[,;]+/) : [];
  return {
    n: i + 1,
    seconds: clamp(Number.isFinite(sec) && sec > 0 ? Math.round(sec * 10) / 10 : Math.round(est * 10) / 10 || 3, MIN_SEC, MAX_SEC),
    narration,
    caption: String(raw.caption ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
    highlight: hl.map((w) => String(w).trim()).filter(Boolean).slice(0, 4),
    title: String(raw.title ?? "").replace(/\s+/g, " ").trim().slice(0, 60),
    bg: pick("bg", raw.bg, "3d"),
    voiceStyle: VOICE_STYLES.some(([id]) => id && id === raw.voiceStyle) ? raw.voiceStyle : "",
    emotion: pick("emotion", raw.emotion, "netral"),
    action: pick("action", raw.action, "diam"),
    prop: pick("prop", raw.prop, "tidak_ada"),
    camera: pick("camera", raw.camera, "diam"),
    effect: pick("effect", raw.effect, "tidak_ada"),
  };
}

export function sanitizeScenes(list) {
  const out = (Array.isArray(list) ? list : []).map((s, i) => sanitizeScene(s, i)).filter((s) => s.narration);
  return out.map((s, i) => ({ ...s, n: i + 1 }));
}

// ---------------------------------------------------------------------------
// Pembuat adegan otomatis (tanpa AI): membaca kata kunci pada naskah.
// ---------------------------------------------------------------------------
const RULES = [
  { re: /\b(turun|melemah|anjlok|jatuh|rugi|merosot|krisis|resesi|inflasi|mahal)\b/i, prop: "grafik_turun", bg: "abstrak", emotion: "sedih" },
  { re: /\b(naik|meningkat|tumbuh|untung|melonjak|menguat|laba|bertambah)\b/i, prop: "grafik_naik", bg: "abstrak", emotion: "senang" },
  { re: /\b(uang|dolar|rupiah|harga|gaji|bunga|utang|bank|ekonomi|biaya|pajak|investasi|saham|modal|tabungan|kurs)\b/i, prop: "koin", bg: "abstrak" },
  { re: /\b(ide|solusi|cara|tips|rahasia|kunci|trik|strategi)\b/i, prop: "lampu", emotion: "senang", action: "tunjuk" },
  { re: /\b(sekolah|belajar|pelajar|kelas|ilmu|siswa|guru|kampus|kuliah|pendidikan)\b/i, prop: "buku", bg: "kelas" },
  { re: /\b(aturan|undang|hukum|pasal|konstitusi|peraturan|sidang|pemilu)\b/i, prop: "kertas", bg: "kantor", emotion: "serius" },
  { re: /\b(ponsel|hp|media sosial|scroll|aplikasi|internet|konten|tiktok|instagram|layar)\b/i, prop: "ponsel", bg: "kamar" },
  { re: /\b(malam|sedih|sepi|sendiri|lelah|capek|hujan|cemas|takut|khawatir|stres)\b/i, bg: "kamar", emotion: "sedih", effect: "hujan" },
  { re: /\b(kerja|kantor|bisnis|karier|atasan|rapat|perusahaan|usaha)\b/i, bg: "kantor" },
  { re: /\b(alam|desa|kebun|gunung|sungai|hutan|tani|petani|pantai|laut)\b/i, bg: "3d" },
  { re: /\b(kota|jakarta|negara|dunia|global|penduduk|warga)\b/i, bg: "kota", effect: "bintang" },
  { re: /\b(perjalanan|berjalan|langkah|jalan|mulai|maju)\b/i, bg: "jalan", action: "jalan" },
  { re: /\b(hebat|berhasil|menang|juara|bahagia|senang|seru)\b/i, emotion: "senang", action: "rayakan" },
  { re: /\b(ternyata|mengejutkan|tidak disangka|ajaib|rahasia|mengejutkan)\b/i, prop: "seru", emotion: "kaget" },
];
const BG_CYCLE = ["3d"]; // latar 3D jadi default untuk adegan tanpa kata kunci
const ACT_CYCLE = ["tunjuk", "diam", "angkat_bahu", "diam", "berpikir", "tunjuk"];
const CAM_CYCLE = ["zoom_masuk", "geser", "zoom_keluar", "diam"];

export function splitSentences(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return [];
  return t.match(/[^.!?…]+[.!?…]+["')\]]*|[^.!?…]+$/g)?.map((s) => s.trim()).filter(Boolean) || [t];
}

// Kata yang layak disorot: angka dan persen, nama berhuruf kapital di tengah kalimat, lalu kata terpanjang.
export function pickHighlights(text, max = 2) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const scored = words.map((w, i) => {
    const n = norm(w);
    let s = 0;
    if (/\d/.test(n)) s += 5;
    if (i > 0 && /^\p{Lu}/u.test(w) && n.length > 2) s += 3;
    s += Math.min(n.length, 12) / 4;
    if (n.length < 5) s -= 3;
    return { w: w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}%]+$/gu, ""), s, n };
  });
  const seen = new Set();
  return scored
    .filter((x) => x.w && x.s > 1)
    .sort((a, b) => b.s - a.s)
    .filter((x) => (seen.has(x.n) ? false : seen.add(x.n)))
    .slice(0, max)
    .map((x) => x.w);
}

export function autoScenes(script, opts = {}) {
  const sentences = splitSentences(script);
  const groups = [];
  let cur = "";
  for (const s of sentences) {
    cur = cur ? `${cur} ${s}` : s;
    if (wordCount(cur) >= 9) {
      groups.push(cur);
      cur = "";
    }
  }
  if (cur) {
    if (groups.length && wordCount(cur) < 5) groups[groups.length - 1] += ` ${cur}`;
    else groups.push(cur);
  }
  const scenes = groups.map((g, i) => {
    const base = { narration: g, bg: BG_CYCLE[i % BG_CYCLE.length], action: ACT_CYCLE[i % ACT_CYCLE.length], camera: CAM_CYCLE[i % CAM_CYCLE.length], emotion: "netral", prop: "tidak_ada", effect: "tidak_ada" };
    let applied = 0;
    const set = new Set();
    for (const r of RULES) {
      if (applied >= 2) break;
      if (!r.re.test(g)) continue;
      // Aturan yang cocok lebih dulu menang untuk tiap properti; yang sudah terisi tidak ditimpa.
      for (const k of ["prop", "bg", "emotion", "action", "effect"]) if (r[k] && !set.has(k)) (base[k] = r[k], set.add(k));
      applied++;
    }
    if (/\?/.test(g)) Object.assign(base, { prop: base.prop === "tidak_ada" ? "tanya" : base.prop, emotion: "bingung" });
    if (/!/.test(g) && base.prop === "tidak_ada") Object.assign(base, { prop: "seru", emotion: "kaget" });
    if (i === 0) Object.assign(base, { action: /\?/.test(g) ? "berpikir" : "lambai", emotion: /\?/.test(g) ? "bingung" : "kaget", camera: "zoom_masuk" });
    if (i === groups.length - 1 && groups.length > 2) Object.assign(base, { action: "lambai", emotion: "senang", prop: "tidak_ada", camera: "zoom_keluar" });
    return { ...base, highlight: pickHighlights(g), title: i === 0 ? opts.title || "" : "" };
  });
  return sanitizeScenes(scenes);
}

// ---------------------------------------------------------------------------
// Waktu
// ---------------------------------------------------------------------------
// Beri tiap adegan waktu mulai/selesai. Jika durasi suara diketahui, semua adegan diskalakan
// proporsional supaya pas dengan suara (ditambah sedikit jeda di akhir).
// Adegan penutup: kartu "ikuti" di akhir video (bisa dimatikan lewat opsi ending: false).
export const ENDING_TEXT = "Ikuti untuk bagian berikutnya";
// Kalimat penutup yang dibacakan suara secara default.
export const ENDING_SPOKEN = "Terima kasih. Ikuti untuk bagian berikutnya.";
export function endingScene(seconds = 2.5, spoken = "") {
  // Jika ada kalimat penutup, kalimat itu dibacakan dan dijadikan subtitel. Kosong = diam dengan teks bawaan.
  const line = String(spoken || "").trim();
  const first = line.split(/\s+/)[0] || "Ikuti";
  return sanitizeScene({ narration: line, seconds, bg: "abstrak", emotion: "senang", action: "rayakan", prop: "tidak_ada", effect: "bintang", title: "Terima kasih", caption: line || ENDING_TEXT, highlight: [first.replace(/[.,!?]$/, "")] }, 999);
}

// Adegan + adegan penutup (dibacakan jika ada kalimatnya).
export function withEnding(scenes, spoken = "") {
  return [...scenes, endingScene(2.5, spoken)];
}

// Jika suara sudah ada, bobot tiap adegan mengikuti jumlah kata narasinya (bukan angka detik),
// supaya adegan yang narasinya panjang mendapat waktu lebih lama dan tetap sejalan dengan suara.
export function buildTimeline(scenes, voiceSec = 0, tail = 0.6, { ending = true, cuts = null, wt = null } = {}) {
  const list = ending ? [...scenes, endingScene()] : scenes;
  if (voiceSec > 0 && cuts && cuts.length === scenes.length) {
    // Titik mulai dari analisis suara: tiap adegan mulai saat kalimatnya mulai diucapkan.
    const n = scenes.length;
    const end = voiceSec + tail;
    const dur = scenes.map((_, i) => Math.max(0.3, (i + 1 < n ? cuts[i + 1] : end) - cuts[i]));
    let t = 0;
    const out = scenes.map((s, i) => {
      const row = { ...s, start: t, end: t + dur[i], dur: dur[i], wt: wt ? wt[i] : undefined };
      t += dur[i];
      return row;
    });
    if (ending) {
      const e = endingScene();
      out.push({ ...e, start: t, end: t + e.seconds, dur: e.seconds });
      t += e.seconds;
    }
    return { scenes: out, duration: t };
  }
  scenes = list;
  const base = scenes.map((s) => {
    const words = wordCount(s.narration || "");
    if (voiceSec > 0 && words > 0) return Math.max(0.5, words / WPS);
    return Math.max(0.5, Number(s.seconds) || 3);
  });
  const sum = base.reduce((a, b) => a + b, 0) || 1;
  const target = voiceSec > 0 ? voiceSec + tail : sum;
  const k = target / sum;
  let t = 0;
  const out = scenes.map((s, i) => {
    const d = base[i] * k;
    const row = { ...s, start: t, end: t + d, dur: d };
    t += d;
    return row;
  });
  return { scenes: out, duration: t };
}

// Pecah teks caption menjadi potongan pendek (maks. ~5 kata, memilih batas di tanda baca bila ada).
export function captionChunks(text, highlight = [], maxWords = 5) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const hl = new Set(highlight.flatMap((h) => String(h).split(/\s+/)).map(norm).filter(Boolean));
  const chunks = [];
  let cur = [];
  const flush = () => {
    if (cur.length) chunks.push(cur);
    cur = [];
  };
  for (const w of words) {
    cur.push(w);
    const endsPhrase = /[,.:;!?…]$/.test(w);
    if (cur.length >= maxWords || (endsPhrase && cur.length >= 3)) flush();
  }
  flush();
  // Hindari potongan terakhir yang hanya 1 kata.
  if (chunks.length > 1 && chunks[chunks.length - 1].length === 1) chunks[chunks.length - 2].push(...chunks.pop());
  return chunks.map((c) => ({ text: c.join(" "), words: c.map((w) => ({ w, hl: hl.has(norm(w)) })) }));
}

// Waktu tiap kata dalam satu adegan (detik lokal). Dipakai untuk caption kata per kata.
// Kalau ada waktu dari suara dan jumlahnya cocok, pakai itu. Kalau tidak, bagi sebanding dengan panjang kata.
export function wordSchedule(sc) {
  const words = String(sc.caption || sc.narration || "").split(/\s+/).filter(Boolean);
  const n = words.length;
  if (!n) return [];
  const dur = Math.max(0.3, Number(sc.dur) || 0.3);
  const wt = sc.wt && sc.wt.length && sc.start !== undefined ? sc.wt : null;
  const times = [];
  if (wt) {
    for (let k = 0; k < n; k++) {
      const j = Math.min(wt.length - 1, Math.round((k * wt.length) / n));
      times.push(clamp(wt[j] - sc.start, 0, dur));
    }
  } else {
    const total = words.reduce((s, w) => s + w.length + 1, 0) || 1;
    let t = 0;
    for (const w of words) {
      times.push(t);
      t += ((w.length + 1) / total) * dur;
    }
  }
  return words.map((w, k) => ({ w, start: times[k], end: k + 1 < n ? times[k + 1] : dur }));
}

// Waktu tiap potongan dalam satu adegan, sebanding dengan jumlah huruf. Mengembalikan [{start,end,...chunk}] (detik lokal).
export function chunkTimes(scene, dur) {
  const text = scene.caption || scene.narration;
  const chunks = captionChunks(text, scene.highlight || []);
  if (scene.wt && scene.wt.length && scene.start !== undefined) {
    // Waktu dari suara: tiap potongan mulai saat kata pertamanya mulai diucapkan.
    const capWords = chunks.reduce((a, c) => a + c.words.length, 0) || 1;
    const starts = [];
    let wi = 0;
    for (const c of chunks) {
      const j = Math.min(scene.wt.length - 1, Math.round((wi * scene.wt.length) / capWords));
      starts.push(Math.min(dur, Math.max(0, scene.wt[j] - scene.start)));
      wi += c.words.length;
    }
    return chunks.map((c, i) => {
      const st = starts[i];
      const en = i + 1 < chunks.length ? Math.max(st + 0.2, starts[i + 1]) : dur;
      return { ...c, start: st, end: en };
    });
  }
  const total = chunks.reduce((a, c) => a + c.text.length + 4, 0) || 1;
  let t = 0;
  return chunks.map((c) => {
    const d = ((c.text.length + 4) / total) * dur;
    const row = { ...c, start: t, end: t + d };
    t += d;
    return row;
  });
}

export function sceneAt(timeline, t) {
  const sc = timeline.scenes;
  for (let i = 0; i < sc.length; i++) if (t < sc[i].end) return i;
  return sc.length - 1;
}

// ---------------------------------------------------------------------------
// Subtitle untuk disalin atau diunduh (format SRT, dan teks biasa per adegan)
// ---------------------------------------------------------------------------
const srtTime = (sec) => {
  const ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`;
};

// tl = hasil buildTimeline(). Mengembalikan teks SRT lengkap.
export function buildSrt(tl) {
  let i = 0;
  const out = [];
  for (const sc of tl.scenes) {
    for (const c of chunkTimes(sc, sc.dur)) {
      i += 1;
      out.push(`${i}\n${srtTime(sc.start + c.start)} --> ${srtTime(sc.start + c.end)}\n${c.text}\n`);
    }
  }
  return out.join("\n");
}

// SRT kata per kata: satu cue untuk tiap kata, mengikuti jadwal yang sama dengan caption kata.
export function buildSrtWords(tl) {
  let i = 0;
  const out = [];
  for (const sc of tl.scenes) {
    for (const w of wordSchedule(sc)) {
      i += 1;
      const a = sc.start + w.start;
      const b = Math.max(a + 0.05, sc.start + w.end);
      out.push(`${i}\n${srtTime(a)} --> ${srtTime(b)}\n${w.w}\n`);
    }
  }
  return out.join("\n");
}

// Teks biasa per adegan, untuk ditempel di tempat lain.
export function buildPlainSubtitle(scenes) {
  return scenes.map((s) => (s.caption || s.narration)).join("\n");
}

// ---------------------------------------------------------------------------
// Sinkron suara dengan adegan: deteksi bagian yang ada suaranya dari sinyal audio,
// lalu tentukan titik mulai tiap adegan berdasarkan porsi kata dan jeda terdekat.
// ---------------------------------------------------------------------------
// samples: kanal mono Float32Array. Mengembalikan { flags: Uint8Array (1 = ada suara), frameMs }.
export function speechFlags(samples, sr, frameMs = 20) {
  const n = Math.max(1, Math.floor((sr * frameMs) / 1000));
  const frames = Math.floor(samples.length / n);
  const rms = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const off = f * n;
    for (let i = 0; i < n; i++) sum += samples[off + i] * samples[off + i];
    rms[f] = Math.sqrt(sum / n);
  }
  const sorted = Float32Array.from(rms).sort();
  const p95 = sorted[Math.floor(sorted.length * 0.95)] || 0;
  const thr = Math.max(0.002, p95 * 0.15);
  const flags = new Uint8Array(frames);
  for (let f = 0; f < frames; f++) flags[f] = rms[f] > thr ? 1 : 0;
  // Tutup celah sangat pendek (di dalam satu kata) agar tidak dianggap jeda.
  let run = 0;
  for (let f = 0; f <= frames; f++) {
    if (f < frames && !flags[f]) { run++; continue; }
    if (run > 0 && run <= 3 && f - run - 1 >= 0 && flags[f - run - 1] && f < frames) for (let k = f - run; k < f; k++) flags[k] = 1;
    run = 0;
  }
  return { flags, frameMs };
}

// Cari frame sunyi terdekat dari f (maks. radius frame).
function snapToSilence(flags, f, radius) {
  if (f <= 0 || f >= flags.length) return Math.min(Math.max(f, 0), flags.length);
  for (let d = 0; d <= radius; d++) {
    for (const g of [f - d, f + d]) if (g > 0 && g < flags.length && !flags[g]) return g;
  }
  return f;
}

// Titik mulai (detik) tiap adegan. narrations: teks narasi tiap adegan (urutan sama dengan adegan).
// Mengembalikan null jika tidak ada suara atau tidak ada kata, sehingga pemanggil memakai durasi biasa.
export function sceneCuts(an, narrations, snapSec = 0.6) {
  if (!an || !an.flags?.length || !narrations?.length) return null;
  const words = narrations.map(wordCount);
  const total = words.reduce((a, b) => a + b, 0);
  const speech = [];
  for (let f = 0; f < an.flags.length; f++) if (an.flags[f]) speech.push(f);
  const S = speech.length;
  if (!S || !total) return null;
  const fm = an.frameMs / 1000;
  const radius = Math.round(snapSec / fm);
  const cuts = [0];
  let acc = 0;
  for (let i = 0; i < narrations.length - 1; i++) {
    acc += words[i];
    const k = Math.round((acc / total) * S);
    const raw = k <= 0 ? 0 : speech[Math.min(S - 1, k - 1)] + 1;
    const f = snapToSilence(an.flags, raw, radius);
    cuts.push(Math.max(cuts[cuts.length - 1], f * fm));
  }
  return cuts;
}

// Waktu tiap kata (detik) dari sinyal suara: kata ke-k mendapat frame bicara ke-(k*S/N).
// Jeda diabaikan, jadi kata mengikuti ritme bicara yang sebenarnya, bukan jumlah huruf.
export function wordTimes(an, narrations) {
  if (!an || !an.flags?.length || !narrations?.length) return null;
  const words = narrations.map(wordCount);
  const N = words.reduce((a, b) => a + b, 0);
  const speech = [];
  for (let f = 0; f < an.flags.length; f++) if (an.flags[f]) speech.push(f);
  const S = speech.length;
  if (!S || !N) return null;
  const fm = an.frameMs / 1000;
  const wt = [];
  let k = 0;
  for (const cnt of words) {
    const arr = [];
    for (let w = 0; w < cnt; w++, k++) arr.push(speech[Math.min(S - 1, Math.floor((k * S) / N))] * fm);
    wt.push(arr);
  }
  return wt;
}

// Gabungan: titik potong adegan dan waktu kata. Dipakai timeline, subtitel, dan ekspor.
// Membagi daftar waktu kata (satu angka per kata, berurutan) menurut jumlah kata tiap adegan.
// Mengembalikan null kalau jumlahnya tidak cocok, ada adegan kosong, atau urutannya tidak naik.
export function splitWordTimes(flat, narrations) {
  if (!Array.isArray(flat) || !Array.isArray(narrations) || !narrations.length) return null;
  const counts = narrations.map(wordCount);
  const total = counts.reduce((a, b) => a + b, 0);
  if (flat.length !== total || counts.some((c) => c === 0)) return null;
  let prev = -Infinity;
  for (const t of flat) {
    if (!Number.isFinite(t) || t < prev - 1e-6) return null;
    prev = t;
  }
  const out = [];
  let k = 0;
  for (const c of counts) {
    out.push(flat.slice(k, k + c));
    k += c;
  }
  return out;
}

// Waktu adegan dan kata. Kalau ada waktu kata dari AI yang valid, itu dipakai; kalau tidak, pakai analisis sinyal suara.
export function timingFor(an, narrations, aiWords = null, snapSec = 0.6) {
  const ai = splitWordTimes(aiWords, narrations);
  if (ai) {
    const cuts = ai.map((w) => Math.max(0, w[0] - 0.15));
    cuts[0] = 0;
    return { cuts, wt: ai };
  }
  return sceneTiming(an, narrations, snapSec);
}

export function sceneTiming(an, narrations, snapSec = 0.6) {
  const cuts = sceneCuts(an, narrations, snapSec);
  if (!cuts) return null;
  return { cuts, wt: wordTimes(an, narrations) };
}
