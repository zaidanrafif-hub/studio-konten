import { openStore } from "./store.js";
import { voiceLabHTML, voiceLabInput, voiceLabClick, voiceLabMounted } from "./voicelab.js";
import { initStudio, openStudio, studioHTML, studioListHTML } from "./studio.js";
import {
  STAGES, PLATFORMS, MAX_FILE_MB,
  newChecklist, blankItem, normalize,
  todayStr, toStr, parseDate, daysFromToday, fmtShort, fmtMonth, fmtLong,
  esc, formatBytes, stageIndex, platformOf,
} from "./model.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const svg = (d) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  next: svg('<path d="m9 6 6 6-6 6"/>'),
  prev: svg('<path d="m15 6-6 6 6 6"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
};

const PROMPTS = [
  "5 warung makan enak di bawah 20 ribu",
  "Review kamera HP 2 jutaan, layak beli?",
  "Vlog sehari jadi barista",
  "Tutorial edit video dari HP untuk pemula",
  "Cerita awal mulai bikin konten",
  "Coba jajanan viral minggu ini",
  "Setup meja kerja murah tapi rapi",
];

const WORKING = ["naskah", "syuting", "editing", "siap"];

const pref = (key, value) => {
  try {
    if (value === undefined) return localStorage.getItem("sk:" + key);
    localStorage.setItem("sk:" + key, value);
  } catch {
    /* penyimpanan diblokir: tidak apa-apa */
  }
  return null;
};

const state = {
  store: null,
  user: null,
  items: [],
  view: ["papan", "daftar", "kalender", "studio", "sampah", "suara"].includes(pref("view")) ? pref("view") : "papan",
  trash: [],
  q: "",
  platform: "",
  cursor: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  draft: null,
  studioId: null,
  freshId: null,
  authMode: "masuk",
  loadError: "",
};

const el = {
  boot: $("#boot"), auth: $("#auth"), app: $("#app"), view: $("#view"), stats: $("#stats"),
  dlg: $("#detail"), toast: $("#toast"),
};

// ---------------------------------------------------------------------------
// Utilitas
// ---------------------------------------------------------------------------
let toastTimer;
function toast(msg, kind = "") {
  el.toast.textContent = msg;
  el.toast.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.toast.className = "toast"), kind === "error" ? 5000 : 2400);
}

function errMsg(err) {
  const m = String(err?.message || err || "");
  if (/Invalid login credentials/i.test(m)) return "Email atau kata sandi salah.";
  if (/already registered|already been registered/i.test(m)) return "Email ini sudah terdaftar. Coba masuk.";
  if (/at least \d+ characters/i.test(m)) return "Kata sandi minimal 6 karakter.";
  if (/Email not confirmed/i.test(m)) return "Email belum dikonfirmasi. Klik tautan di kotak masuk kamu.";
  if (/does not exist|schema cache|Could not find the table/i.test(m)) return "Tabel belum ada. Jalankan supabase/schema.sql di SQL Editor Supabase.";
  if (/Bucket not found/i.test(m)) return "Bucket konten-aset belum ada. Jalankan supabase/schema.sql di SQL Editor Supabase.";
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Tidak bisa terhubung. Periksa koneksi internet.";
  if (/rate limit/i.test(m)) return "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.";
  if (/exceeded the maximum allowed size|too large/i.test(m)) return `File terlalu besar. Maksimal ${MAX_FILE_MB} MB.`;
  return m || "Terjadi kesalahan. Coba lagi.";
}

const byId = (id) => state.items.find((i) => i.id === id);

function mergeItem(row) {
  const n = normalize(row);
  const i = state.items.findIndex((x) => x.id === n.id);
  if (i >= 0) state.items[i] = n;
  else state.items.push(n);
  return n;
}

function byDate(a, b) {
  if (a.publish_date && b.publish_date) {
    return a.publish_date.localeCompare(b.publish_date) || b.created_at.localeCompare(a.created_at);
  }
  if (a.publish_date) return -1;
  if (b.publish_date) return 1;
  return b.created_at.localeCompare(a.created_at);
}

function filtered() {
  const q = state.q.trim().toLowerCase();
  return state.items.filter((i) => {
    if (state.platform && i.platform !== state.platform) return false;
    if (!q) return true;
    return [i.title, i.idea, i.tags.join(" ")].some((s) => s.toLowerCase().includes(q));
  });
}

// ---------------------------------------------------------------------------
// Tampilan: potongan HTML
// ---------------------------------------------------------------------------
function pipsHTML(si) {
  const bars = STAGES.map((_, i) => `<i class="${i <= si ? "on" : ""}"></i>`).join("");
  return `<span class="pips${si === STAGES.length - 1 ? " done" : ""}" role="img" aria-label="Tahap ${si + 1} dari ${STAGES.length}">${bars}</span>`;
}

function platHTML(id) {
  const p = platformOf(id);
  return `<span class="plat"><i style="background:${p.color}"></i>${p.label}</span>`;
}

