// POST /api/agent  { agent, contentId, ...konteks }  ->  { result, sources? }
const { send, requireUser, underDailyLimit, logRun, claude, parseJson } = require("./_lib");
const { AGENTS } = require("./_agents");

const isUuid = (s) => /^[0-9a-f-]{36}$/i.test(String(s || ""));

module.exports = async function handler(req, res) {
  try {
    const auth = await requireUser(req, res);
    if (!auth) return;

    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const def = AGENTS[body.agent];
    if (!def) return send(res, 400, { error: "Agen tidak dikenal." });

    // Batasi ukuran konteks supaya biaya terkendali.
    const ctx = {
      brief: body.brief,
      idea: body.idea,
      hook: body.hook,
      research: body.research && { summary: body.research.summary, sources: (body.research.sources || []).slice(0, 8) },
      script: String(body.script || "").slice(0, 8000),
      metrics: Array.isArray(body.metrics) ? body.metrics.slice(-30) : [],
      instruction: String(body.instruction || "").slice(0, 1500),
      today: new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" }),
    };
    if (body.agent === "storyboard" && !ctx.script.trim()) return send(res, 400, { error: "Naskah masih kosong." });

    if (!(await underDailyLimit(auth.token))) {
      return send(res, 429, { error: "Batas penggunaan agen hari ini tercapai. Coba lagi besok atau naikkan DAILY_AGENT_LIMIT.", code: "LIMIT" });
    }

    let out;
    try {
      out = await claude({ system: def.system, user: def.build(ctx), tools: def.tools, maxTokens: def.maxTokens });
    } catch (err) {
      if (err.code === "NO_AI_KEY") return send(res, 503, { error: err.message, code: "NO_AI_KEY" });
      throw err;
    }

    let result;
    try {
      result = parseJson(out.text);
    } catch (err) {
      await logRun(auth.token, { content_id: isUuid(body.contentId) ? body.contentId : null, agent: body.agent, ok: false, note: err.message });
      return send(res, 502, { error: err.message });
    }

    // Sumber: buang tautan yang tidak benar-benar ditemukan oleh pencarian web.
    if (Array.isArray(result.sources)) {
      result.sources = result.sources.filter((s) => s && out.found.has(s.url)).map((s) => ({ title: s.title || out.found.get(s.url), url: s.url }));
      if (!result.sources.length) result.sources = [...out.found].slice(0, 6).map(([url, title]) => ({ title, url }));
    }

    await logRun(auth.token, {
      content_id: isUuid(body.contentId) ? body.contentId : null,
      agent: body.agent,
      ok: true,
      input_tokens: out.usage.input_tokens || 0,
      output_tokens: out.usage.output_tokens || 0,
    });
    send(res, 200, { result });
  } catch (err) {
    send(res, 500, { error: err.message || "Terjadi kesalahan di server." });
  }
};
