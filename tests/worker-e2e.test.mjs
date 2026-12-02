// Menjalankan worker/publish.mjs SUNGGUHAN (proses terpisah) terhadap server HTTP palsu yang meniru
// endpoint PostgREST + Storage Supabase yang dipakai. Membuktikan pengabelan worker -> mesin -> database.
// Bukan uji terhadap Supabase asli, dan memakai akun contoh (tidak ada posting ke platform mana pun).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const KEY = "KUNCI-SERVICE-UJI";

function fakeSupabase(video) {
  const past = new Date(Date.now() - 60_000).toISOString();
  const db = {
    job: { id: "job-1", user_id: "u1", content_id: "c1", account_id: "acc-1", platform: "instagram", status: "scheduled", step: "queued", step_state: {}, attempts: 0, max_attempts: 5,
      next_attempt_at: past, scheduled_at: past, created_at: past, idempotency_key: "k", locked_at: null, locked_by: null, pending_since: null, last_error: null, last_error_code: null,
      payload: { video_path: "u1/c1/v.mp4", caption: "Halo", hashtags: ["tes"], ai_disclosure: true } },
    account: { id: "acc-1", user_id: "u1", platform: "instagram", is_mock: true, status: "connected", capabilities: {}, token_expires_at: null, username: "contoh_instagram" },
    posts: [], attempts: [], logs: [], requests: [], badAuth: 0,
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
      db.requests.push(`${req.method} ${url.pathname}`);
      if (req.headers.apikey !== KEY || req.headers.authorization !== `Bearer ${KEY}`) db.badAuth++;
      const send = (code, json) => { res.writeHead(code, { "content-type": "application/json" }); res.end(json === undefined ? "" : JSON.stringify(json)); };
      const eq = (k) => (url.searchParams.get(k) || "").replace(/^eq\./, "");
      const p = url.pathname;
      const now = Date.now();
      const j = db.job;
      if (p === "/rest/v1/rpc/publishing_claim_job") {
        const ready = (j.status === "scheduled" && new Date(j.next_attempt_at) <= now) || (j.status === "processing" && !j.locked_at && new Date(j.next_attempt_at) <= now);
        if (!ready) return send(200, []);
        Object.assign(j, { status: "processing", locked_at: new Date().toISOString(), locked_by: body.p_worker });
        return send(200, [{ ...j }]);
      }
      if (p === "/rest/v1/publishing_attempts" && req.method === "POST") { const a = { id: db.attempts.length + 1, ...body }; db.attempts.push(a); return send(201, [a]); }
      if (p === "/rest/v1/publishing_attempts" && req.method === "PATCH") { Object.assign(db.attempts.find((a) => String(a.id) === eq("id")), body); return send(204); }
      if (p === "/rest/v1/publication_logs") { db.logs.push(body); return send(201); }
      if (p === "/rest/v1/published_posts" && req.method === "GET") return send(200, db.posts.filter((x) => x.job_id === eq("job_id")));
      if (p === "/rest/v1/published_posts" && req.method === "POST") { const i = db.posts.findIndex((x) => x.job_id === body.job_id); if (i >= 0) db.posts[i] = body; else db.posts.push(body); return send(201); }
      if (p === "/rest/v1/publishing_jobs" && req.method === "PATCH") { Object.assign(j, body); return send(204); }
      if (p === "/rest/v1/social_accounts" && req.method === "GET") return send(200, [db.account]);
      if (p === "/rest/v1/social_accounts" && req.method === "PATCH") return eq("id") ? (Object.assign(db.account, body), send(204)) : send(200, []);
      if (p === "/storage/v1/object/konten-aset/u1/c1/v.mp4") { res.writeHead(200, { "content-type": "video/mp4", "content-length": video.length }); return res.end(video); }
      send(404, { message: "tidak dikenal: " + p });
    });
  });
  return { server, db };
}

test("worker sungguhan: mengambil job, mengunduh video, memvalidasi, menunggu platform, lalu terbit", { skip: !haveFfmpeg && "ffmpeg tidak ada", timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "we-"));
  const f = join(dir, "v.mp4");
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=540x960:rate=30", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", f]);
  assert.equal(r.status, 0, String(r.stderr));
  const { server, db } = fakeSupabase(readFileSync(f));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const port = server.address().port;
  const child = spawn(process.execPath, [join(root, "worker/publish.mjs")], {
    env: { PATH: process.env.PATH, WORKER_SKIP_ENV_FILE: "1", SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: KEY },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  try {
    const t0 = Date.now();
    while (db.job.status !== "published" && Date.now() - t0 < 40_000) await new Promise((ok) => setTimeout(ok, 250));
    assert.equal(db.job.status, "published", out);
    assert.equal(db.job.step, "done");
    assert.equal(db.job.locked_at, null);
    assert.equal(db.posts.length, 1, "tepat satu postingan");
    assert.equal(db.posts[0].job_id, "job-1");
    assert.equal(db.posts[0].platform, "instagram");
    assert.ok(db.attempts.some((a) => a.outcome === "pending"), "sempat menunggu platform memproses");
    assert.ok(db.attempts.some((a) => a.outcome === "published"));
    assert.ok(db.logs.some((l) => /Terbit/.test(l.message)));
    assert.equal(db.badAuth, 0, "semua permintaan membawa kunci service_role di header");
    assert.ok(db.requests.filter((x) => x.endsWith("/v.mp4")).length === 1, "video diunduh sekali walau ada dua putaran: " + db.requests.join(","));
    assert.ok(!out.includes(KEY), "kunci tidak boleh tercetak di log worker");
  } finally {
    child.kill("SIGINT");
    await new Promise((ok) => child.on("close", ok));
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("worker tanpa konfigurasi berhenti dengan pesan yang jelas", () => {
  const r = spawnSync(process.execPath, [join(root, "worker/publish.mjs")], { env: { PATH: process.env.PATH, WORKER_SKIP_ENV_FILE: "1" }, encoding: "utf8", timeout: 15_000 });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY/);
});
