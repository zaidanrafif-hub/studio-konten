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
    async signIn() { throw new Error("Masuk butuh akun Supabase. Mode demo tidak memakai akun."); },
    async signUp() { throw new Error("Daftar butuh akun Supabase. Mode demo tidak memakai akun."); },
    async signOut() {},
    async requestReset() { throw new Error("Lupa kata sandi butuh akun Supabase."); },
    async updatePassword() { throw new Error("Ganti kata sandi butuh akun Supabase."); },
    async updateUsername() { throw new Error("Ganti username butuh akun Supabase."); },
    async accessToken() {
      return null;
    },
    async list() {
      return rows.filter((r) => !r.deleted_at).map((r) => normalize(r));
    },
    async listTrash() {
      return rows.filter((r) => r.deleted_at).sort((a, b) => (b.deleted_at > a.deleted_at ? 1 : -1)).map((r) => normalize(r));
    },
    async softRemove(id) {
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) throw new Error("Konten tidak ditemukan.");
      rows[i] = { ...rows[i], deleted_at: new Date().toISOString() };
      save();
    },
    async restore(id) {
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) throw new Error("Konten tidak ditemukan.");
      rows[i] = { ...rows[i], deleted_at: null };
      save();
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

    // ---- Publishing Center (simulasi di browser; tidak ada posting sungguhan) ----
    async listAccounts() {
      return pub.load().accounts.map((a) => ({ ...a }));
    },
    async connectMockAccount(platform) {
      const d = pub.load();
      let a = d.accounts.find((x) => x.platform === platform && x.is_mock);
      if (!a) {
        a = { id: uid(), platform, is_mock: true, display_name: "Akun contoh " + platform, username: "contoh_" + platform, avatar_url: "", scopes: ["mock"], connected_at: new Date().toISOString() };
        d.accounts.push(a);
      }
      Object.assign(a, { status: "connected", capabilities: MOCK_CAPS[platform] || {}, token_expires_at: new Date(Date.now() + 60 * 864e5).toISOString(), reconnect_by: null });
      pub.save();
      return { ...a };
    },
    async disconnectAccount(id) {
      const d = pub.load();
      for (const j of d.jobs) if (j.account_id === id && ["draft", "scheduled"].includes(j.status)) Object.assign(j, { status: "cancelled", last_error: "Akun diputuskan.", last_error_code: "ACCOUNT" });
      d.accounts = d.accounts.filter((a) => a.id !== id);
      pub.save();
    },
    async listJobs(contentId) {
      pub.tick(rows);
      save();
      return pub.load().jobs.filter((j) => j.content_id === contentId).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((j) => structuredClone(j));
    },
    async saveJob({ contentId, accountId, payload, mode, scheduledAt }) {
      return structuredClone(pub.saveJob(rows, { contentId, accountId, payload, mode, scheduledAt }));
    },
    async cancelJob(id) {
      const j = pub.job(id);
      if (j.status === "processing") throw new Error("Job sedang diproses dan tidak bisa dibatalkan.");
      if (["published", "cancelled"].includes(j.status)) throw new Error(`Job sudah ${j.status}.`);
      j.status = "cancelled";
      pub.log(j, "Job dibatalkan pengguna.");
      pub.save();
      return structuredClone(j);
    },
    async retryJob(id) {
      const j = pub.job(id);
      if (j.status !== "failed") throw new Error("Hanya job yang gagal yang bisa dicoba lagi.");
      Object.assign(j, { status: "scheduled", attempts: 0, scheduled_at: new Date().toISOString(), last_error: null, last_error_code: null, sim_at: null });
      pub.log(j, "Pengguna meminta coba lagi.");
      pub.save();
      return structuredClone(j);
    },
    async listPosts(contentId) {
      return pub.load().posts.filter((p) => p.content_id === contentId).map((p) => ({ ...p }));
    },
    async listLogs(jobId) {
      return pub.load().logs.filter((l) => l.job_id === jobId).map((l) => ({ ...l }));
    },
    async listAttempts(jobId) {
      return pub.load().attempts.filter((a) => a.job_id === jobId).map((a) => ({ ...a }));
    },
  };
}

// Kemampuan akun contoh (sama dengan fungsi SQL social_connect_mock).
const MOCK_CAPS = {
  instagram: { can_publish_public: true },
  tiktok: { privacy_options: ["SELF_ONLY"], can_publish_public: false, max_video_post_duration_sec: 300 },
  youtube: { privacy_options: ["private", "unlisted", "public"], can_publish_public: true },
};