function dueHTML(it) {
  if (it.status === "terupload") {
    return `<span class="due done">${it.publish_date ? "Tayang " + fmtShort(it.publish_date) : "Tayang"}</span>`;
  }
  if (!it.publish_date) return "";
  const d = daysFromToday(it.publish_date);
  if (d < 0) return `<span class="due late">Terlambat ${-d} hari</span>`;
  if (d === 0) return `<span class="due soon">Hari ini</span>`;
  if (d === 1) return `<span class="due soon">Besok</span>`;
  return `<span class="due">${fmtShort(it.publish_date)}</span>`;
}

function checkCount(it) {
  const total = it.checklist.length;
  return total ? `${it.checklist.filter((c) => c.done).length}/${total}` : "";
}

function cardHTML(it) {
  const si = stageIndex(it.status);
  const next = STAGES[si + 1];
  const ck = checkCount(it);
  return `<article class="card${it.id === state.freshId ? " fresh" : ""}" draggable="true" data-id="${it.id}" tabindex="0" aria-label="${esc(it.title)}, tahap ${STAGES[si].label}">
    <div class="card-meta">${platHTML(it.platform)}${dueHTML(it)}</div>
    <h3 class="card-title">${esc(it.title)}</h3>
    ${it.idea ? `<p class="card-note">${esc(it.idea)}</p>` : ""}
    <div class="card-foot">
      <span class="prog">${pipsHTML(si)}${ck ? `<span title="Langkah produksi selesai">${ck}</span>` : ""}</span>
      <span class="card-act"><button type="button" class="btn sm studio-btn" data-act="studio" aria-label="Buka ${esc(it.title)} di Studio">Studio</button>
      ${next ? `<button type="button" class="icon-btn sm adv" data-act="advance" aria-label="Pindah ke ${next.label}" title="Pindah ke ${next.label}">${ICON.next}</button>` : ""}</span>
    </div>
  </article>`;
}

function boardHTML(items) {
  return `<div class="board">${STAGES.map((s) => {
    const col = items.filter((i) => i.status === s.id).sort(s.id === "terupload" ? (a, b) => byDate(b, a) : byDate);
    return `<section class="lane" data-stage="${s.id}" aria-label="${s.label}, ${col.length} konten">
      <header class="lane-head"><h2>${s.label}</h2><span class="count">${col.length}</span></header>
      <div class="lane-body" data-drop="${s.id}">${col.length ? col.map(cardHTML).join("") : `<p class="lane-empty">${s.hint}</p>`}</div>
    </section>`;
  }).join("")}</div>`;
}

function emptyHTML() {
  if (!state.items.length) return `<p class="empty">Belum ada konten. Tulis ide pertamamu di kolom kuning di atas, lalu tekan Enter.</p>`;
  return `<p class="empty">Tidak ada konten yang cocok. Hapus kata pencarian atau pilih "Semua platform".</p>`;
}

function listHTML(items) {
  if (!items.length) return emptyHTML();
  const open = items.filter((i) => i.status !== "terupload").sort(byDate);
  const done = items.filter((i) => i.status === "terupload").sort((a, b) => byDate(b, a));
  const rows = [...open, ...done].map((it) => {
    const si = stageIndex(it.status);
    return `<tr data-id="${it.id}" tabindex="0">
      <td class="t-title"><strong>${esc(it.title)}</strong>${it.tags.length ? `<small>${it.tags.map((t) => "#" + esc(t)).join(" ")}</small>` : ""}</td>
      <td>${platHTML(it.platform)}</td>
      <td><span class="stage-cell">${pipsHTML(si)}${STAGES[si].label}</span></td>
      <td>${dueHTML(it) || '<span class="muted">Belum ada tanggal</span>'}</td>
      <td class="num">${checkCount(it)}</td>
    </tr>`;
  });
  return `<div class="table-wrap"><table class="list">
    <thead><tr><th>Judul</th><th>Platform</th><th>Tahap</th><th>Upload</th><th>Langkah</th></tr></thead>
    <tbody>${rows.join("")}</tbody></table></div>`;
}

function chipHTML(it) {
  return `<button type="button" class="chip" data-id="${it.id}" data-s="${it.status}" style="--c:${platformOf(it.platform).color}" title="${esc(it.title)}"><span>${esc(it.title)}</span></button>`;
}

