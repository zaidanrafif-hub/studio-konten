// Publishing Center: akun sosial, penjadwalan, dan riwayat publikasi ke Instagram Reels, TikTok, dan YouTube Shorts.
//
// Aturan keamanan yang dijaga di sini:
//  * Browser TIDAK PERNAH memegang token akun atau rahasia klien. Yang dibaca hanya data tampilan
//    (nama, status, masa berlaku). Semua perubahan lewat fungsi database yang memeriksa kepemilikan.
//  * Posting dilakukan worker (worker/publish.mjs), bukan browser.
//
// Modul ini tidak menyentuh `document`/`window` saat di-import, supaya fungsi murni di bawah bisa diuji di Node.
import { esc, todayStr, addDays, stageIndex, fmtShort } from "./model.js";

export const PLAT = {
  instagram: { label: "Instagram Reels", color: "#C13584" },
  tiktok: { label: "TikTok", color: "#00A6A6" },
  youtube: { label: "YouTube Shorts", color: "#E0372D" },
};
const ORDER = ["instagram", "tiktok", "youtube"];
const STEP_TEXT = {
  queued: "Menunggu worker mengambil job",
  uploading: "Mengunggah video",
  processing_platform: "Platform sedang memproses video",
  publishing: "Menerbitkan",
  done: "Selesai",
};
const PRIVACY_LABEL = {
  PUBLIC_TO_EVERYONE: "Publik",
  MUTUAL_FOLLOW_FRIENDS: "Teman (saling follow)",
  FOLLOWER_OF_CREATOR: "Pengikut",
  SELF_ONLY: "Hanya saya (privat)",
  public: "Publik",
  unlisted: "Tidak publik (unlisted)",
  private: "Privat",
};
const STATUS_ACCOUNT = { connected: "Terhubung", expired: "Kedaluwarsa", revoked: "Dicabut", error: "Bermasalah" };
const WARN_DAYS = 7;

