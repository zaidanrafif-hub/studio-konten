// Fungsi bersama untuk semua endpoint /api. File berawalan "_" tidak menjadi endpoint.
// Semua kunci rahasia dibaca dari Environment Variables Vercel, tidak pernah dikirim ke browser.

const SB_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SB_KEY = process.env.SUPABASE_ANON_KEY || "";

function send(res, status, body) {
  res.status(status).setHeader("Cache-Control", "no-store").json(body);
}

// Hanya pengguna yang sudah masuk yang boleh memakai API (mencegah kunci AI disalahgunakan).
async function requireUser(req, res) {
  if (req.method !== "POST") {
    send(res, 405, { error: "Gunakan metode POST." });
    return null;
  }
  if (!SB_URL || !SB_KEY) {
    send(res, 500, { error: "SUPABASE_URL dan SUPABASE_ANON_KEY belum diisi di Environment Variables Vercel.", code: "NO_SUPABASE" });
    return null;
  }
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) {
    send(res, 401, { error: "Belum masuk." });
    return null;
  }
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${token}` } });
  if (!r.ok) {
    send(res, 401, { error: "Sesi tidak valid. Masuk lagi." });
    return null;
  }
  return { user: await r.json(), token };
}

// Panggil REST Supabase sebagai pengguna (RLS tetap berlaku).
function sb(token, path, init = {}) {
  return fetch(`${SB_URL}${path}`, {
    ...init,
    headers: { apikey: SB_KEY, Authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
}

// Batas pemakaian harian per pengguna, supaya biaya tidak melonjak tanpa sengaja.
async function underDailyLimit(token) {
  const limit = Number(process.env.DAILY_AGENT_LIMIT || 80);
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  const r = await sb(token, `/rest/v1/agent_runs?select=id&created_at=gte.${since.toISOString()}`, {
    headers: { Prefer: "count=exact", Range: "0-0" },
  });
  const total = Number((r.headers.get("content-range") || "").split("/")[1]);
  return Number.isFinite(total) ? total < limit : true;
}

async function logRun(token, row) {
  try {
    await sb(token, "/rest/v1/agent_runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(row),
    });
  } catch {
    /* log gagal tidak boleh menggagalkan hasil */
  }
}

// ---- Anthropic ----------------------------------------------------------------
async function claude({ system, user, tools, maxTokens = 4000 }) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    const e = new Error("ANTHROPIC_API_KEY belum diisi di Vercel.");
    e.code = "NO_AI_KEY";
    throw e;
  }
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content: user }],
      ...(tools ? { tools } : {}),
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message || `AI menjawab dengan status ${r.status}.`);
  const blocks = j.content || [];
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  // Tautan yang benar-benar ditemukan oleh pencarian web (untuk menyaring sumber karangan).
  const found = new Map();
  for (const b of blocks) {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
      for (const x of b.content) if (x.url) found.set(x.url, x.title || x.url);
    }
  }
  return { text, found, usage: j.usage || {} };
}

function parseJson(text) {
  const cleaned = String(text).replace(/```(?:json)?/gi, "");
  const a = cleaned.indexOf("{");
  const b = cleaned.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("Jawaban AI bukan JSON. Coba jalankan lagi.");
  return JSON.parse(cleaned.slice(a, b + 1));
}

module.exports = { SB_URL, SB_KEY, send, requireUser, sb, underDailyLimit, logRun, claude, parseJson };