function calendarHTML(items) {
  const c = state.cursor;
  const today = todayStr();
  const lead = (new Date(c.getFullYear(), c.getMonth(), 1).getDay() + 6) % 7; // pekan mulai Senin
  const daysInMonth = new Date(c.getFullYear(), c.getMonth() + 1, 0).getDate();
  const total = Math.ceil((lead + daysInMonth) / 7) * 7;
  const map = {};
  items.forEach((i) => {
    if (i.publish_date) (map[i.publish_date] ||= []).push(i);
  });

  let cells = "";
  for (let n = 0; n < total; n++) {
    const d = new Date(c.getFullYear(), c.getMonth(), 1 - lead + n);
    const s = toStr(d);
    cells += `<div class="day${d.getMonth() !== c.getMonth() ? " off" : ""}${s === today ? " today" : ""}" data-date="${s}">
      <span class="dnum">${d.getDate()}</span>
      <button type="button" class="icon-btn sm day-add" data-act="add-day" data-date="${s}" aria-label="Tambah konten untuk ${fmtLong(s)}">${ICON.plus}</button>
      ${(map[s] || []).sort(byDate).map(chipHTML).join("")}
    </div>`;
  }

  const undated = items.filter((i) => !i.publish_date && WORKING.includes(i.status));
  return `<div class="cal">
    <div class="cal-head">
      <h2>${esc(fmtMonth(c))}</h2>
      <div class="cal-nav">
        <button type="button" class="btn sm" data-act="today">Hari ini</button>
        <button type="button" class="icon-btn" data-act="prev" aria-label="Bulan sebelumnya">${ICON.prev}</button>
        <button type="button" class="icon-btn" data-act="next" aria-label="Bulan berikutnya">${ICON.next}</button>
      </div>
    </div>
    <div class="cal-week">${["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"].map((w) => `<span>${w}</span>`).join("")}</div>
    <div class="cal-grid">${cells}</div>
    ${undated.length ? `<div class="undated"><h3>Belum ada tanggal upload</h3><div class="undated-list">${undated.sort(byDate).map(chipHTML).join("")}</div></div>` : ""}
  </div>`;
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------
function renderStats() {
  const all = state.items;
  if (!all.length) {
    el.stats.textContent = "Belum ada konten. Tulis ide pertamamu di atas, lalu tekan Enter.";
    return;
  }
  const waiting = all.filter((i) => i.status === "ide").length;
  const working = all.filter((i) => WORKING.includes(i.status)).length;
  const soon = all.filter((i) => {
    if (i.status === "terupload" || !i.publish_date) return false;
    const d = daysFromToday(i.publish_date);
    return d >= 0 && d <= 7;
  }).length;
  el.stats.innerHTML = `<span><b>${waiting}</b>ide menunggu</span><span><b>${working}</b>sedang dikerjakan</span><span><b>${soon}</b>jadwal upload 7 hari ke depan</span>`;
}

function render() {
  // Di dalam proyek Studio, pita ide dan filter disembunyikan supaya ruang kerja lega.
  const inProject = state.view === "studio" && Boolean(state.studioId && byId(state.studioId));
  const plain = inProject || state.view === "suara";
  $(".capture").hidden = plain;
  $(".toolbar").hidden = plain;
  renderStats();
  $$(".tab").forEach((b) => b.setAttribute("aria-current", String(b.dataset.view === state.view)));
  if (state.loadError) {
    el.view.innerHTML = `<p class="empty">${esc(state.loadError)}</p>`;
    return;
  }
  const scroll = $(".board")?.scrollLeft ?? 0;
  const items = filtered();
  el.view.innerHTML =
    state.view === "papan" ? boardHTML(items)
    : state.view === "daftar" ? listHTML(items)
    : state.view === "kalender" ? calendarHTML(items)
    : state.view === "sampah" ? trashHTML(state.trash)
    : state.view === "suara" ? voiceLabHTML()
    : state.studioId && byId(state.studioId) ? studioHTML()
    : studioListHTML(items);
  if (state.view === "papan" && scroll) $(".board").scrollLeft = scroll;
  if (state.view === "suara") voiceLabMounted(el.view);
}

// ---------------------------------------------------------------------------
// Aksi pada item
// ---------------------------------------------------------------------------
async function moveItem(id, status) {
  const it = byId(id);
  if (!it || it.status === status) return;
  const before = { status: it.status, publish_date: it.publish_date };
  const patch = { status };
  if (status === "terupload" && !it.publish_date) patch.publish_date = todayStr();
  Object.assign(it, patch);
  state.freshId = null;
  render();
  try {
    await state.store.update(id, patch);
  } catch (err) {
    Object.assign(it, before);
    render();
    toast(errMsg(err), "error");
  }
}

function placeholder() {
  $("#capture-title").placeholder = "Contoh: " + PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
}

async function addIdea(e) {
  e.preventDefault();
  const input = $("#capture-title");
  const ai = e.submitter?.dataset.ai === "1";
  const text = input.value.trim();
  const title = text || (ai ? "Proyek baru" : "");
  if (!title) {
    input.focus();
    return;
  }
  const platform = $("#capture-platform").value;
  pref("platform", platform);
  const btns = $$("button", e.target);
  btns.forEach((b) => (b.disabled = true));
  try {
    const row = await state.store.create(blankItem({
      title: title.slice(0, 200), platform, status: "ide",
      ...(ai ? { pipeline: { brief: { prompt: text, durationSec: 45, style: "edukasi" } } } : {}),
    }));
    state.freshId = mergeItem(row).id;
    input.value = "";
    placeholder();
    if (state.platform && state.platform !== platform) state.platform = $("#f-platform").value = "";
    if (state.q) state.q = $("#q").value = "";
    if (ai) openStudio(state.freshId, "brief");
    else {
      render();
      toast("Ide disimpan");
    }
  } catch (err) {
    toast(errMsg(err), "error");
  } finally {
    btns.forEach((b) => (b.disabled = false));
    if (!ai) input.focus();
  }
}

// ---------------------------------------------------------------------------
// Dialog detail
// ---------------------------------------------------------------------------
function optionsHTML(list, selected) {
  return list.map((o) => `<option value="${o.id}"${o.id === selected ? " selected" : ""}>${o.label}</option>`).join("");
}

function checklistInner(it) {
  const done = it.checklist.filter((c) => c.done).length;
  const rows = it.checklist.map((c, i) => `<div class="ck-row${c.done ? " done" : ""}">
      <input type="checkbox" class="ck-box" data-i="${i}" ${c.done ? "checked" : ""} aria-label="Selesai: ${esc(c.t)}">
      <input type="text" class="ck-text" data-i="${i}" value="${esc(c.t)}" maxlength="120" aria-label="Nama langkah">
      <button type="button" class="icon-btn sm" data-ck="remove" data-i="${i}" aria-label="Hapus langkah ${esc(c.t)}">${ICON.close}</button>
    </div>`).join("");
  return `<legend>Langkah produksi <span id="ck-count">${it.checklist.length ? `${done}/${it.checklist.length}` : ""}</span></legend>
    ${rows}
    <button type="button" class="link" data-ck="add">Tambah langkah</button>`;
}

function filesInner() {
  const { item: it } = state.draft;
  if (!state.store.canUpload) {
    return `<legend>File</legend><p class="files-note">Upload file aktif setelah Supabase tersambung. Untuk sementara, tempel tautan Drive atau YouTube di kolom Tautan video.</p>`;
  }
  const rows = it.files.map((f, i) => `<div class="file-row">
      <span class="fn" title="${esc(f.name)}">${esc(f.name)}</span><small>${formatBytes(f.size || 0)}</small>
      <button type="button" class="btn sm" data-act="file-open" data-i="${i}">Buka</button>
      <button type="button" class="icon-btn sm" data-act="file-remove" data-i="${i}" aria-label="Hapus file ${esc(f.name)}">${ICON.close}</button>
    </div>`).join("");
  return `<legend>File (naskah, thumbnail, draft video)</legend>
    ${rows}
    <label class="btn sm file-btn" id="file-btn">Unggah file<input type="file" id="file-input" class="sr" multiple></label>
    <p class="files-note">Maksimal ${MAX_FILE_MB} MB per file. Hanya kamu yang bisa membukanya.</p>`;
}

function detailHTML() {
  const { item: it, isNew } = state.draft;
  return `<form id="detail-form" autocomplete="off">
    <header class="dlg-head">
      <h2 id="dlg-title">${isNew ? "Konten baru" : "Edit konten"}</h2>
      <button type="button" class="icon-btn" data-dlg="close" aria-label="Tutup">${ICON.close}</button>
    </header>
    <div class="dlg-body">
      <div>
        <label class="field"><span>Judul</span><input type="text" name="title" required maxlength="200" value="${esc(it.title)}"></label>
        <label class="field"><span>Ide dan catatan</span><textarea name="idea" rows="4">${esc(it.idea)}</textarea></label>
        <label class="field"><span>Naskah</span><textarea name="script" rows="10">${esc(it.script)}</textarea></label>
        <label class="field"><span>Caption dan hashtag</span><textarea name="caption" rows="3">${esc(it.caption)}</textarea></label>
      </div>
      <div>
        <div class="pair">
          <label class="field"><span>Platform</span><select name="platform">${optionsHTML(PLATFORMS, it.platform)}</select></label>
          <label class="field"><span>Tahap</span><select name="status">${optionsHTML(STAGES, it.status)}</select></label>
        </div>
        <label class="field"><span>Tanggal upload</span><input type="date" name="publish_date" value="${it.publish_date || ""}"></label>
        <label class="field"><span>Tautan video</span><input type="url" name="link" placeholder="https://" value="${esc(it.link)}"></label>
        <label class="field"><span>Tag (pisahkan dengan koma)</span><input type="text" name="tags" value="${esc(it.tags.join(", "))}"></label>
        <fieldset id="ck-box">${checklistInner(it)}</fieldset>
        <fieldset id="files-box">${filesInner()}</fieldset>
      </div>
    </div>
    <footer class="dlg-foot">
      <button type="button" class="btn danger" id="del-btn" data-act="delete"${isNew ? " hidden" : ""}>Hapus</button>
      <span class="spacer"></span>
      <button type="button" class="btn" data-dlg="close">Batal</button>
      <button type="submit" class="btn primary" id="save-btn">Simpan</button>
    </footer>
  </form>`;
}

function openDetail(id, preset = {}) {
  const existing = id ? byId(id) : null;
  state.draft = {
    isNew: !existing,
    item: existing
      ? structuredClone(existing)
      : blankItem({ platform: pref("platform") || "youtube", ...preset }),
  };
  el.dlg.innerHTML = detailHTML();
  el.dlg.showModal();
  if (!existing) $("[name=title]", el.dlg).focus();
}

function collectForm() {
  const f = new FormData($("#detail-form"));
  const text = (k) => String(f.get(k) ?? "");
  const tags = [...new Set(text("tags").split(/[,\n]/).map((t) => t.trim().replace(/^#/, "")).filter(Boolean))];
  return {
    title: text("title").trim(),
    idea: text("idea"),
    script: text("script"),
    caption: text("caption"),
    platform: text("platform"),
    status: text("status"),
    publish_date: text("publish_date") || null,
    link: text("link").trim(),
    tags,
    checklist: state.draft.item.checklist.filter((c) => c.t.trim()),
    files: state.draft.item.files,
  };
}

function setSaving(on) {
  $$("#detail-form button").forEach((b) => (b.disabled = on));
}

async function saveDetail(e) {
  e.preventDefault();
  const d = state.draft;
  const data = collectForm();
  if (!data.title) {
    $("[name=title]", el.dlg).focus();
    return;
  }
  if (data.status === "terupload" && !data.publish_date) data.publish_date = todayStr();
  setSaving(true);
  try {
    const row = d.isNew
      ? await state.store.create({ ...d.item, ...data })
      : await state.store.update(d.item.id, data);
    mergeItem(row);
    pref("platform", data.platform);
    el.dlg.close();
    render();
    toast("Tersimpan");
  } catch (err) {
    toast(errMsg(err), "error");
    setSaving(false);
  }
}

let armTimer;
async function deleteDraft(btn) {
  if (!btn.dataset.armed) {
    btn.dataset.armed = "1";
    btn.textContent = "Klik lagi untuk menghapus";
    clearTimeout(armTimer);
    armTimer = setTimeout(() => {
      delete btn.dataset.armed;
      btn.textContent = "Hapus";
    }, 3000);
    return;
  }
  const item = state.draft.item;
  setSaving(true);
  try {
    // Hapus sementara: masuk Sampah dan bisa dipulihkan. Hapus permanen ada di Sampah.
    await state.store.softRemove(item.id);
    state.items = state.items.filter((i) => i.id !== item.id);
    el.dlg.close();
    render();
    toast("Dipindah ke Sampah");
  } catch (err) {
    toast(errMsg(err), "error");
    setSaving(false);
  }
}

function repaintChecklist(focusIndex) {
  $("#ck-box").innerHTML = checklistInner(state.draft.item);
  if (focusIndex != null) $(`.ck-text[data-i="${focusIndex}"]`)?.focus();
}

function repaintFiles() {
  $("#files-box").innerHTML = filesInner();
}

async function handleFiles(input) {
  const picked = [...input.files];
  input.value = "";
  const files = picked.filter((f) => f.size <= MAX_FILE_MB * 1048576);
  if (files.length < picked.length) toast(`File di atas ${MAX_FILE_MB} MB dilewati.`, "error");
  if (!files.length) return;

  const d = state.draft;
  $("#file-btn")?.setAttribute("aria-disabled", "true");
  $("#file-btn").firstChild.textContent = "Mengunggah…";
  try {
    const data = collectForm();
    if (d.isNew) {
      if (!data.title) {
        toast("Isi judul dulu sebelum mengunggah file.", "error");
        $("[name=title]", el.dlg).focus();
        return;
      }
      // Simpan dulu supaya file punya "rumah" (folder berdasarkan id konten).
      const created = mergeItem(await state.store.create({ ...d.item, ...data }));
      d.item = structuredClone(created);
      d.isNew = false;
      $("#dlg-title").textContent = "Edit konten";
      $("#del-btn").hidden = false;
      render();
    } else {
      Object.assign(d.item, data);
    }
    for (const f of files) {
      const meta = await state.store.uploadFile(d.item, f);
      d.item.files = [...d.item.files, meta];
      mergeItem(await state.store.update(d.item.id, { files: d.item.files }));
    }
    toast(files.length > 1 ? `${files.length} file terunggah` : "File terunggah");
  } catch (err) {
    toast(errMsg(err), "error");
  } finally {
    repaintFiles();
  }
}

async function openFile(i) {
  const meta = state.draft.item.files[i];
  const tab = window.open("about:blank", "_blank");
  try {
    const url = await state.store.fileUrl(meta);
    if (tab) tab.location.href = url;
    else location.href = url;
  } catch (err) {
    tab?.close();
    toast(errMsg(err), "error");
  }
}

async function removeFile(i) {
  const d = state.draft;
  const meta = d.item.files[i];
  try {
    await state.store.removeFile(meta);
    d.item.files = d.item.files.filter((_, k) => k !== i);
    if (!d.isNew) mergeItem(await state.store.update(d.item.id, { files: d.item.files }));
    repaintFiles();
    render();
  } catch (err) {
    toast(errMsg(err), "error");
  }
}

// ---------------------------------------------------------------------------
// Event: halaman utama
// ---------------------------------------------------------------------------
el.view.addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]");
  if (act) {
    const a = act.dataset.act;
    if (a === "studio") {
      openStudio(act.closest("[data-id]").dataset.id);
    } else if (a === "advance") {
      const id = act.closest("[data-id]").dataset.id;
      moveItem(id, STAGES[stageIndex(byId(id).status) + 1].id);
    } else if (a === "add-day") {
      openDetail(null, { publish_date: act.dataset.date });
    } else if (a === "prev" || a === "next") {
      state.cursor = new Date(state.cursor.getFullYear(), state.cursor.getMonth() + (a === "next" ? 1 : -1), 1);
      render();
    } else if (a === "today") {
      const n = new Date();
      state.cursor = new Date(n.getFullYear(), n.getMonth(), 1);
      render();
    }
    return;
  }
  const row = e.target.closest("[data-id]");
  if (row) return openDetail(row.dataset.id);
  const day = e.target.closest(".day");
  if (day) openDetail(null, { publish_date: day.dataset.date });
});

el.view.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.target.closest("button")) return;
  const row = e.target.closest("[data-id]");
  if (row) openDetail(row.dataset.id);
});

