// Konstanta dan fungsi kecil yang dipakai di banyak tempat.

export const STAGES = [
  { id: "ide", label: "Ide", hint: "Belum ada ide. Tulis ide barumu di kolom kuning di atas." },
  { id: "naskah", label: "Naskah", hint: "Geser ide ke sini saat mulai menulis naskah." },
  { id: "syuting", label: "Syuting", hint: "Naskah yang siap direkam ada di sini." },
  { id: "editing", label: "Editing", hint: "Hasil rekaman yang sedang disunting." },
  { id: "siap", label: "Siap upload", hint: "Sudah jadi, tinggal diunggah." },
  { id: "terupload", label: "Terupload", hint: "Konten yang sudah tayang." },
];

export const PLATFORMS = [
  { id: "youtube", label: "YouTube", color: "#E0372D" },
  { id: "tiktok", label: "TikTok", color: "#00A6A6" },
  { id: "instagram", label: "Instagram", color: "#C13584" },
  { id: "facebook", label: "Facebook", color: "#1877F2" },
  { id: "lainnya", label: "Lainnya", color: "#7C8199" },
];

export const DEFAULT_STEPS = [
  "Riset dan referensi",
  "Tulis naskah",
  "Siapkan alat dan lokasi",
  "Syuting",
  "Edit video",
  "Buat thumbnail dan judul",
  "Tulis caption dan hashtag",
  "Upload",
];

export const MAX_FILE_MB = 50;

export const stageIndex = (id) => Math.max(0, STAGES.findIndex((s) => s.id === id));
export const platformOf = (id) => PLATFORMS.find((p) => p.id === id) || PLATFORMS[PLATFORMS.length - 1];

export function newChecklist(done = 0) {
  return DEFAULT_STEPS.map((t, i) => ({ t, done: i < done }));
}

// ---- Tanggal (selalu waktu lokal, format "YYYY-MM-DD") ----------------------
const pad = (n) => String(n).padStart(2, "0");
export const toStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayStr = () => toStr(new Date());
export const parseDate = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
export const addDays = (s, n) => {
  const d = parseDate(s);
  d.setDate(d.getDate() + n);
  return toStr(d);
};
export const daysFromToday = (s) => Math.round((parseDate(s) - parseDate(todayStr())) / 86400000);

const fShort = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short" });
const fMonth = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" });
const fLong = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
export const fmtShort = (s) => fShort.format(parseDate(s));
export const fmtMonth = (d) => fMonth.format(d);
export const fmtLong = (s) => fLong.format(parseDate(s));

// ---- Lain-lain -------------------------------------------------------------
export function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export function blankItem(over = {}) {
  const now = new Date().toISOString();
  return {
    id: uid(),
    title: "",
    idea: "",
    script: "",
    caption: "",
    platform: "youtube",
    status: "ide",
    publish_date: null,
    link: "",
    tags: [],
    checklist: newChecklist(0),
    files: [],
    pipeline: {},
    created_at: now,
    updated_at: now,
    ...over,
  };
}

// Pastikan bentuk data selalu lengkap, apa pun yang datang dari database.
export function normalize(row) {
  const now = new Date().toISOString();
  return {
    ...row,
    title: row.title ?? "",
    idea: row.idea ?? "",
    script: row.script ?? "",
    caption: row.caption ?? "",
    link: row.link ?? "",
    platform: row.platform || "youtube",
    status: row.status || "ide",
    publish_date: row.publish_date || null,
    tags: Array.isArray(row.tags) ? row.tags : [],
    checklist: Array.isArray(row.checklist) ? row.checklist : [],
    files: Array.isArray(row.files) ? row.files : [],
    pipeline: row.pipeline && typeof row.pipeline === "object" && !Array.isArray(row.pipeline) ? row.pipeline : {},
    created_at: row.created_at || now,
    updated_at: row.updated_at || now,
  };
}
