// POST /api/voice  { contentId, text, voiceId?, style?, speed? }  ->  { path, size }
// style: "netral" | "ekspresif" (nada lebih hidup) | "tenang". speed: 0.7-1.2.
// Membuat voice-over bahasa Indonesia lewat ElevenLabs lalu menyimpannya di bucket pribadi pengguna.
const { send, requireUser, sb, underDailyLimit, logRun } = require("./_lib");


// PCM 16-bit mono dari Gemini -> WAV (supaya bisa diputar di browser dan diedit di CapCut).
function pcmToWav(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// Suara Gemini TTS. Nama model dan suara bisa diatur di Vercel (GEMINI_TTS_MODEL, GEMINI_TTS_VOICE).
// 30 suara bawaan sesuai dokumentasi Gemini TTS.
const GEMINI_VOICES = new Set(["Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar", "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat"]);
// Gaya bicara: arahan bahasa alami yang ditaruh di depan naskah.
const GEMINI_STYLES = {
  netral: "Bicaralah dengan jelas dan natural.",
  ceria: "Bicaralah dengan ceria dan ramah.",
  tenang: "Bicaralah dengan tenang dan santai.",
  serius: "Bicaralah dengan serius dan mantap, tanpa terlalu banyak emosi.",
  semangat: "Bicaralah dengan penuh semangat dan energi tinggi.",
  berbisik: "Bicaralah dengan suara pelan seperti berbisik.",
  dongeng: "Bicaralah seperti sedang mendongeng untuk anak-anak, hangat dan ekspresif.",
  berita: "Bicaralah seperti pembawa berita: jelas, formal, dan tegas.",
  ekspresif: "Bicaralah dengan nada yang hidup dan ekspresif.",
};
function cleanStyle(raw) {
  // Instruksi bebas dari pengguna: satu baris, maksimal 160 karakter.
  return String(raw || "").replace(/[\r\n]+/g, " ").trim().slice(0, 160);
}
// Cari data audio base64 pertama dalam respons Interactions API (bentuknya bisa berlapis).
function findAudioData(obj, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 8) return null;
  if (obj.inlineData?.data) return obj.inlineData.data;
  if (typeof obj.data === "string" && obj.data.length > 100) return obj.data;
  for (const v of Object.values(obj)) {
    const f = findAudioData(v, depth + 1);
    if (f) return f;
  }
  return null;
}
function toWav(raw) {
  // Sudah berheader RIFF: pakai apa adanya. Kalau PCM mentah: bungkus sebagai WAV 24 kHz.
  return raw.slice(0, 4).toString("ascii") === "RIFF" ? raw : pcmToWav(raw, 24000);
}
const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const styleFromPreset = (s) => (s && s !== "netral" ? GEMINI_STYLES[s] || "" : "");
const SCENE_GAP = Buffer.alloc(24000 * 2 * 0.6); // jeda diam 0,6 detik antaradegan, supaya potongan adegan tetap terdeteksi

// Satu permintaan TTS. Gaya dicoba lewat Interactions (speech_metadata.style); kalau gagal, pakai jalur biasa tanpa gaya.
// Mengembalikan { wav, styleApplied } atau { error }.
async function synthesize(key, model, voiceName, text, styleText) {
  if (styleText) {
    const ri = await fetch(INTERACTIONS_URL, {
      method: "POST",
      headers: { "x-goog-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        input: [{ type: "user_input", content: [{ type: "text", text, annotations: [{ type: "speech_metadata", style: styleText }] }] }],
        response_format: { type: "audio" },
        generation_config: { speech_config: [{ voice: voiceName }] },
      }),
    }).catch(() => null);
    if (ri && ri.ok) {
      const di = await ri.json().catch(() => ({}));
      const b64 = findAudioData(di);
      if (b64) return { wav: toWav(Buffer.from(b64, "base64")), styleApplied: true };
    }
  }
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } } },
    }),
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => "");
    return { error: { status: 502, json: { error: `Gemini TTS gagal (${r.status}). ${detail.slice(0, 200)}` } } };
  }
  const data = await r.json().catch(() => ({}));
  const part = data?.candidates?.[0]?.content?.parts?.find((x) => x.inlineData?.data);
  if (!part) return { error: { status: 502, json: { error: "Gemini TTS tidak mengembalikan audio." } } };
  return { wav: toWav(Buffer.from(part.inlineData.data, "base64")), styleApplied: false };
}

// Data PCM dari sebuah WAV (lewati header).
function pcmOf(wav) {
  const i = wav.indexOf("data");
  return wav.slice(0, 4).toString("ascii") === "RIFF" && i >= 0 ? wav.slice(i + 8) : wav;
}

async function uploadVoice(auth, contentId, wav) {
  const path = `${auth.user.id}/${contentId}/voice-${Date.now()}.wav`;
  const up = await sb(auth.token, `/storage/v1/object/konten-aset/${path}`, {
    method: "POST",
    headers: { "content-type": "audio/wav", "x-upsert": "false" },
    body: wav,
  });
  if (!up.ok) return { error: { status: 502, json: { error: `Gagal menyimpan suara: ${(await up.text()).slice(0, 200)}` } } };
  return { path };
}