// Simulasi Publishing Center untuk mode demo. Meniru aturan fungsi SQL (kepemilikan, jadwal masa depan,
// satu job aktif per konten+akun) lalu menjalankan job bertahap di browser. TIDAK memposting ke platform mana pun.
const pub = {
  KEY: "studio-konten:demo:publishing:v1",
  data: null,
  load() {
    if (this.data) return this.data;
    try {
      this.data = JSON.parse(localStorage.getItem(this.KEY));
    } catch {
      this.data = null;
    }
    if (!this.data || !Array.isArray(this.data.jobs)) this.data = { accounts: [], jobs: [], posts: [], logs: [], attempts: [] };
    return this.data;
  },
  save() {
    try {
      localStorage.setItem(this.KEY, JSON.stringify(this.data));
    } catch {
      /* penyimpanan penuh atau diblokir */
    }
  },
  job(id) {
    const j = this.load().jobs.find((x) => x.id === id);
    if (!j) throw new Error("Job tidak ditemukan.");
    return j;
  },
  log(job, message, level = "info") {
    this.load().logs.push({ id: uid(), job_id: job.id, level, message, data: {}, created_at: new Date().toISOString() });
  },
  saveJob(rows, { contentId, accountId, payload, mode, scheduledAt }) {
    const d = this.load();
    if (!["draft", "schedule", "now"].includes(mode)) throw new Error("Mode tidak valid.");
    if (!rows.some((r) => r.id === contentId)) throw new Error("Konten tidak ditemukan.");
    const acc = d.accounts.find((a) => a.id === accountId);
    if (!acc) throw new Error("Akun tidak ditemukan.");
    if (mode !== "draft") {
      if (acc.status !== "connected") throw new Error(`Akun ${acc.platform} belum terhubung (status: ${acc.status}). Hubungkan ulang.`);
      if (!payload.video_path) throw new Error("Video belum tersedia atau bukan milik konten ini. Render video dulu.");
    }
    if (mode === "schedule" && (!scheduledAt || new Date(scheduledAt) < new Date(Date.now() - 60000))) throw new Error("Pilih tanggal dan jam di masa depan.");
    const when = mode === "now" ? new Date().toISOString() : scheduledAt || null;
    const status = mode === "draft" ? "draft" : "scheduled";
    let j = d.jobs.find((x) => x.content_id === contentId && x.account_id === accountId && ["draft", "scheduled", "processing"].includes(x.status));
    if (j) {
      if (j.status === "processing") throw new Error("Job sedang diproses. Tunggu sampai selesai.");
      Object.assign(j, { payload, status, scheduled_at: when, attempts: 0, last_error: null, last_error_code: null, sim_at: null });
      this.log(j, `Job diperbarui (${mode}).`);
    } else {
      j = { id: uid(), content_id: contentId, account_id: accountId, platform: acc.platform, status, step: "queued", payload, scheduled_at: when, attempts: 0, max_attempts: 5, last_error: null, last_error_code: null, published_at: null, created_at: new Date().toISOString(), sim_at: null };
      d.jobs.push(j);
      this.log(j, `Job dibuat (${mode}).`);
    }
    this.save();
    return j;
  },
  // Majukan job sesuai waktu: dijadwalkan -> mengunggah -> platform memproses -> terbit.
  tick(rows) {
    const d = this.load();
    const now = Date.now();
    let changed = false;
    for (const j of d.jobs) {
      if (j.status === "scheduled" && j.scheduled_at && new Date(j.scheduled_at).getTime() <= now) {
        Object.assign(j, { status: "processing", step: "uploading", sim_at: now });
        this.log(j, "Simulasi: mulai mengunggah.");
        changed = true;
      } else if (j.status === "processing" && j.sim_at) {
        const t = now - j.sim_at;
        if (j.step === "uploading" && t >= 2000) {
          Object.assign(j, { step: "processing_platform" });
          this.log(j, "Simulasi: platform memproses video.");
          changed = true;
        } else if (j.step === "processing_platform" && t >= 4000) {
          const acc = d.accounts.find((a) => a.id === j.account_id);
          const priv = acc?.capabilities?.can_publish_public === false;
          const at = new Date().toISOString();
          const ext = `sim_${j.platform}_${j.id.slice(0, 6)}`;
          // Satu job = paling banyak satu postingan (sama seperti mesin asli).
          if (!d.posts.some((x) => x.job_id === j.id)) d.posts.push({ id: uid(), job_id: j.id, content_id: j.content_id, account_id: j.account_id, platform: j.platform, external_id: ext, permalink: null, visibility: priv ? "private" : "public", published_at: at, metadata: { simulated: true } });
          Object.assign(j, { status: "published", step: "done", published_at: at, sim_at: null });
          d.attempts.push({ id: uid(), job_id: j.id, attempt_no: 1, ok: true, outcome: "published", started_at: at, finished_at: at });
          this.log(j, "Simulasi: terbit. Tidak ada postingan sungguhan yang dibuat.");
          if (priv) this.log(j, "Simulasi: akun ini hanya bisa memposting PRIVAT sampai aplikasi lolos audit platform.", "warn");
          const row = rows.find((r) => r.id === j.content_id);
          if (row && row.status !== "terupload") {
            row.status = "terupload";
            row.publish_date = row.publish_date || at.slice(0, 10);
          }
          changed = true;
        }
      }
    }
    if (changed) {
      this.save();
    }
  },
};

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
    async signUp(email, password, username = "") {
      const data = check(await sb.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: location.origin, data: username ? { username } : {} },
      }));
      return { needsConfirm: !data.session };
    },
    // Kirim tautan reset ke email. Tautan kembali ke aplikasi ini.
    async requestReset(email) {
      check(await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin }));
    },
    // Ganti kata sandi untuk akun yang sedang masuk.
    async updatePassword(password) {
      check(await sb.auth.updateUser({ password }));
    },
    // Username disimpan di metadata akun (tanpa tabel baru).
    async updateUsername(username) {
      const data = check(await sb.auth.updateUser({ data: { username } }));
      return data.user;
    },
    async signOut() {
      await sb.auth.signOut();
    },

    async listTrash() {
      const rows = check(await sb.from("contents").select("*").not("deleted_at", "is", null).order("deleted_at", { ascending: false }));
      return rows.map(normalize);
    },
    async softRemove(id) {
      check(await sb.from("contents").update({ deleted_at: new Date().toISOString() }).eq("id", id).select());
    },
    async restore(id) {
      check(await sb.from("contents").update({ deleted_at: null }).eq("id", id).select());
    },
    async list() {
      const rows = check(await sb.from("contents").select("*").is("deleted_at", null).order("created_at", { ascending: false }));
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

    // ---- Publishing Center ----
    // Pengguna hanya MEMBACA tabel publikasi; semua perubahan lewat fungsi database yang memeriksa kepemilikan.
    // Token akun tidak pernah ada di sini: tabelnya tertutup untuk browser (lihat 002_publishing.sql).
    async listAccounts() {
      return check(await sb.from("social_accounts").select("id,platform,is_mock,display_name,username,avatar_url,status,scopes,capabilities,token_expires_at,reconnect_by,connected_at").order("created_at"));
    },
    async connectMockAccount(platform) {
      return check(await sb.rpc("social_connect_mock", { p_platform: platform }));
    },
    async disconnectAccount(id) {
      check(await sb.rpc("social_disconnect", { p_account_id: id }));
    },
    async listJobs(contentId) {
      return check(await sb.from("publishing_jobs").select("*").eq("content_id", contentId).order("created_at", { ascending: false }));
    },
    async saveJob({ contentId, accountId, payload, mode, scheduledAt }) {
      return check(await sb.rpc("publishing_save_job", { p_content_id: contentId, p_account_id: accountId, p_payload: payload, p_mode: mode, p_scheduled_at: scheduledAt || null }));
    },
    async cancelJob(id) {
      return check(await sb.rpc("publishing_cancel_job", { p_job_id: id }));
    },
    async retryJob(id) {
      return check(await sb.rpc("publishing_retry_job", { p_job_id: id }));
    },
    async listPosts(contentId) {
      return check(await sb.from("published_posts").select("*").eq("content_id", contentId).order("published_at", { ascending: false }));
    },
    async listLogs(jobId) {
      return check(await sb.from("publication_logs").select("*").eq("job_id", jobId).order("id", { ascending: true }).limit(100));
    },
    async listAttempts(jobId) {
      return check(await sb.from("publishing_attempts").select("*").eq("job_id", jobId).order("id", { ascending: true }).limit(100));
    },
  };
}
