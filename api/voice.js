// POST /api/voice  { contentId, text, voiceId?, style?, speed? }  ->  { path, size }
// style: "netral" | "ekspresif" (nada lebih hidup) | "tenang". speed: 0.7-1.2.
// Membuat voice-over bahasa Indonesia lewat ElevenLabs lalu menyimpannya di bucket pribadi pengguna.
const { send, requireUser, sb, underDailyLimit, logRun } = require("./_lib");

module.exports = async function handler(req, res) {
  try {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const key = process.env.ELEVENLABS_API_KEY;
    if (!key) return send(res, 503, { error: "ELEVENLABS_API_KEY belum diisi di Vercel.", code: "NO_VOICE_KEY" });

    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const text = String(body.text || "").trim();
    if (!text) return send(res, 400, { error: "Naskah kosong." });
    if (text.length > 4500) return send(res, 400, { error: "Naskah terlalu panjang untuk satu suara (maks 4500 karakter)." });
    if (!/^[0-9a-f-]{36}$/i.test(String(body.contentId || ""))) return send(res, 400, { error: "contentId tidak valid." });
    const voice = String(body.voiceId || process.env.ELEVENLABS_VOICE_ID || "");
    if (!/^[A-Za-z0-9]{10,40}$/.test(voice)) return send(res, 400, { error: "Isi voice ID ElevenLabs (di kolom Suara atau ELEVENLABS_VOICE_ID di Vercel).", code: "NO_VOICE_ID" });
    const PRESET = {
      netral: { stability: 0.5, similarity_boost: 0.75, style: 0 },
      ekspresif: { stability: 0.3, similarity_boost: 0.75, style: 0.5 },
      tenang: { stability: 0.75, similarity_boost: 0.75, style: 0 },
    };
    const style = PRESET[body.style] ? body.style : "netral";
    const speedIn = Number(body.speed);
    const speed = Number.isFinite(speedIn) ? Math.min(1.2, Math.max(0.7, speedIn)) : 1;
    if (!(await underDailyLimit(auth.token))) return send(res, 429, { error: "Batas penggunaan harian tercapai.", code: "LIMIT" });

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
