// Lapisan data. Aplikasi hanya bicara dengan objek "store" di bawah ini, jadi
// UI tidak peduli datanya di browser (mode demo) atau di Supabase.

import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import { blankItem, newChecklist, todayStr, addDays, uid, normalize } from "./model.js";

// Versi dipatok supaya hasil build tidak berubah sendiri.
const SUPABASE_CDN = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";
const BUCKET = "konten-aset";
const FIELDS = ["id", "title", "idea", "script", "caption", "platform", "status", "publish_date", "link", "tags", "checklist", "files", "pipeline"];

export const isConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

export async function openStore() {
  return isConfigured ? supabaseStore() : demoStore();
}

// Hanya kirim kolom yang memang ada di tabel.
function pick(obj) {
  const out = {};
  for (const k of FIELDS) if (k in obj) out[k] = obj[k];
  if ("publish_date" in out) out.publish_date = out.publish_date || null;
  return out;
}

// ---------------------------------------------------------------------------
// Mode demo: localStorage, tanpa login, tanpa upload file
// ---------------------------------------------------------------------------
function demoStore() {
  const KEY = "studio-konten:demo:v1";
  let rows;
  try {
    const raw = localStorage.getItem(KEY);
    rows = raw ? JSON.parse(raw) : null;
  } catch {
    rows = null;
  }
  if (!Array.isArray(rows)) rows = seed();
  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(rows));
    } catch {
      /* penyimpanan penuh atau diblokir: data tetap ada selama tab terbuka */
    }
  };
  save();

  return {
    mode: "demo",
    canUpload: false,
    async getUser() {
      return { id: "demo", email: "" };
    },
    onAuth() {},
    async accessToken() {
      return null;
    },
    async list() {
      return rows.map((r) => normalize(r));
    },
    async create(item) {
      const row = blankItem({ ...pick(item), id: item.id || uid() });
      rows.push(row);
      save();
      return normalize(row);
    },
    async update(id, patch) {
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) throw new Error("Konten tidak ditemukan.");
      rows[i] = { ...rows[i], ...pick(patch), updated_at: new Date().toISOString() };
      save();
      return normalize(rows[i]);
    },
    async remove(item) {
      rows = rows.filter((r) => r.id !== item.id);
      save();
    },
  };
}

function seed() {
  const t = todayStr();
  const mk = (over) => blankItem(over);
  const ago = (n) => new Date(Date.now() - n * 3600e3).toISOString();
  return [
    mk({
      title: "5 warung makan enak di bawah 20 ribu",
      idea: "Keliling kampus, pilih lima warung, bandingkan porsi dan rasa. Hook: 'Uang 20 ribu masih cukup?'",
      platform: "tiktok",
      status: "ide",
      tags: ["kuliner", "anak kos"],
      created_at: ago(2),
    }),
    mk({
      title: "Cerita awal mulai bikin konten",
      idea: "Video pembuka channel. Ceritakan kegagalan pertama dan alasan tetap lanjut.",
      platform: "youtube",
      status: "ide",
      created_at: ago(30),
    }),
    mk({
      title: "Review kamera HP 2 jutaan, layak beli?",
      idea: "Tes foto siang dan malam, video 4K, baterai. Bandingkan dengan dua HP lain di harga yang sama.",
      script: "Hook (0-10 dtk): 'Kamera HP 2 jutaan ini bikin saya ragu mau pakai kamera beneran.'\nIsi: tes siang, tes malam, tes video.\nPenutup: siapa yang cocok beli.",
      platform: "youtube",
      status: "naskah",
      publish_date: addDays(t, 6),
      tags: ["review", "gadget"],
      checklist: newChecklist(2),
      created_at: ago(60),
    }),
    mk({
      title: "Vlog sehari jadi barista",
      idea: "Ikut shift pagi di kedai kopi teman. Rekam dari buka toko sampai tutup.",
      platform: "youtube",
      status: "syuting",
      publish_date: addDays(t, 9),
      tags: ["vlog"],
      checklist: newChecklist(3),
      created_at: ago(90),
    }),
    mk({
      title: "Tutorial edit video dari HP untuk pemula",
      idea: "Tiga trik: potong dengan ritme, teks otomatis, musik yang tidak menutupi suara.",
      caption: "Edit video pakai HP doang bisa serapi ini. Simpan dulu, praktik nanti!\n#tutorial #editvideo #pemula",
      platform: "instagram",
      status: "editing",
      publish_date: addDays(t, 3),
      tags: ["tutorial"],
      checklist: newChecklist(4),
      created_at: ago(120),
    }),
    mk({
      title: "Coba jajanan viral minggu ini",
      idea: "Beli lima jajanan yang lagi ramai di FYP, kasih nilai jujur.",
      caption: "Viral belum tentu enak. Ini nilai jujur saya.\n#jajananviral #kuliner",
      platform: "tiktok",
      status: "siap",
      publish_date: addDays(t, 1),
      tags: ["kuliner"],
      checklist: newChecklist(7),
      created_at: ago(150),
    }),
    mk({
      title: "7 tips hemat untuk anak kos",
      idea: "Carousel: masak sendiri, patungan langganan, catat pengeluaran.",
      platform: "instagram",
      status: "terupload",
      publish_date: addDays(t, -3),
      tags: ["tips", "anak kos"],
      checklist: newChecklist(8),
      created_at: ago(240),
    }),
  ];
}