// Geser kartu antar kolom
el.view.addEventListener("dragstart", (e) => {
  const card = e.target.closest?.(".card");
  if (!card) return;
  e.dataTransfer.setData("text/plain", card.dataset.id);
  e.dataTransfer.effectAllowed = "move";
  card.classList.add("dragging");
});
el.view.addEventListener("dragend", () => {
  $$(".dragging, .over", el.view).forEach((n) => n.classList.remove("dragging", "over"));
});
el.view.addEventListener("dragover", (e) => {
  const lane = e.target.closest?.(".lane-body");
  if (!lane) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  lane.classList.add("over");
});
el.view.addEventListener("dragleave", (e) => {
  const lane = e.target.closest?.(".lane-body");
  if (lane && !lane.contains(e.relatedTarget)) lane.classList.remove("over");
});
el.view.addEventListener("drop", (e) => {
  const lane = e.target.closest?.(".lane-body");
  if (!lane) return;
  e.preventDefault();
  const id = e.dataTransfer.getData("text/plain");
  $$(".over", el.view).forEach((n) => n.classList.remove("over"));
  if (id) moveItem(id, lane.dataset.drop);
});

el.view.addEventListener("click", (e) => {
  if (state.view === "suara") voiceLabClick(e, state.store, el.view);
});
el.view.addEventListener("input", (e) => {
  if (state.view === "suara") voiceLabInput(e, el.view);
});
el.view.addEventListener("change", (e) => {
  if (state.view === "suara") voiceLabInput(e, el.view);
});

