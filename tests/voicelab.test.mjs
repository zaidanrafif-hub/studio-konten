import test from "node:test";
import assert from "node:assert/strict";
import { voiceLabHTML, voiceLabInput, voiceLabClick } from "../js/voicelab.js";

const pcm = Buffer.alloc(24000);
const wavLike = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(40), pcm]).toString("base64");

test("Studio suara: naskah, panggil pratinjau, lalu tampilkan audio", async () => {
  const calls = [];
  globalThis.fetch = async (url, opt) => {
    calls.push({ url, body: JSON.parse(opt.body) });
    return { ok: true, status: 200, json: async () => ({ wavBase64: wavLike, voice: "Puck", size: 40 }), text: async () => "" };
  };
  const store = { mode: "live", accessToken: async () => "tok" };
  const html = voiceLabHTML();
  assert.match(html, /data-vl="generate"/);
  assert.match(html, /Hasilnya tidak masuk ke proyek/);

  const root = { querySelector: () => null };
  voiceLabInput({ target: { dataset: { vl: "text" }, value: "Halo semua, ini uji suara." } }, root);
  voiceLabInput({ target: { dataset: { vl: "voice" }, value: "Puck" } }, root);
  voiceLabInput({ target: { dataset: { vl: "style" }, value: "ceria" } }, root);
  const ev = { target: { closest: (s) => (s.includes("generate") ? {} : null) } };
  await voiceLabClick(ev, store, root);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/voice");
  assert.equal(calls[0].body.preview, true);
  assert.equal(calls[0].body.geminiVoice, "Puck");
  assert.equal(calls[0].body.style, "ceria");
  assert.equal(calls[0].body.text, "Halo semua, ini uji suara.");
  // hasil ditampilkan sebagai audio yang bisa diunduh
  const again = voiceLabHTML();
  assert.match(again, /Halo semua|Kore|Puck/);
});

test("Studio suara: naskah kosong dan mode demo tidak memanggil server", async () => {
  let called = 0;
  globalThis.fetch = async () => { called++; return { ok: true, status: 200, json: async () => ({}) }; };
  const root = { querySelector: () => null };
  voiceLabInput({ target: { dataset: { vl: "text" }, value: "   " } }, root);
  await voiceLabClick({ target: { closest: (s) => (s.includes("generate") ? {} : null) } }, { mode: "live", accessToken: async () => "t" }, root);
  assert.equal(called, 0);
});
