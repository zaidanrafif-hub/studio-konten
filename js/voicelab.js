// Studio suara: tempel naskah, pilih suara dan gaya, dengarkan, lalu unduh.
// Hasilnya tidak disimpan ke proyek, jadi bisa dicoba berkali-kali.
import { esc } from "./model.js";
import { previewVoice } from "./agents.js";

const MAX_CHARS = 4500;
const VOICES = ["Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar", "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat"];
const STYLES = [["netral", "Netral"], ["ceria", "Ceria"], ["tenang", "Tenang"], ["serius", "Serius"], ["semangat", "Semangat"], ["berbisik", "Berbisik"], ["dongeng", "Mendongeng"], ["berita", "Pembawa berita"]];

const lab = { text: "", voice: "Kore", style: "netral", custom: "", speed: "1", busy: false, error: "", note: "", url: "", fileName: "", size: 0 };

const sel = (items, cur) => items.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(cur) ? " selected" : ""}>${esc(l)}</option>`).join("");
const words = (t) => t.trim().split(/\s+/).filter(Boolean).length;

function resultHTML() {
  if (lab.busy) return `<p class="st-note" role="status">Membuat suara… (bisa memakan waktu beberapa detik)</p>`;
  if (lab.error) return `<p class="st-error" role="alert">${esc(lab.error)}</p>`;
  if (!lab.url) return `<p class="st-note">Hasil akan muncul di sini. Naskah tidak disimpan ke proyek mana pun.</p>`;
  return `<audio controls preload="metadata" src="${esc(lab.url)}" style="width:100%"></audio>
    <p class="st-note">${esc(lab.note)}</p>
    <a class="btn sm" href="${esc(lab.url)}" download="${esc(lab.fileName)}">Unduh WAV</a>`;
}

function paintLive(root) {
  const len = lab.text.length;
  const counter = root.querySelector("[data-vl-count]");
  if (counter) counter.textContent = `${len}/${MAX_CHARS} karakter · sekitar ${Math.max(1, Math.round(words(lab.text) / 2.4))} detik`;
  const btn = root.querySelector('[data-vl="generate"]');
  if (btn) btn.disabled = lab.busy || !lab.text.trim() || len > MAX_CHARS;
  const res = root.querySelector("[data-vl-result]");
  if (res) res.innerHTML = resultHTML();
}

export function voiceLabHTML() {
  return `<section class="voicelab" id="voicelab">
    <h2>Studio suara</h2>
    <p class="muted">Tempel naskahmu, pilih suara dan gaya, lalu buat. Hasilnya tidak masuk ke proyek, jadi bebas dicoba berkali-kali.</p>
    <div class="vl-grid">
      <div>
        <label class="field"><span>Naskah</span>
          <textarea data-vl="text" rows="12" placeholder="Tempel naskah di sini…">${esc(lab.text)}</textarea>
        </label>
        <p class="st-note" data-vl-count></p>
      </div>
      <div>
        <label class="field"><span>Suara</span><select data-vl="voice">${sel(VOICES.map((v) => [v, v]), lab.voice)}</select></label>
        <p class="st-note">Gaya bicara sementara tidak diterapkan, supaya suara tetap sama dengan naskah.</p>
        <label class="field"><span>Gaya bicara</span><select data-vl="style">${sel(STYLES, lab.style)}</select></label>
        <label class="field"><span>Instruksi gaya sendiri (opsional)</span><input type="text" data-vl="custom" maxlength="160" value="${esc(lab.custom)}" placeholder="Contoh: bicara seperti guru yang sabar"></label>
        <label class="field"><span>Kecepatan</span><select data-vl="speed">${sel([["0.9", "Lambat (0.9x)"], ["1", "Normal (1x)"], ["1.1", "Cepat (1.1x)"]], lab.speed)}</select></label>
        <button type="button" class="btn primary" data-vl="generate">Buat suara</button>
      </div>
    </div>
    <div class="vl-result" data-vl-result>${resultHTML()}</div>
  </section>`;
}

// Dipanggil setelah render agar jumlah karakter dan tombol sesuai keadaan.
export function voiceLabMounted(root) {
  if (root) paintLive(root);
}

export function voiceLabInput(e, root) {
  const f = e.target.dataset?.vl;
  if (!f) return;
  if (f === "text") lab.text = e.target.value;
  if (f === "voice") lab.voice = e.target.value;
  if (f === "style") lab.style = e.target.value;
  if (f === "custom") lab.custom = e.target.value;
  if (f === "speed") lab.speed = e.target.value;
  if (root) paintLive(root);
}

export async function voiceLabClick(e, store, root) {
  const btn = e.target.closest?.('[data-vl="generate"]');
  if (!btn || lab.busy) return;
  const text = lab.text.trim();
  if (!text) return;
  if (text.length > MAX_CHARS) {
    lab.error = `Naskah terlalu panjang (maks ${MAX_CHARS} karakter).`;
    if (root) paintLive(root);
    return;
  }
  lab.busy = true;
  lab.error = "";
  if (root) paintLive(root);
  try {
    const r = await previewVoice(store, { text, geminiVoice: lab.voice, style: lab.style, geminiStyle: lab.custom.trim(), speed: Number(lab.speed) || 1 });
    if (r.unavailable) {
      lab.error = r.unavailable;
    } else {
      const bytes = Uint8Array.from(atob(r.wav), (c) => c.charCodeAt(0));
      if (lab.url) URL.revokeObjectURL(lab.url);
      lab.url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
      lab.fileName = `suara-${r.voice || lab.voice}.wav`;
      lab.size = bytes.length;
      lab.note = `Suara ${r.voice || lab.voice} · ${(bytes.length / 1048576).toFixed(2)} MB · ${words(text)} kata`;
    }
  } catch (err) {
    lab.error = err?.message || "Pratinjau gagal.";
  } finally {
    lab.busy = false;
    if (root) paintLive(root);
  }
}
