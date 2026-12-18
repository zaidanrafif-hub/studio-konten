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
// Mode dua pembicara: baris berformat "Nama: kalimat". Mengembalikan null jika formatnya tidak cocok.
function parseDialog(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const turns = [];
  const names = [];
  for (const l of lines) {
    const m = l.match(/^([^:]{1,20}):\s*(.+)$/);
    if (!m) return null;
    const name = m[1].trim();
    if (!names.includes(name)) names.push(name);
    turns.push({ name, text: m[2].trim() });
  }
  if (names.length !== 2) return null;
  return { names, lines: turns.map((t) => `${t.name}: ${t.text}`) };
}
async function geminiVoice(body, text, auth, speedNote) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return { status: 503, json: { error: "GEMINI_API_KEY belum diisi di Vercel.", code: "NO_GEMINI_KEY" } };
  const model = process.env.GEMINI_TTS_MODEL || "gemini-3.8-flash-lite-tts"; // mendukung Bahasa Indonesia
  const fallback = process.env.GEMINI_TTS_VOICE || "Kore";
  const voiceName = GEMINI_VOICES.has(body.geminiVoice) ? body.geminiVoice : fallback;
  const voiceName2 = GEMINI_VOICES.has(body.geminiVoice2) ? body.geminiVoice2 : voiceName === "Puck" ? "Kore" : "Puck";
  const styleText = cleanStyle(body.geminiStyle) || GEMINI_STYLES[body.style] || GEMINI_STYLES.netral;
  const tone = `${styleText}${speedNote}`;

  let prompt;
  let speechConfig;
  if (body.dialog) {
    const d = parseDialog(text);
    if (!d) return { status: 400, json: { error: "Mode dua pembicara: tulis setiap baris dengan format 'Nama: kalimat', dan pakai tepat dua nama berbeda.", code: "BAD_DIALOG" } };
    if (d.names[0] === d.names[1]) return { status: 400, json: { error: "Dua pembicara harus punya nama berbeda.", code: "BAD_DIALOG" } };
    prompt = `${tone}\n\n${d.lines.join("\n")}`;
    speechConfig = {
      multiSpeakerVoiceConfig: {
        speakerVoiceConfigs: [
          { speaker: d.names[0], voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
          { speaker: d.names[1], voiceConfig: { prebuiltVoiceConfig: { voiceName: voiceName2 } } },
        ],
      },
    };
  } else {
    prompt = `${tone}\n\n${text}`;
    speechConfig = { voiceConfig: { prebuiltVoiceConfig: { voiceName } } };
  }
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig },
    }),
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => "");
    return { status: 502, json: { error: `Gemini TTS gagal (${r.status}). ${detail.slice(0, 200)}` } };
  }
  const data = await r.json().catch(() => ({}));
  const part = data?.candidates?.[0]?.content?.parts?.find((x) => x.inlineData?.data);
  if (!part) return { status: 502, json: { error: "Gemini TTS tidak mengembalikan audio." } };
  // Permintaan biasa (unary) sudah mengembalikan WAV dengan header RIFF, jadi jangan dibungkus dua kali.
  const raw = Buffer.from(part.inlineData.data, "base64");
  const wav = raw.slice(0, 4).toString("ascii") === "RIFF" ? raw : pcmToWav(raw, 24000);
  const path = `${auth.user.id}/${body.contentId}/voice-${Date.now()}.wav`;
  const up = await sb(auth.token, `/storage/v1/object/konten-aset/${path}`, {
    method: "POST",
    headers: { "content-type": "audio/wav", "x-upsert": "false" },
    body: wav,
  });
  if (!up.ok) return { status: 502, json: { error: `Gagal menyimpan suara: ${(await up.text()).slice(0, 200)}` } };
  return { status: 200, json: { path, size: wav.length, provider: "gemini", voice: voiceName, voice2: body.dialog ? voiceName2 : undefined, dialog: !!body.dialog, model } };
}

module.exports = async function handler(req, res) {
  try {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const key = process.env.ELEVENLABS_API_KEY;
    if (body.provider !== "gemini" && !key) return send(res, 503, { error: "ELEVENLABS_API_KEY belum diisi di Vercel.", code: "NO_VOICE_KEY" });
    const text = String(body.text || "").trim();
    if (!text) return send(res, 400, { error: "Naskah kosong." });
    if (text.length > 4500) return send(res, 400, { error: "Naskah terlalu panjang untuk satu suara (maks 4500 karakter)." });
    if (!/^[0-9a-f-]{36}$/i.test(String(body.contentId || ""))) return send(res, 400, { error: "contentId tidak valid." });
    if (!(await underDailyLimit(auth.token))) return send(res, 429, { error: "Batas penggunaan harian tercapai.", code: "LIMIT" });
    const speedIn0 = Number(body.speed);
    const speed0 = Number.isFinite(speedIn0) ? Math.min(1.2, Math.max(0.7, speedIn0)) : 1;
    const speedNote = speed0 < 0.95 ? " Bicaralah sedikit lebih lambat." : speed0 > 1.05 ? " Bicaralah sedikit lebih cepat." : "";
    if (body.provider === "gemini") {
      const g = await geminiVoice(body, text, auth, speedNote);
      if (g.status === 200) await logRun(auth.token, { content_id: body.contentId, agent: "voice", ok: true, note: `gemini, ${text.length} karakter` });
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
