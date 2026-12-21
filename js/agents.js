// Klien untuk endpoint /api. Di mode demo atau saat kunci belum diisi, jatuh ke agen contoh.
import { mockAgent } from "./mock-agents.js";

async function post(store, path, body) {
  const token = await store.accessToken();
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  let json = {};
  try {
    json = await r.json();
  } catch {
    /* bukan JSON */
  }
  return { status: r.status, ok: r.ok, json };
}

export async function callAgent(store, agent, payload) {
  if (store.mode === "demo") {
    return { result: await mockAgent(agent, payload), mock: true, reason: "Mode demo: memakai contoh otomatis." };
  }
  const res = await post(store, "/api/agent", { agent, ...payload });
  if (res.ok) return { result: res.json.result, mock: false };
  if (res.json.code === "NO_AI_KEY") {
    return { result: await mockAgent(agent, payload), mock: true, reason: "Kunci AI belum diisi di Vercel (GEMINI_API_KEY atau ANTHROPIC_API_KEY), jadi memakai contoh otomatis." };
  }
  if (res.status === 404) {
    return { result: await mockAgent(agent, payload), mock: true, reason: "Endpoint /api belum aktif (jalankan lewat Vercel atau `vercel dev`), jadi memakai contoh otomatis." };
  }
  throw new Error(res.json.error || `Agen gagal (${res.status}).`);
}

// Kembalikan { unavailable: "alasan" } bila fiturnya belum bisa dipakai, supaya UI menjelaskan, bukan error.
export async function callVisuals(store, scenes) {
  if (store.mode === "demo") return { unavailable: "Pencarian video stok butuh Supabase dan PEXELS_API_KEY di Vercel." };
  const res = await post(store, "/api/visuals", { scenes });
  if (res.ok) return { clips: res.json.clips };
  if (res.json.code === "NO_PEXELS_KEY") return { unavailable: "PEXELS_API_KEY belum diisi di Vercel." };
  if (res.status === 404) return { unavailable: "Endpoint /api belum aktif (jalankan lewat Vercel)." };
  throw new Error(res.json.error || `Pencarian visual gagal (${res.status}).`);
}

export async function callVoice(store, payload) {
  if (store.mode === "demo") return { unavailable: "Suara butuh Supabase dan ELEVENLABS_API_KEY di Vercel." };
  const { contentId, text, voiceId, style, speed, provider, geminiVoice, geminiStyle, scenes } = payload;
  const res = await post(store, "/api/voice", { contentId, text, voiceId, style, speed, provider, geminiVoice, geminiStyle, scenes });
  if (res.ok) return { voice: res.json };
  if (res.json.code === "NO_VOICE_KEY") return { unavailable: "ELEVENLABS_API_KEY belum diisi di Vercel." };
  if (res.json.code === "NO_GEMINI_KEY") return { unavailable: "GEMINI_API_KEY belum diisi di Vercel." };
  if (res.status === 404) return { unavailable: "Endpoint /api belum aktif (jalankan lewat Vercel)." };
  throw new Error(res.json.error || `Pembuatan suara gagal (${res.status}).`);
}

// Pratinjau suara (Studio suara): audio dikembalikan langsung, tidak disimpan ke proyek.
// Minta waktu tiap kata dari AI. Mengembalikan { times } atau { unavailable }.
export async function alignVoice(store, { words, audioBase64, duration }) {
  if (store.mode === "demo") return { unavailable: "Sinkron kata AI butuh Supabase dan GEMINI_API_KEY di Vercel." };
  const res = await post(store, "/api/voice", { align: true, words, audioBase64, duration });
  if (res.ok) return { times: res.json.times };
  if (res.json.code === "NO_GEMINI_KEY") return { unavailable: "GEMINI_API_KEY belum diisi di Vercel." };
  if (res.status === 404) return { unavailable: "Endpoint /api belum aktif (jalankan lewat Vercel)." };
  throw new Error(res.json.error || `Analisis kata gagal (${res.status}).`);
}

export async function previewVoice(store, payload) {
  if (store.mode === "demo") return { unavailable: "Studio suara butuh Supabase dan GEMINI_API_KEY di Vercel." };
  const { text, geminiVoice, style, geminiStyle, speed } = payload;
  const res = await post(store, "/api/voice", { preview: true, provider: "gemini", text, geminiVoice, style, geminiStyle, speed });
  if (res.ok) return { wav: res.json.wavBase64, voice: res.json.voice, size: res.json.size, styleApplied: res.json.styleApplied === true };
  if (res.json.code === "NO_GEMINI_KEY") return { unavailable: "GEMINI_API_KEY belum diisi di Vercel." };
  if (res.status === 404) return { unavailable: "Endpoint /api belum aktif (jalankan lewat Vercel)." };
  throw new Error(res.json.error || `Pratinjau gagal (${res.status}).`);
}