async function geminiVoice(body, text, auth, preview = false) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return { status: 503, json: { error: "GEMINI_API_KEY belum diisi di Vercel.", code: "NO_GEMINI_KEY" } };
  const model = process.env.GEMINI_TTS_MODEL || "gemini-3.8-flash-lite-tts"; // mendukung Bahasa Indonesia
  const voiceName = GEMINI_VOICES.has(body.geminiVoice) ? body.geminiVoice : process.env.GEMINI_TTS_VOICE || "Kore";
  // Teks dikirim apa adanya; gaya bicara dikirim sebagai field terpisah supaya tidak ikut dibacakan.
  const s = await synthesize(key, model, voiceName, text, cleanStyle(body.geminiStyle) || styleFromPreset(body.style));
  if (s.error) return s.error;
  if (preview) return { status: 200, json: { wavBase64: s.wav.toString("base64"), size: s.wav.length, provider: "gemini", voice: voiceName, model, styleApplied: s.styleApplied } };
  const up = await uploadVoice(auth, body.contentId, s.wav);
  if (up.error) return up.error;
  return { status: 200, json: { path: up.path, size: s.wav.length, provider: "gemini", voice: voiceName, model, styleApplied: s.styleApplied } };
}

// Mode per adegan: tiap adegan dibuat dengan gaya sendiri, lalu digabung menjadi satu file dengan jeda di antaranya.
async function geminiScenes(body, auth) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return { status: 503, json: { error: "GEMINI_API_KEY belum diisi di Vercel.", code: "NO_GEMINI_KEY" } };
  const model = process.env.GEMINI_TTS_MODEL || "gemini-3.8-flash-lite-tts";
  const voiceName = GEMINI_VOICES.has(body.geminiVoice) ? body.geminiVoice : process.env.GEMINI_TTS_VOICE || "Kore";
  const items = body.scenes
    .slice(0, 16)
    .map((x) => ({ text: String(x?.text || "").replace(/\s+/g, " ").trim().slice(0, 1500), style: cleanStyle(x?.geminiStyle) || styleFromPreset(x?.style) }))
    .filter((x) => x.text);
  if (!items.length) return { status: 400, json: { error: "Tidak ada adegan yang punya naskah." } };
  const results = [];
  for (let i = 0; i < items.length; i += 3) {
    const part = await Promise.all(items.slice(i, i + 3).map((x) => synthesize(key, model, voiceName, x.text, x.style)));
    results.push(...part);
  }
  const failed = results.find((x) => x.error);
  if (failed) return failed.error;
  const pcm = Buffer.concat(results.flatMap((x, k) => (k ? [SCENE_GAP, pcmOf(x.wav)] : [pcmOf(x.wav)])));
  const wav = pcmToWav(pcm, 24000);
  const up = await uploadVoice(auth, body.contentId, wav);
  if (up.error) return up.error;
  return { status: 200, json: { path: up.path, size: wav.length, provider: "gemini", voice: voiceName, model, styleApplied: results.map((x) => x.styleApplied), scenes: results.length } };
}

// Analisis waktu kata: Gemini mendengarkan audio dan menebak detik tiap kata. Hasilnya diperiksa sebelum dipakai.
async function alignWords(body) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return { status: 503, json: { error: "GEMINI_API_KEY belum diisi di Vercel.", code: "NO_GEMINI_KEY" } };
  const words = Array.isArray(body.words) ? body.words.map((w) => String(w).slice(0, 40)) : [];
  if (!words.length || words.length > 1200) return { status: 400, json: { error: "Jumlah kata tidak valid." } };
  const audio = String(body.audioBase64 || "");
  if (!audio || audio.length > 4000000) return { status: 400, json: { error: "Audio kosong atau terlalu panjang untuk dianalisis (maks sekitar 170 detik)." } };
  const dur = Number(body.duration) || 0;
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const prompt = `Dengarkan audio narasi bahasa Indonesia ini. Naskahnya berisi ${words.length} kata berurutan: ${JSON.stringify(words)}. Untuk setiap kata, tentukan detik saat kata itu mulai diucapkan. Jawab hanya dengan JSON {"t": [...]} berisi tepat ${words.length} angka, urut naik, dalam rentang 0 sampai ${dur ? dur.toFixed(1) : "durasi audio"}.`;
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ inlineData: { mimeType: "audio/wav", data: audio } }, { text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0 },
    }),
  }).catch(() => null);
  if (!r || !r.ok) return { status: 502, json: { error: `Analisis kata gagal (${r ? r.status : "jaringan"}).` } };
  const data = await r.json().catch(() => ({}));
  const txt = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  let parsed = null;
  try { parsed = JSON.parse(txt); } catch { parsed = null; }
  const t = parsed?.t;
  if (!Array.isArray(t) || t.length !== words.length) return { status: 502, json: { error: "Jumlah kata dari AI tidak cocok dengan naskah. Sinkron memakai cara biasa." } };
  const times = t.map(Number);
  let prev = -1;
  for (const x of times) {
    if (!Number.isFinite(x) || x < prev || x < 0 || (dur && x > dur + 0.5)) return { status: 502, json: { error: "Waktu kata dari AI tidak masuk akal. Sinkron memakai cara biasa." } };
    prev = x;
  }
  return { status: 200, json: { times } };
}

