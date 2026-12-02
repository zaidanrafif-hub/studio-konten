// POST /api/visuals  { scenes: [{ n, query, seconds }] }  ->  { clips: [{ n, url, thumb, credit, page, duration }] }
// Mencari video stok vertikal gratis di Pexels untuk tiap adegan.
const { send, requireUser } = require("./_lib");

async function findClip(scene, key) {
  const q = String(scene.query || "").slice(0, 80);
  if (!q) return { n: scene.n, error: "Kata kunci kosong." };
  const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(q)}&orientation=portrait&size=medium&per_page=8`;
  const r = await fetch(url, { headers: { Authorization: key } });
  if (!r.ok) return { n: scene.n, error: `Pexels menjawab ${r.status}.` };
  const { videos = [] } = await r.json();
  const need = Number(scene.seconds) || 4;
  // Utamakan klip yang cukup panjang untuk adegannya.
  const best = videos.find((v) => v.duration >= need) || videos[0];
  if (!best) return { n: scene.n, error: `Tidak ada klip untuk "${q}".` };
  const files = (best.video_files || [])
    .filter((f) => f.file_type === "video/mp4" && f.height > f.width)
    .sort((a, b) => Math.abs(a.height - 1920) - Math.abs(b.height - 1920));
  const file = files[0] || best.video_files?.[0];
  if (!file) return { n: scene.n, error: "Klip tidak punya berkas video." };
  return { n: scene.n, url: file.link, thumb: best.image, credit: best.user?.name || "Pexels", page: best.url, duration: best.duration };
}

module.exports = async function handler(req, res) {
  try {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const key = process.env.PEXELS_API_KEY;
    if (!key) return send(res, 503, { error: "PEXELS_API_KEY belum diisi di Vercel.", code: "NO_PEXELS_KEY" });
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const scenes = (Array.isArray(body.scenes) ? body.scenes : []).slice(0, 20);
    const clips = await Promise.all(scenes.map((s) => findClip(s, key).catch((e) => ({ n: s.n, error: e.message }))));
    send(res, 200, { clips });
  } catch (err) {
    send(res, 500, { error: err.message || "Terjadi kesalahan di server." });
  }
};