$$(".tab").forEach((b) =>
  b.addEventListener("click", () => {
    state.view = b.dataset.view;
    if (state.view === "studio") state.studioId = null;
    pref("view", state.view);
    render();
    if (state.view === "sampah") loadTrash();
  }),
);

// ---- Sampah ----
function trashHTML(rows) {
  if (!rows.length) return `<section class="trash"><h2>Sampah</h2><p class="empty">Sampah kosong. Proyek yang dihapus akan muncul di sini.</p></section>`;
  return `<section class="trash"><h2>Sampah</h2>
    <p class="muted">Proyek di sampah bisa dipulihkan. Hapus permanen tidak bisa dibatalkan.</p>
    <ul class="trash-list">${rows.map((it) => `<li>
      <div><strong>${esc(it.title || "Tanpa judul")}</strong><small class="muted"> dihapus ${esc(new Date(it.deleted_at).toLocaleString("id-ID"))}</small></div>
      <div class="trash-acts">
        <button type="button" class="btn sm" data-trash="restore" data-id="${esc(it.id)}">Pulihkan</button>
        <button type="button" class="btn sm danger" data-trash="purge" data-id="${esc(it.id)}">Hapus permanen</button>
      </div></li>`).join("")}</ul></section>`;
}

async function loadTrash() {
  try {
    state.trash = (await state.store.listTrash()).map(normalize);
  } catch (err) {
    state.trash = [];
    toast(errMsg(err), "error");
  }
  render();
}