// ---------------------------------------------------------------------------
// Fungsi murni (diuji di tests/publishing-ui.test.mjs; kembarannya di server: publishing/rules.cjs)
// ---------------------------------------------------------------------------
export const tagsOf = (payload) => (Array.isArray(payload.hashtags) ? payload.hashtags : []).map((h) => String(h).replace(/^#/, "")).filter(Boolean);
export const parseTags = (text) => String(text || "").split(/[\s,]+/).map((h) => h.replace(/^#/, "")).filter(Boolean);

export function buildText(payload, platform) {
  const base = platform === "youtube" ? payload.description || "" : payload.caption || "";
  return [base.trim(), tagsOf(payload).map((h) => "#" + h).join(" ")].filter(Boolean).join("\n\n");
}

// Teks siap-salin untuk "Siapkan posting": caption + hashtag, tanpa baris kosong berlebih.
export function prepCopy(pack) {
  if (!pack) return "";
  const cap = String(pack.caption || "").trim();
  const tags = tagsOf(pack).map((h) => "#" + h).join(" ");
  return [cap, tags].filter(Boolean).join("\n\n");
}

// Aturan teks dan privasi. Pesannya sengaja identik dengan publishing/rules.cjs (bagian non-video).
export function validateText(platform, payload = {}, account = {}, limits = null) {
  const L = limits?.[platform];
  if (!L) return [];
  const errs = [];
  const tags = tagsOf(payload);
  if (L.hashtagsMax && tags.length > L.hashtagsMax) errs.push(`Maksimal ${L.hashtagsMax} hashtag untuk ${L.label}.`);
  if (platform === "youtube") {
    const title = String(payload.title || "").trim();
    if (!title) errs.push("Judul wajib diisi untuk YouTube.");
    if (title.length > L.titleMax) errs.push(`Judul maksimal ${L.titleMax} karakter untuk YouTube.`);
    if (buildText(payload, "youtube").length > L.descriptionMax) errs.push(`Deskripsi maksimal ${L.descriptionMax} karakter untuk YouTube.`);
    if (tags.join("").length > L.tagsMaxChars) errs.push(`Total karakter tag maksimal ${L.tagsMaxChars}.`);
  } else if (platform === "tiktok") {
    if (buildText(payload, "tiktok").length > L.titleMax) errs.push(`Judul/caption TikTok maksimal ${L.titleMax} karakter.`);
  } else if (buildText(payload, platform).length > L.captionMax) {
    errs.push(`Caption maksimal ${L.captionMax} karakter untuk ${L.label}.`);
  }
  const options = account?.capabilities?.privacy_options || L.privacyOptions;
  if (platform === "tiktok" && !payload.privacy) errs.push("Pilih privasi TikTok (tidak ada pilihan bawaan).");
  if (payload.privacy && !options.includes(payload.privacy)) errs.push(`Privasi "${payload.privacy}" tidak tersedia untuk akun ini (${options.join(", ")}).`);
  return errs;
}

// Tanggal + jam lokal -> ISO UTC. NaN-safe: mengembalikan null bila tidak valid.
export function localToISO(date, time) {
  const d = new Date(`${date}T${time || "00:00"}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Sisa hari sampai `reconnect_by` (null bila tidak ada). Negatif = sudah lewat.
export function daysLeft(iso, now = Date.now()) {
  if (!iso) return null;
  return Math.ceil((new Date(iso).getTime() - now) / 864e5);
}

export function accountHealth(a, now = Date.now()) {
  if (a.status !== "connected") return { level: "bad", text: `${STATUS_ACCOUNT[a.status] || a.status}. Hubungkan ulang akun ini.` };
  const d = daysLeft(a.reconnect_by, now);
  if (d !== null && d <= 0) return { level: "bad", text: "Masa berlaku akun habis. Hubungkan ulang." };
  if (d !== null && d <= WARN_DAYS) return { level: "warn", text: `Hubungkan ulang dalam ${d} hari agar tidak terputus.` };
  return { level: "ok", text: a.is_mock ? "Akun contoh: tidak ada posting sungguhan." : "Siap dipakai." };
}

// ---------------------------------------------------------------------------
// Keadaan
// ---------------------------------------------------------------------------
let ctx;
let limitsPromise = null;
const P = fresh();

function fresh(contentId = null) {
  return { contentId, loaded: false, loading: false, error: "", accounts: [], jobs: [], posts: [], form: null, busy: false, details: {}, timer: null, videoUrl: null, limits: null };
}
const reset = (id) => {
  clearTimeout(P.timer);
  Object.assign(P, fresh(id));
};

const store = () => ctx.store;
const isDemo = () => store().mode === "demo";
const label = (p) => PLAT[p]?.label || p;
const accOf = (id) => P.accounts.find((a) => a.id === id);
const fmtWhen = (iso) => new Intl.DateTimeFormat("id-ID", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
const tzName = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "waktu lokal";
  } catch {
    return "waktu lokal";
  }
};

function loadLimits() {
  limitsPromise ||= fetch(new URL("../publishing/limits.json", import.meta.url))
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return limitsPromise;
}

export function initPublishing(c) {
  ctx = c;
  const v = ctx.view;
  v.addEventListener("click", onClick);
  v.addEventListener("input", onInput);
  v.addEventListener("change", onChange);
}

// Dipanggil saat pengguna kembali ke langkah Publikasi: segarkan data diam-diam.
export function onPublishOpened(it) {
  if (P.contentId === it.id && P.loaded) load(it, { quiet: true });
}

// ---------------------------------------------------------------------------
// Memuat data
// ---------------------------------------------------------------------------
async function load(it, { quiet = false } = {}) {
  if (!quiet) {
    P.loading = true;
    P.error = "";
  }
  try {
    const [accounts, jobs, posts, limits] = await Promise.all([store().listAccounts(), store().listJobs(it.id), store().listPosts(it.id), loadLimits()]);
    if (P.contentId !== it.id) return;
    P.accounts = accounts;
    P.jobs = jobs;
    P.posts = posts;
    P.limits = limits;
    P.loaded = true;
    if (!P.form) P.form = initialForm(it);
  } catch (err) {
    if (P.contentId === it.id) P.error = ctx.errMsg(err);
  } finally {
    if (P.contentId === it.id) {
      P.loading = false;
      ctx.repaint();
    }
  }
}

function initialForm(it) {
  const pack = it.pipeline?.pack || {};
  const connected = P.accounts.filter((a) => a.status === "connected");
  return {
    accounts: new Set(connected.length === 1 ? [connected[0].id] : []),
    caption: pack.caption || "",
    hashtags: (pack.hashtags || []).map((h) => "#" + String(h).replace(/^#/, "")).join(" "),
    title: (it.title || "").slice(0, 100),
    description: pack.description || "",
    date: it.publish_date && it.publish_date >= todayStr() ? it.publish_date : addDays(todayStr(), 1),
    time: "19:00",
    privacy: {},
    ai: true,
    thumb: "",
  };
}

const videoPath = (it) => (it.pipeline?.render?.status === "done" && it.pipeline.render.path ? it.pipeline.render.path : isDemo() ? "demo/video-contoh.mp4" : null);

function payloadFor(it, account) {
  const f = P.form;
  const out = { video_path: videoPath(it), caption: f.caption.trim(), hashtags: parseTags(f.hashtags), ai_disclosure: f.ai };
  if (account.platform === "youtube") {
    out.title = f.title.trim();
    out.description = f.description.trim();
  }
  const priv = privacyFor(account);
  if (priv) out.privacy = priv;
  if (f.thumb) out.thumbnail_path = f.thumb;
  return out;
}

const privacyOptions = (a) => a.capabilities?.privacy_options || P.limits?.[a.platform]?.privacyOptions || [];
// Instagram: hanya publik. YouTube: bawaan privat (aman). TikTok: tanpa bawaan, pengguna wajib memilih.
function privacyFor(a) {
  if (a.platform === "instagram") return undefined;
  const chosen = P.form.privacy[a.id];
  if (chosen) return chosen;
  return a.platform === "youtube" ? "private" : "";
}

function problems(it, mode) {
  const f = P.form;
  const list = [];
  const sel = P.accounts.filter((a) => f.accounts.has(a.id));
  if (!sel.length) list.push("Pilih minimal satu akun.");
  if (mode !== "draft") {
    if (!videoPath(it)) list.push("Video belum tersedia. Ekspor video dulu di langkah Animasi dan unduh.");
    if (mode === "schedule") {
      const iso = localToISO(f.date, f.time);
      if (!iso) list.push("Isi tanggal dan jam tayang.");
      else if (new Date(iso).getTime() < Date.now() - 60000) list.push("Pilih tanggal dan jam di masa depan.");
    }
    for (const a of sel) {
      if (a.status !== "connected") list.push(`${label(a.platform)} @${a.username}: akun belum terhubung. Hubungkan ulang.`);
      for (const e of validateText(a.platform, payloadFor(it, a), a, P.limits)) list.push(`${label(a.platform)}: ${e}`);
    }
  }
  return list;
}

// ---------------------------------------------------------------------------
// Tampilan
// ---------------------------------------------------------------------------
export function publishingHTML(it) {
  if (P.contentId !== it.id) {
    reset(it.id);
    load(it);
  }
  if (!P.loaded) {
    return `<h2>Publikasi</h2>${P.error ? `<p class="st-error" role="alert">${esc(P.error)}</p><button type="button" class="btn" data-pub="refresh">Coba muat lagi</button>` : `<p class="st-note">Memuat akun dan riwayat publikasi…</p>`}`;
  }
  schedulePoll();
  const connected = P.accounts.filter((a) => a.status === "connected");
  const checks = [
    [Boolean(videoPath(it)), isDemo() && !(it.pipeline?.render?.status === "done") ? "Video contoh (simulasi, belum diekspor)" : "Video final sudah diekspor"],
    [Boolean(it.pipeline?.pack), "Caption dan hashtag siap"],
    [connected.length > 0, connected.length ? `${connected.length} akun terhubung` : "Hubungkan minimal satu akun"],
  ];
  return `<h2>Publikasi</h2>
  <p class="st-lead">Pilih akun, atur caption dan jadwal, lalu terbitkan ke Instagram Reels, TikTok, dan YouTube Shorts.</p>
  ${isDemo() ? `<p class="st-note"><b>Mode demo:</b> semuanya simulasi di browser. Tidak ada yang diposting ke platform mana pun.</p>` : ""}
  ${P.error ? `<p class="st-error" role="alert">${esc(P.error)}</p>` : ""}
  <ul class="st-checks">${checks.map(([ok, t]) => `<li class="${ok ? "ok" : ""}"><span aria-hidden="true">${ok ? "✓" : "○"}</span> ${esc(t)}</li>`).join("")}</ul>
  ${prepHTML(it)}
  ${accountsHTML()}
  ${connected.length ? formHTML(it) : ""}
  ${jobsHTML(it)}
  ${manualHTML(it)}`;
}

function prepHTML(it) {
  const pack = it.pipeline?.pack;
  const text = prepCopy(pack);
  const videoReady = Boolean(videoPath(it)) && !(isDemo() && !(it.pipeline?.render?.status === "done"));
  return `<section class="prep-box" aria-labelledby="prep-h">
    <h3 id="prep-h">Siapkan posting</h3>
    <p class="st-note">Semua bahan untuk Instagram Reels dan TikTok dikumpulkan di sini. Unggah video ke kedua aplikasi dengan caption yang sama, lalu tandai di bawah.</p>
    ${text
      ? `<label class="field"><span>Caption dan hashtag (siap salin)</span><textarea rows="5" readonly data-prep-text>${esc(text)}</textarea></label>
         <div class="st-opt-act"><button type="button" class="btn sm primary" data-pub="copy-prep">Salin caption dan hashtag</button></div>`
      : `<p class="st-note">Buat caption dulu di langkah <b>Caption dan jadwal</b>.</p>`}
    <ol class="prep-steps">
      <li class="${videoReady ? "ok" : ""}">${videoReady ? "✓" : "○"} Video MP4 sudah diekspor di langkah <b>Animasi dan unduh</b>, lalu diunduh ke komputer atau HP.</li>
      <li class="${text ? "ok" : ""}">${text ? "✓" : "○"} Caption dan hashtag siap disalin.</li>
      <li>○ Unggah ke Instagram Reels dan TikTok dengan caption yang sama.</li>
    </ol>
    <div class="upload-cards" aria-label="Upload langsung">
      ${[["instagram", "Instagram Reels"], ["tiktok", "TikTok"], ["youtube", "YouTube Shorts"]].map(([id, name]) => `<div class="up-card"><strong>${esc(name)}</strong><span class="muted">Menunggu izin developer</span><button type="button" class="btn sm" disabled>Upload langsung (belum aktif)</button></div>`).join("")}
    </div>
    <div class="st-opt-act">
      <a class="btn sm" href="https://www.instagram.com/" target="_blank" rel="noopener">Buka Instagram</a>
      <a class="btn sm" href="https://www.tiktok.com/upload" target="_blank" rel="noopener">Buka TikTok</a>
    </div>
    <p class="st-note">Posting langsung dari web ke kedua platform butuh izin developer dari Meta dan TikTok. Jalur ini belum memakai izin itu, jadi unggahnya tetap manual.</p>
  </section>`;
}

function accountsHTML() {
  const cards = ORDER.map((pid) => {
    const list = P.accounts.filter((a) => a.platform === pid);
    const body = list.length
      ? list.map((a) => {
          const h = accountHealth(a);
          return `<div class="pub-acc-row">
            <div class="pub-avatar" aria-hidden="true">${esc((a.display_name || a.username || "?").trim().slice(0, 1).toUpperCase())}</div>
            <div class="pub-acc-main"><b>${esc(a.display_name || a.username)}</b>${a.is_mock ? ` <span class="pub-tag">Akun contoh</span>` : ""}
              <div class="muted">@${esc(a.username)}</div>
              <div class="pub-health ${h.level}"><span class="pub-status ${a.status}">${esc(STATUS_ACCOUNT[a.status] || a.status)}</span> ${esc(h.text)}</div>
              ${a.platform === "tiktok" && a.capabilities?.can_publish_public === false ? `<p class="st-note">TikTok: aplikasi yang belum lolos audit hanya bisa memposting <b>privat</b>. Hasilnya akan ditampilkan sebagai Privat, bukan publik.</p>` : ""}
            </div>
            <button type="button" class="btn sm danger" data-pub="disconnect" data-pub-id="${esc(a.id)}">Putuskan</button></div>`;
        }).join("")
      : `<p class="muted">Belum ada akun.</p>`;
    const note = pid === "instagram" ? `<p class="st-note">Tidak semua akun Instagram bisa diposting lewat API (umumnya hanya akun profesional). Lihat <code>docs/SOCIAL_API_SETUP.md</code>.</p>` : "";
    const hasMock = list.some((a) => a.is_mock);
    return `<div class="pub-card" style="--pc:${PLAT[pid].color}">
      <h4>${esc(label(pid))}</h4>${body}${note}
      <div class="pub-card-act">
        ${hasMock && list.every((a) => a.is_mock && a.status === "connected") ? "" : `<button type="button" class="btn sm" data-pub="connect-mock" data-platform="${pid}">Hubungkan akun contoh</button>`}
        <button type="button" class="btn sm" disabled aria-describedby="pub-blocked">Hubungkan akun sungguhan</button>
      </div>
    </div>`;
  }).join("");
  return `<section class="pub-sec" aria-labelledby="pub-h-acc"><h3 id="pub-h-acc">Akun</h3>
    <p class="st-note">Token akun disimpan terenkripsi di server dan tidak pernah dikirim ke browser ini.</p>
    <p class="st-note" id="pub-blocked"><b>Akun sungguhan: BLOCKED — CREDENTIALS/APPROVAL REQUIRED.</b> Butuh aplikasi developer dan persetujuan tiap platform, serta aplikasi yang sudah di-deploy (lihat <code>docs/SOCIAL_API_SETUP.md</code>). Sementara itu, pakai akun contoh untuk mencoba seluruh alur.</p>
    <div class="pub-accounts">${cards}</div></section>`;
}

function formHTML(it) {
  const f = P.form;
  return `<section class="pub-sec" aria-labelledby="pub-h-form"><h3 id="pub-h-form">Terbitkan</h3>
  <fieldset class="pub-pick"><legend>Akun tujuan</legend>
    ${P.accounts.map((a) => `<label class="pub-check${a.status !== "connected" ? " off" : ""}"><input type="checkbox" data-pub-acc="${esc(a.id)}"${f.accounts.has(a.id) ? " checked" : ""}${a.status !== "connected" ? " disabled" : ""}>
      <span class="plat"><i style="background:${PLAT[a.platform].color}"></i>${esc(label(a.platform))}</span> <span class="muted">@${esc(a.username)}${a.is_mock ? " (contoh)" : ""}${a.status !== "connected" ? ` · ${esc(STATUS_ACCOUNT[a.status] || a.status)}` : ""}</span></label>`).join("")}
  </fieldset>
  <div id="pub-fields">${fieldsHTML(it)}</div></section>`;
}

// Bagian yang bergantung pada akun terpilih. Digambar ulang sendiri agar kotak centang tidak kehilangan fokus.
function fieldsHTML(it) {
  const f = P.form;
  const sel = P.accounts.filter((a) => f.accounts.has(a.id));
  const plats = new Set(sel.map((a) => a.platform));
  const imgs = (it.files || []).filter((x) => /^image\//.test(x.type || ""));
  const vp = videoPath(it);
  const text = sel.length ? [...plats].map((p) => `${label(p)}: ${buildText(payloadFor(it, sel.find((a) => a.platform === p)), p).length} karakter`).join(" · ") : "";
  return `<div class="pub-video">
    <b>Video</b>
    ${vp ? (isDemo() && !(it.pipeline?.render?.status === "done") ? `<p class="muted">Video contoh (simulasi).</p>` : P.videoUrl ? `<video class="st-video" controls playsinline src="${esc(P.videoUrl)}"></video>` : `<button type="button" class="btn sm" data-pub="load-video">Muat pratinjau video</button>`) : `<p class="st-error">Belum ada video. Ekspor dulu di langkah Animasi dan unduh.</p>`}
  </div>

  <label class="field"><span>Caption (Instagram dan TikTok)</span><textarea rows="4" data-pub-field="caption">${esc(f.caption)}</textarea></label>
  <label class="field"><span>Hashtag (pisahkan dengan spasi)</span><input type="text" data-pub-field="hashtags" value="${esc(f.hashtags)}" placeholder="#tips #belajar"></label>
  ${plats.has("youtube") ? `<div class="pub-yt"><label class="field"><span>Judul YouTube (maks. ${P.limits?.youtube?.titleMax ?? 100} karakter)</span><input type="text" data-pub-field="title" value="${esc(f.title)}"></label>
    <label class="field"><span>Deskripsi YouTube</span><textarea rows="3" data-pub-field="description">${esc(f.description)}</textarea></label></div>` : ""}
  <p class="st-note" id="pub-count">${esc(text)}</p>

  ${sel.some((a) => a.platform !== "instagram") ? `<div class="pub-priv"><b>Privasi per akun</b>${sel.filter((a) => a.platform !== "instagram").map((a) => {
    const cur = privacyFor(a);
    return `<label class="field"><span>${esc(label(a.platform))} @${esc(a.username)}</span><select data-pub-privacy="${esc(a.id)}">${a.platform === "tiktok" ? `<option value=""${cur ? "" : " selected"}>Pilih privasi…</option>` : ""}${privacyOptions(a).map((o) => `<option value="${esc(o)}"${cur === o ? " selected" : ""}>${esc(PRIVACY_LABEL[o] || o)}</option>`).join("")}</select></label>`;
  }).join("")}</div>` : ""}

  <label class="pub-ai"><input type="checkbox" data-pub-ai${f.ai ? " checked" : ""}> <span>Video ini dibuat atau diedit dengan AI. Ditandai ke platform bila platform mendukungnya.</span></label>

  ${imgs.length ? `<label class="field"><span>Thumbnail (opsional)</span><select data-pub-thumb><option value="">Otomatis dari platform</option>${imgs.map((x) => `<option value="${esc(x.path)}"${f.thumb === x.path ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>` : ""}

  <div class="st-grid pub-when">
    <label class="field"><span>Tanggal tayang</span><input type="date" data-pub-field="date" value="${esc(f.date)}" min="${todayStr()}"></label>
    <label class="field"><span>Jam (${esc(tzName())})</span><input type="time" data-pub-field="time" value="${esc(f.time)}"></label>
  </div>

  <div id="pub-problems" role="status">${problemsHTML(it)}</div>
  <div class="runbar pub-actions">
    <button type="button" class="btn" data-pub="save" data-mode="draft"${P.busy ? " disabled" : ""}>Simpan draf</button>
    <button type="button" class="btn" data-pub="save" data-mode="schedule"${P.busy ? " disabled" : ""}>Jadwalkan</button>
    <button type="button" class="btn primary" data-pub="save" data-mode="now"${P.busy ? " disabled" : ""}>${P.busy ? "Menyimpan…" : "Publikasikan sekarang"}</button>
  </div>`;
}

function rerenderFields() {
  const it = ctx.getItem();
  const box = document.getElementById("pub-fields");
  if (box && it) box.innerHTML = fieldsHTML(it);
  else ctx.repaint();
}

// Daftar kendala untuk aksi paling ketat yang sedang dipilih: tampilkan untuk "Jadwalkan" atau "Sekarang".
function problemsHTML(it) {
  const now = problems(it, "now");
  const sch = problems(it, "schedule");
  const list = [...new Set([...now, ...sch])];
  if (!list.length) return "";
  return `<div class="pub-problems"><b>Perlu diperbaiki sebelum dijadwalkan atau diterbitkan</b><ul>${list.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><p class="muted">Simpan draf tetap bisa.</p></div>`;
}

function jobsHTML(it) {
  const items = P.jobs;
  const worker = !isDemo() && items.some((j) => ["scheduled", "processing"].includes(j.status));
  return `<section class="pub-sec" aria-labelledby="pub-h-jobs"><h3 id="pub-h-jobs">Status dan riwayat</h3>
  ${worker ? `<p class="st-note">Penjadwalan dan pengunggahan dikerjakan worker. Pastikan <code>node worker/publish.mjs</code> menyala; kalau mati, job menunggu sampai worker aktif lagi.</p>` : ""}
  ${items.length ? `<ul class="pub-jobs">${items.map((j) => jobHTML(j)).join("")}</ul>` : `<p class="st-note">Belum ada job publikasi untuk konten ini.</p>`}
  </section>`;
}

function jobHTML(j) {
  const a = accOf(j.account_id);
  const post = P.posts.find((x) => x.job_id === j.id);
  const open = P.details[j.id]?.open;
  let meta = "";
  if (j.status === "draft") meta = "Draf. Belum dijadwalkan.";
  else if (j.status === "scheduled") {
    const when = j.scheduled_at ? new Date(j.scheduled_at).getTime() : 0;
    if (j.attempts > 0) meta = `Percobaan ${j.attempts}/${j.max_attempts} gagal. Mencoba lagi ${fmtWhen(j.next_attempt_at)}.`;
    else meta = when > Date.now() ? `Terbit otomatis ${fmtWhen(j.scheduled_at)}.` : "Menunggu worker mengambil job.";
  } else if (j.status === "processing") meta = `${STEP_TEXT[j.step] || "Diproses"}…`;
  else if (j.status === "published") {
    const priv = post?.visibility === "private";
    meta = `Terbit ${j.published_at ? fmtWhen(j.published_at) : ""}.${priv ? " Terbit sebagai PRIVAT: akun atau aplikasi ini belum diizinkan memposting publik." : ""}${a?.is_mock || post?.metadata?.mock || post?.metadata?.simulated ? " Simulasi: tidak ada postingan sungguhan." : ""}`;
  } else if (j.status === "cancelled") meta = "Dibatalkan.";
  const actions = [];
  if (["draft", "scheduled"].includes(j.status)) actions.push(`<button type="button" class="btn sm" data-pub="cancel" data-pub-id="${esc(j.id)}">Batalkan</button>`);
  if (j.status === "failed") actions.push(`<button type="button" class="btn sm primary" data-pub="retry" data-pub-id="${esc(j.id)}">Coba lagi</button>`);
  if (post?.permalink && !post.metadata?.mock && !post.metadata?.simulated) actions.push(`<a class="btn sm" href="${esc(post.permalink)}" target="_blank" rel="noopener noreferrer">Buka postingan</a>`);
  actions.push(`<button type="button" class="btn sm" data-pub="logs" data-pub-id="${esc(j.id)}" aria-expanded="${open ? "true" : "false"}">${open ? "Sembunyikan log" : "Lihat log"}</button>`);
  const d = P.details[j.id];
  return `<li class="pub-job">
    <div class="pub-job-head"><span class="plat"><i style="background:${PLAT[j.platform]?.color || "#7C8199"}"></i>${esc(label(j.platform))}</span>
      <span class="muted">${a ? "@" + esc(a.username) : "akun dihapus"}</span>
      <span class="pub-badge s-${esc(j.status)}">${esc(j.status.toUpperCase())}</span></div>
    ${meta ? `<p class="pub-job-meta">${esc(meta)}</p>` : ""}
    ${j.last_error && ["failed", "scheduled"].includes(j.status) ? `<p class="st-error" role="alert">${esc(j.last_error)}${j.last_error_code ? ` <span class="muted">(${esc(j.last_error_code)})</span>` : ""}</p>` : ""}
    <div class="pub-job-act">${actions.join("")}</div>
    ${open ? `<div class="pub-log">${!d || d.loading ? `<p class="muted">Memuat…</p>` : logHTML(d)}</div>` : ""}
  </li>`;
}

function logHTML(d) {
  const t = (iso) => (iso ? new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(iso)) : "");
  const att = d.attempts.length
    ? `<h5>Percobaan</h5><ol>${d.attempts.map((x) => `<li>${esc(x.outcome || "berjalan")}${x.error ? `: ${esc(x.error)}` : ""} <span class="muted">${esc(t(x.started_at))}</span></li>`).join("")}</ol>`
    : "";
  const logs = d.logs.length
    ? `<h5>Log</h5><ul>${d.logs.map((l) => `<li class="lv-${esc(l.level)}"><span class="muted">${esc(t(l.created_at))}</span> ${esc(l.message)}</li>`).join("")}</ul>`
    : `<p class="muted">Belum ada log.</p>`;
  return att + logs;
}

function manualHTML(it) {
  const pub = it.pipeline?.published || {};
  return `<details class="pub-manual"><summary>Unggah manual (cadangan)</summary>
    <p class="st-note">Kalau kamu mengunggah sendiri dari aplikasinya, tandai di sini supaya papan dan kalender ikut diperbarui.</p>
    <div class="st-pub">${ORDER.map((id) => `<div><b>${esc(label(id))}</b>
      ${pub[id] ? `<p class="due done">Tayang ${esc(fmtShort(pub[id]))}</p>` : `<button type="button" class="btn sm" data-st="published" data-platform="${id}">Tandai sudah diunggah</button>`}</div>`).join("")}</div></details>`;
}

// ---------------------------------------------------------------------------
// Polling: periksa status job selama panel ini terbuka
// ---------------------------------------------------------------------------
function schedulePoll() {
  clearTimeout(P.timer);
  const active = P.jobs.filter((j) => ["scheduled", "processing"].includes(j.status));
  if (!active.length || !ctx.isActive()) return;
  const fast = active.some((j) => j.status === "processing") || isDemo();
  P.timer = setTimeout(refreshJobs, fast ? 3000 : 15000);
}

async function refreshJobs() {
  const it = ctx.getItem();
  if (!it || !ctx.isActive() || P.contentId !== it.id) return;
  try {
    const before = new Map(P.jobs.map((j) => [j.id, j.status]));
    const jobs = await store().listJobs(it.id);
    if (P.contentId !== it.id) return;
    const newly = jobs.filter((j) => j.status === "published" && before.get(j.id) !== "published");
    const changed = JSON.stringify(jobs) !== JSON.stringify(P.jobs);
    P.jobs = jobs;
    if (newly.length) {
      P.posts = await store().listPosts(it.id);
      await onPublished(it, newly);
    }
    for (const id of Object.keys(P.details)) if (P.details[id].open && changed) await loadDetails(id, true);
    if (changed) ctx.repaint();
    else schedulePoll();
  } catch {
    schedulePoll();
  }
}

// Setelah terbit: tandai di pipeline dan papan. (Trigger database juga mengubah status konten di server.)
async function onPublished(it, jobs) {
  const p = it.pipeline;
  p.published = { ...(p.published || {}) };
  const today = todayStr();
  for (const j of jobs) p.published[j.platform] = p.published[j.platform] || today;
  const extra = { status: "terupload" };
  if (!it.publish_date) extra.publish_date = today;
  await ctx.persist(extra);
  const priv = jobs.every((j) => P.posts.find((x) => x.job_id === j.id)?.visibility === "private");
  ctx.toast(priv ? "Terbit sebagai privat" : "Terbit");
}

async function loadDetails(jobId, quiet = false) {
  const d = (P.details[jobId] ||= { open: true, loading: true, logs: [], attempts: [] });
  if (!quiet) d.loading = true;
  try {
    [d.logs, d.attempts] = await Promise.all([store().listLogs(jobId), store().listAttempts(jobId)]);
  } catch (err) {
    d.logs = [{ level: "error", message: ctx.errMsg(err), created_at: null }];
    d.attempts = [];
  }
  d.loading = false;
}

// ---------------------------------------------------------------------------
// Aksi
// ---------------------------------------------------------------------------
function refreshProblems() {
  const it = ctx.getItem();
  const box = document.getElementById("pub-problems");
  if (box && it) box.innerHTML = problemsHTML(it);
  const count = document.getElementById("pub-count");
  if (count && it && P.form) {
    const sel = P.accounts.filter((a) => P.form.accounts.has(a.id));
    const plats = [...new Set(sel.map((a) => a.platform))];
    count.textContent = plats.map((p) => `${label(p)}: ${buildText(payloadFor(it, sel.find((a) => a.platform === p)), p).length} karakter`).join(" · ");
  }
}

function onInput(e) {
  const t = e.target;
  if (!P.form) return;
  const field = t.dataset?.pubField;
  if (field) {
    P.form[field] = t.value;
    refreshProblems();
  }
}

function onChange(e) {
  const t = e.target;
  if (!P.form || !t.dataset) return;
  if (t.dataset.pubAcc) {
    if (t.checked) P.form.accounts.add(t.dataset.pubAcc);
    else P.form.accounts.delete(t.dataset.pubAcc);
    rerenderFields();
  } else if (t.dataset.pubPrivacy) {
    P.form.privacy[t.dataset.pubPrivacy] = t.value;
    refreshProblems();
  } else if ("pubAi" in t.dataset) {
    P.form.ai = t.checked;
  } else if ("pubThumb" in t.dataset) {
    P.form.thumb = t.value;
  } else if (t.dataset.pubField === "date" || t.dataset.pubField === "time") {
    P.form[t.dataset.pubField] = t.value;
    refreshProblems();
  }
}

async function onClick(e) {
  const b = e.target.closest("[data-pub]");
  if (!b) return;
  const it = ctx.getItem();
  if (!it) return;
  const a = b.dataset.pub;
  try {
    if (a === "refresh") {
      reset(it.id);
      load(it);
      ctx.repaint();
    } else if (a === "copy-prep") {
      const t = prepCopy(it.pipeline?.pack);
      if (!t) throw new Error("Caption belum dibuat.");
      await navigator.clipboard.writeText(t);
      ctx.toast("Caption dan hashtag disalin");
    } else if (a === "connect-mock") {
      await store().connectMockAccount(b.dataset.platform);
      P.accounts = await store().listAccounts();
      if (P.form && P.accounts.filter((x) => x.status === "connected").length === 1) P.form.accounts = new Set(P.accounts.filter((x) => x.status === "connected").map((x) => x.id));
      ctx.toast("Akun contoh terhubung");
      ctx.repaint();
    } else if (a === "disconnect") {
      const acc = accOf(b.dataset.pubId);
      if (!window.confirm(`Putuskan ${label(acc?.platform)} @${acc?.username}? Job yang belum berjalan akan dibatalkan dan token dihapus.`)) return;
      await store().disconnectAccount(b.dataset.pubId);
      P.form?.accounts.delete(b.dataset.pubId);
      [P.accounts, P.jobs] = await Promise.all([store().listAccounts(), store().listJobs(it.id)]);
      ctx.toast("Akun diputuskan");
      ctx.repaint();
    } else if (a === "load-video") {
      P.videoUrl = await store().signedUrl(it.pipeline.render.path);
      ctx.repaint();
    } else if (a === "save") {
      await submit(it, b.dataset.mode);
    } else if (a === "cancel") {
      await store().cancelJob(b.dataset.pubId);
      P.jobs = await store().listJobs(it.id);
      ctx.toast("Job dibatalkan");
      ctx.repaint();
    } else if (a === "retry") {
      await store().retryJob(b.dataset.pubId);
      P.jobs = await store().listJobs(it.id);
      ctx.toast("Job dijadwalkan ulang");
      ctx.repaint();
    } else if (a === "logs") {
      const d = P.details[b.dataset.pubId];
      if (d?.open) d.open = false;
      else {
        P.details[b.dataset.pubId] = { open: true, loading: true, logs: [], attempts: [] };
        ctx.repaint();
        await loadDetails(b.dataset.pubId);
      }
      ctx.repaint();
    }
  } catch (err) {
    ctx.toast(ctx.errMsg(err), "error");
  }
}

async function submit(it, mode) {
  const f = P.form;
  const list = problems(it, mode);
  if (list.length) {
    ctx.toast(list[0], "error");
    refreshProblems();
    return;
  }
  const sel = P.accounts.filter((a) => f.accounts.has(a.id));
  if (mode === "now") {
    const real = sel.filter((a) => !a.is_mock);
    if (real.length && !window.confirm(`Ini akan memposting SEKARANG ke akun sungguhan: ${real.map((a) => `${label(a.platform)} @${a.username}`).join(", ")}. Lanjutkan?`)) return;
    const dup = sel.filter((a) => P.posts.some((x) => x.account_id === a.id));
    if (dup.length && !window.confirm(`Konten ini sudah pernah terbit di ${dup.map((a) => `${label(a.platform)} @${a.username}`).join(", ")}. Terbitkan lagi sebagai postingan baru?`)) return;
  }
  const scheduledAt = mode === "schedule" ? localToISO(f.date, f.time) : null;
  P.busy = true;
  ctx.repaint();
  const done = [];
  const failed = [];
  for (const a of sel) {
    try {
      await store().saveJob({ contentId: it.id, accountId: a.id, payload: payloadFor(it, a), mode, scheduledAt });
      done.push(a);
    } catch (err) {
      failed.push(`${label(a.platform)}: ${ctx.errMsg(err)}`);
    }
  }
  P.busy = false;
  P.jobs = await store().listJobs(it.id).catch(() => P.jobs);
  if (done.length && mode === "schedule") {
    const extra = { publish_date: f.date };
    if (stageIndex(it.status) < stageIndex("siap") && it.pipeline?.render?.status === "done") extra.status = "siap";
    await ctx.persist(extra);
  }
  const verb = { draft: "Draf disimpan", schedule: "Dijadwalkan", now: "Diantrekan untuk terbit" }[mode];
  if (done.length) ctx.toast(`${verb} (${done.length} akun)`);
  if (failed.length) ctx.toast(failed.join(" | "), "error");
  ctx.repaint();
}