// ---------------------------------------------------------------------------
// Supabase: login email + kata sandi, tabel "contents", bucket "konten-aset"
// ---------------------------------------------------------------------------
async function supabaseStore() {
  const { createClient } = await import(SUPABASE_CDN);
  const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  const currentUser = async () => (await sb.auth.getSession()).data.session?.user ?? null;
  const check = ({ data, error }) => {
    if (error) throw error;
    return data;
  };

  return {
    mode: "supabase",
    canUpload: true,

    getUser: currentUser,
    onAuth(cb) {
      // Jangan panggil Supabase langsung di dalam callback ini (bisa menggantung),
      // makanya ditunda dengan setTimeout.
      sb.auth.onAuthStateChange((_event, session) => setTimeout(() => cb(session?.user ?? null), 0));
    },
    async signIn(email, password) {
      check(await sb.auth.signInWithPassword({ email, password }));
    },
    async signUp(email, password) {
      const data = check(await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin } }));
      return { needsConfirm: !data.session };
    },
    async signOut() {
      await sb.auth.signOut();
    },

    async list() {
      const rows = check(await sb.from("contents").select("*").order("created_at", { ascending: false }));
      return rows.map(normalize);
    },
    async create(item) {
      return normalize(check(await sb.from("contents").insert(pick(item)).select().single()));
    },
    async update(id, patch) {
      return normalize(check(await sb.from("contents").update(pick(patch)).eq("id", id).select().single()));
    },
    async remove(item) {
      const paths = (item.files || []).map((f) => f.path);
      if (paths.length) await sb.storage.from(BUCKET).remove(paths);
      check(await sb.from("contents").delete().eq("id", item.id).select());
    },

    async accessToken() {
      return (await sb.auth.getSession()).data.session?.access_token ?? null;
    },

    // ---- Antrean render (dikerjakan worker/render.mjs) ----
    async createRenderJob(contentId, spec) {
      return check(await sb.from("render_jobs").insert({ content_id: contentId, spec }).select().single());
    },
    async latestRenderJob(contentId) {
      const rows = check(await sb.from("render_jobs").select("id,status,output_path,error,created_at").eq("content_id", contentId).order("created_at", { ascending: false }).limit(1));
      return rows[0] || null;
    },
    async signedUrl(path) {
      return check(await sb.storage.from(BUCKET).createSignedUrl(path, 3600)).signedUrl;
    },

    async uploadFile(item, file) {
      const user = await currentUser();
      if (!user) throw new Error("Sesi berakhir. Masuk lagi.");
      const safe = file.name.normalize("NFKD").replace(/[^\w.\-]+/g, "_").slice(-120);
      const path = `${user.id}/${item.id}/${Date.now()}-${safe}`;
      const { error } = await sb.storage.from(BUCKET).upload(path, file, { contentType: file.type || undefined, upsert: false });
      if (error) throw error;
      return { name: file.name, path, size: file.size, type: file.type || "" };
    },
    async fileUrl(meta) {
      return check(await sb.storage.from(BUCKET).createSignedUrl(meta.path, 3600)).signedUrl;
    },
    async removeFile(meta) {
      const { error } = await sb.storage.from(BUCKET).remove([meta.path]);
      if (error) throw error;
    },
  };
}