el.view.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-trash]");
  if (!b) return;
  const id = b.dataset.id;
  const item = state.trash.find((i) => i.id === id);
  if (!item) return;
  try {
    if (b.dataset.trash === "restore") {
      await state.store.restore(id);
      state.trash = state.trash.filter((i) => i.id !== id);
      await loadItems();
      toast("Proyek dipulihkan");
    } else if (b.dataset.trash === "purge") {
      if (!b.dataset.armed) {
        b.dataset.armed = "1";
        b.textContent = "Klik lagi untuk hapus permanen";
        setTimeout(() => { delete b.dataset.armed; b.textContent = "Hapus permanen"; }, 3000);
        return;
      }
      await state.store.remove(item);
      state.trash = state.trash.filter((i) => i.id !== id);
      toast("Dihapus permanen");
    }
    render();
  } catch (err) {
    toast(errMsg(err), "error");
  }
});

$("#capture-form").addEventListener("submit", addIdea);
$("#new-item").addEventListener("click", () => openDetail(null));
$("#q").addEventListener("input", (e) => {
  state.q = e.target.value;
  render();
});
$("#f-platform").addEventListener("change", (e) => {
  state.platform = e.target.value;
  render();
});
$("#logout").addEventListener("click", () => state.store.signOut());

// ---- Akun: nama tampilan, ganti username, ganti kata sandi ----
function displayName(user) {
  return user?.user_metadata?.username || (user?.email || "").split("@")[0] || "";
}