module.exports = async function handler(req, res) {
  try {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    if (body.provider === "gemini" && Array.isArray(body.scenes) && body.scenes.length && body.preview !== true) {
      if (!/^[0-9a-f-]{36}$/i.test(String(body.contentId || ""))) return send(res, 400, { error: "contentId tidak valid." });
      if (!(await underDailyLimit(auth.token))) return send(res, 429, { error: "Batas penggunaan harian tercapai.", code: "LIMIT" });
      const g = await geminiScenes(body, auth);
      if (g.status === 200) await logRun(auth.token, { content_id: body.contentId, agent: "voice", ok: true, note: `gemini per adegan, ${g.json.scenes} adegan` });
      return send(res, g.status, g.json);
    }
    if (body.align === true) {
      if (!(await underDailyLimit(auth.token))) return send(res, 429, { error: "Batas penggunaan harian tercapai.", code: "LIMIT" });
      const g = await alignWords(body);
      return send(res, g.status, g.json);
    }
    const key = process.env.ELEVENLABS_API_KEY;
    if (body.provider !== "gemini" && !key) return send(res, 503, { error: "ELEVENLABS_API_KEY belum diisi di Vercel.", code: "NO_VOICE_KEY" });
    const text = String(body.text || "").trim();
    if (!text) return send(res, 400, { error: "Naskah kosong." });
    if (text.length > 4500) return send(res, 400, { error: "Naskah terlalu panjang untuk satu suara (maks 4500 karakter)." });
    const preview = body.preview === true;
    if (preview && body.provider !== "gemini") return send(res, 400, { error: "Pratinjau hanya tersedia untuk Gemini TTS." });
    if (!preview && !/^[0-9a-f-]{36}$/i.test(String(body.contentId || ""))) return send(res, 400, { error: "contentId tidak valid." });
    if (!(await underDailyLimit(auth.token))) return send(res, 429, { error: "Batas penggunaan harian tercapai.", code: "LIMIT" });
    const speedIn0 = Number(body.speed);
    const speed0 = Number.isFinite(speedIn0) ? Math.min(1.2, Math.max(0.7, speedIn0)) : 1;
    const speedNote = speed0 < 0.95 ? " Bicaralah sedikit lebih lambat." : speed0 > 1.05 ? " Bicaralah sedikit lebih cepat." : "";
    if (body.provider === "gemini") {
      const g = await geminiVoice(body, text, auth, preview);
      if (g.status === 200 && !preview) await logRun(auth.token, { content_id: body.contentId, agent: "voice", ok: true, note: `gemini, ${text.length} karakter` });
      return send(res, g.status, g.json);
    }
    const voice = String(body.voiceId || process.env.ELEVENLABS_VOICE_ID || "");
    if (body.provider !== "gemini" && !/^[A-Za-z0-9]{10,40}$/.test(voice)) return send(res, 400, { error: "Isi voice ID ElevenLabs (di kolom Suara atau ELEVENLABS_VOICE_ID di Vercel).", code: "NO_VOICE_ID" });
    const PRESET = {
      netral: { stability: 0.5, similarity_boost: 0.75, style: 0 },
      ekspresif: { stability: 0.3, similarity_boost: 0.75, style: 0.5 },
      tenang: { stability: 0.75, similarity_boost: 0.75, style: 0 },
    };
    const style = PRESET[body.style] ? body.style : "netral";
    const speedIn = Number(body.speed);
    const speed = Number.isFinite(speedIn) ? Math.min(1.2, Math.max(0.7, speedIn)) : 1;
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: "eleven_multilingual_v2", voice_settings: { ...PRESET[style], speed, use_speaker_boost: true } }),
    });
    if (!r.ok) {
      const detail = await r.text().catch(() => "");
      return send(res, 502, { error: `ElevenLabs gagal (${r.status}). ${detail.slice(0, 200)}` });
    }
    const audio = Buffer.from(await r.arrayBuffer());

    const path = `${auth.user.id}/${body.contentId}/voice-${Date.now()}.mp3`;
    const up = await sb(auth.token, `/storage/v1/object/konten-aset/${path}`, {
      method: "POST",
      headers: { "content-type": "audio/mpeg", "x-upsert": "false" },
      body: audio,
    });
    if (!up.ok) return send(res, 502, { error: `Gagal menyimpan suara: ${(await up.text()).slice(0, 200)}` });

    await logRun(auth.token, { content_id: body.contentId, agent: "voice", ok: true, note: `${text.length} karakter, gaya ${style}, kecepatan ${speed}` });
    send(res, 200, { path, size: audio.length });
  } catch (err) {
    send(res, 500, { error: err.message || "Terjadi kesalahan di server." });
  }
};