function accountMessage(text, ok = false) {
  const m = $("#acc-msg");
  m.textContent = text;
  m.classList.toggle("ok", ok);
}

$("#account-btn").addEventListener("click", async () => {
  const user = await state.store.getUser();
  $("#acc-email").textContent = user?.email ? `Email: ${user.email}` : "";
  $("#acc-user-form [name=username]").value = displayName(user);
  $("#acc-pass-form").reset();
  accountMessage("");
  $("#account-dlg").showModal();
});

$("#acc-logout").addEventListener("click", () => {
  $("#account-dlg").close();
  state.store.signOut();
});

$("#acc-user-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = String(new FormData(e.target).get("username") || "").trim();
  if (!USERNAME_RE.test(username)) return accountMessage("Username 3–30 karakter: huruf, angka, titik, atau garis bawah.");
  try {
    const user = await state.store.updateUsername(username);
    $("#user-name").textContent = displayName(user);
    accountMessage("Username sudah diganti.", true);
  } catch (err) {
    accountMessage(errMsg(err));
  }
});

$("#acc-pass-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const password = String(fd.get("password"));
  const confirm = String(fd.get("confirm"));
  if (password.length < 6) return accountMessage("Kata sandi minimal 6 karakter.");
  if (password !== confirm) return accountMessage("Ulangi kata sandi dengan sama persis.");
  try {
    await state.store.updatePassword(password);
    e.target.reset();
    accountMessage("Kata sandi sudah diganti.", true);
  } catch (err) {
    accountMessage(errMsg(err));
  }
});

// ---------------------------------------------------------------------------
// Event: dialog
// ---------------------------------------------------------------------------
el.dlg.addEventListener("submit", saveDetail);
el.dlg.addEventListener("close", () => {
  state.draft = null;
  el.dlg.innerHTML = "";
});
el.dlg.addEventListener("click", (e) => {
  if (e.target === el.dlg) return el.dlg.close(); // klik latar gelap
  if (e.target.closest("[data-dlg=close]")) return el.dlg.close();
  const act = e.target.closest("[data-act]");
  if (act) {
    const a = act.dataset.act;
    if (a === "delete") deleteDraft(act);
    else if (a === "file-open") openFile(Number(act.dataset.i));
    else if (a === "file-remove") removeFile(Number(act.dataset.i));
    return;
  }
  const ck = e.target.closest("[data-ck]");
  if (ck) {
    const list = state.draft.item.checklist;
    if (ck.dataset.ck === "add") {
      list.push({ t: "", done: false });
      repaintChecklist(list.length - 1);
    } else {
      list.splice(Number(ck.dataset.i), 1);
      repaintChecklist();
    }
  }
});
el.dlg.addEventListener("change", (e) => {
  if (e.target.matches(".ck-box")) {
    const list = state.draft.item.checklist;
    list[Number(e.target.dataset.i)].done = e.target.checked;
    e.target.closest(".ck-row").classList.toggle("done", e.target.checked);
    $("#ck-count").textContent = `${list.filter((c) => c.done).length}/${list.length}`;
  } else if (e.target.id === "file-input") {
    handleFiles(e.target);
  }
});
el.dlg.addEventListener("input", (e) => {
  if (e.target.matches(".ck-text")) state.draft.item.checklist[Number(e.target.dataset.i)].t = e.target.value;
});
el.dlg.addEventListener("keydown", (e) => {
  // Enter di kolom langkah = tambah langkah baru, bukan menyimpan formulir.
  if (e.key === "Enter" && e.target.matches(".ck-text")) {
    e.preventDefault();
    const list = state.draft.item.checklist;
    const at = Number(e.target.dataset.i) + 1;
    list.splice(at, 0, { t: "", done: false });
    repaintChecklist(at);
  }
});

initStudio({
  view: el.view, state, toast, errMsg, byId, mergeItem, openDetail,
  render: () => render(),
  get store() { return state.store; },
});

// ---------------------------------------------------------------------------
// Masuk / daftar (hanya saat Supabase tersambung)
// ---------------------------------------------------------------------------
function authMessage(text, ok = false) {
  const m = $("#auth-msg");
  m.textContent = text;
  m.classList.toggle("ok", ok);
}

function setAuthMode(mode) {
  state.authMode = mode; // "masuk" | "daftar" | "lupa"
  const signup = mode === "daftar";
  const forgot = mode === "lupa";
  $("#auth-title").textContent = signup ? "Buat akun" : forgot ? "Lupa kata sandi" : "Masuk";
  $("#auth-submit").textContent = signup ? "Daftar" : forgot ? "Kirim tautan reset" : "Masuk";
  $("#auth-switch-text").textContent = signup ? "Sudah punya akun?" : forgot ? "Ingat kata sandi?" : "Belum punya akun?";
  $("#auth-switch").textContent = signup || forgot ? "Masuk" : "Daftar";
  $("#auth-username-field").hidden = !signup;
  $("#auth-password-field").hidden = forgot;
  $("#auth-forgot-row").hidden = signup || forgot;
  $("#auth-form [name=password]").required = !forgot;
  $("#auth-form [name=username]").required = signup;
  $("#auth-form [name=password]").autocomplete = signup ? "new-password" : "current-password";
  authMessage("");
}

// Tampil/sembunyikan kata sandi (berlaku untuk form masuk dan form akun).
function bindPwToggle(btn) {
  btn.addEventListener("click", () => {
    const input = btn.closest(".pw-row").querySelector("input");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.textContent = show ? "Sembunyikan" : "Tampilkan";
    btn.setAttribute("aria-pressed", String(show));
  });
}
bindPwToggle($("#pw-toggle"));
document.querySelectorAll(".pw-toggle-acc").forEach(bindPwToggle);

$("#auth-forgot").addEventListener("click", () => setAuthMode("lupa"));

const USERNAME_RE = /^[a-zA-Z0-9_.]{3,30}$/;

$("#auth-switch").addEventListener("click", () => setAuthMode(state.authMode === "masuk" ? "daftar" : "masuk"));
$("#auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const email = String(fd.get("email")).trim();
  const password = String(fd.get("password"));
  const username = String(fd.get("username") || "").trim();
  const mode = state.authMode;
  if (!email) return authMessage("Isi email kamu.");
  if (mode === "lupa") {
    const btn = $("#auth-submit");
    btn.disabled = true;
    try {
      await state.store.requestReset(email);
      authMessage("Tautan reset sudah dikirim ke email kamu. Buka tautannya, lalu buat kata sandi baru.", true);
    } catch (err) {
      authMessage(errMsg(err));
    } finally {
      btn.disabled = false;
    }
    return;
  }
  if (password.length < 6) return authMessage("Kata sandi minimal 6 karakter.");
  if (mode === "daftar" && !USERNAME_RE.test(username)) {
    return authMessage("Username 3–30 karakter: huruf, angka, titik, atau garis bawah.");
  }
  const btn = $("#auth-submit");
  btn.disabled = true;
  authMessage("");
  try {
    if (mode === "masuk") {
      await state.store.signIn(email, password);
      await syncUser(await state.store.getUser());
    } else {
      const { needsConfirm } = await state.store.signUp(email, password, username);
      if (needsConfirm) {
        authMessage("Akun dibuat. Klik tautan konfirmasi di email kamu, lalu masuk.", true);
        setAuthMode("masuk");
        authMessage("Akun dibuat. Klik tautan konfirmasi di email kamu, lalu masuk.", true);
      } else {
        await syncUser(await state.store.getUser());
      }
    }
  } catch (err) {
    authMessage(errMsg(err));
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Mulai
// ---------------------------------------------------------------------------
async function loadItems() {
  state.loadError = "";
  try {
    state.items = (await state.store.list()).map(normalize);
  } catch (err) {
    state.items = [];
    state.loadError = "Data belum bisa dimuat. " + errMsg(err);
  }
  render();
}

async function enter(user) {
  state.user = user;
  el.boot.hidden = true;
  if (!user) {
    state.items = [];
    el.app.hidden = true;
    el.auth.hidden = false;
    $("#auth-form [name=email]").focus();
    return;
  }
  el.auth.hidden = true;
  el.app.hidden = false;
  const demo = state.store.mode === "demo";
  $("#mode-badge").hidden = !demo;
  $("#demo-note").hidden = !demo;
  $("#logout").hidden = demo;
  $("#account-btn").hidden = demo;
  $("#user-name").textContent = demo ? "" : displayName(user);
  await loadItems();
}

async function syncUser(user) {
  if ((user?.id ?? null) === (state.user?.id ?? null) && !el.boot.hidden === false && state.booted) return;
  await enter(user);
}

async function boot() {
  const platformOptions = optionsHTML(PLATFORMS, pref("platform") || "youtube");
  $("#capture-platform").innerHTML = platformOptions;
  $("#f-platform").innerHTML = `<option value="">Semua platform</option>` + optionsHTML(PLATFORMS, "");
  placeholder();

  try {
    state.store = await openStore();
  } catch (err) {
    el.boot.textContent = "Supabase gagal dimuat. Periksa koneksi internet dan nilai di js/config.js.";
    console.error(err);
    return;
  }
  state.store.onAuth((user) => {
    if (state.booted && (user?.id ?? null) !== (state.user?.id ?? null)) enter(user);
  });
  await enter(await state.store.getUser());
  state.booted = true;
}

boot();
