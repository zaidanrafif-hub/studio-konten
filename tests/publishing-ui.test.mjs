// Menguji fungsi murni Publishing Center di browser, dan memastikan validasinya identik dengan server (rules.cjs).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { validateText, buildText, parseTags, tagsOf, localToISO, daysLeft, accountHealth } from "../js/publishing.js";

const require = createRequire(import.meta.url);
const rules = require("../publishing/rules.cjs");
const limits = JSON.parse(readFileSync(new URL("../publishing/limits.json", import.meta.url), "utf8"));
const GOOD = { seconds: 30, width: 1080, height: 1920, fps: 30 };

const long = (n) => "a".repeat(n);
const tags = (n) => Array.from({ length: n }, (_, i) => "t" + i);
const CASES = [
  ["instagram", { caption: "Halo", hashtags: ["#a", "b"] }],
  ["instagram", { caption: long(2300) }],
  ["instagram", { caption: long(2199), hashtags: ["tips"] }],
  ["instagram", { caption: "x", hashtags: tags(31) }],
  ["instagram", { caption: "x", privacy: "private" }],
  ["tiktok", { caption: "x" }],
  ["tiktok", { caption: "x", privacy: "SELF_ONLY" }],
  ["tiktok", { caption: "x", privacy: "RAHASIA" }],
  ["tiktok", { caption: long(2200), hashtags: [], privacy: "SELF_ONLY" }],
  ["tiktok", { caption: long(2199), hashtags: ["tips"], privacy: "SELF_ONLY" }],
  ["youtube", { title: "", privacy: "private" }],
  ["youtube", { title: "  ", privacy: "private" }],
  ["youtube", { title: long(101), privacy: "private" }],
  ["youtube", { title: long(100), description: long(5001), privacy: "private" }],
  ["youtube", { title: "Ok", description: "d", hashtags: tags(200), privacy: "public" }],
  ["youtube", { title: "Ok", description: "d", privacy: "public" }],
];
const ACCOUNTS = [{}, { capabilities: { privacy_options: ["SELF_ONLY"] } }];

test("validasi teks di browser identik dengan server untuk semua kasus", () => {
  let n = 0;
  for (const [platform, payload] of CASES) {
    for (const account of ACCOUNTS) {
      const server = rules.validate(platform, GOOD, payload, account); // video bagus, jadi hanya teks/privasi yang bisa gagal
      const client = validateText(platform, payload, account, limits);
      assert.deepEqual(client, server, `${platform} ${JSON.stringify(payload).slice(0, 60)}`);
      n++;
    }
  }
  assert.equal(n, CASES.length * ACCOUNTS.length);
});

test("buildText dan tagsOf identik dengan server", () => {
  for (const [platform, payload] of CASES) assert.equal(buildText(payload, platform), rules.buildText(payload, platform));
  assert.deepEqual(tagsOf({ hashtags: ["#a", "", "#"] }), ["a"]);
});

test("tanpa limits (gagal dimuat) tidak memblokir; server tetap memvalidasi", () => {
  assert.deepEqual(validateText("tiktok", { caption: long(9999) }, {}, null), []);
});

test("parseTags menerima spasi, koma, dan simbol #", () => {
  assert.deepEqual(parseTags("#a #b,c  #d"), ["a", "b", "c", "d"]);
  assert.deepEqual(parseTags(""), []);
  assert.deepEqual(parseTags(undefined), []);
});

test("localToISO: tanggal + jam lokal ke ISO, tidak valid = null", () => {
  const iso = localToISO("2026-12-01", "19:30");
  assert.equal(new Date(iso).getHours(), 19);
  assert.equal(new Date(iso).getMinutes(), 30);
  assert.equal(localToISO("", "19:00"), null);
  assert.equal(localToISO("bukan-tanggal", "19:00"), null);
});

test("kesehatan akun: terhubung, mendekati batas, habis, dan tidak terhubung", () => {
  const now = new Date("2026-11-26T00:00:00Z").getTime();
  const day = 864e5;
  assert.equal(accountHealth({ status: "connected", reconnect_by: null }, now).level, "ok");
  assert.equal(accountHealth({ status: "connected", reconnect_by: new Date(now + 30 * day).toISOString() }, now).level, "ok");
  const warn = accountHealth({ status: "connected", reconnect_by: new Date(now + 3 * day).toISOString() }, now);
  assert.equal(warn.level, "warn");
  assert.match(warn.text, /3 hari/);
  assert.equal(accountHealth({ status: "connected", reconnect_by: new Date(now - day).toISOString() }, now).level, "bad");
  assert.equal(accountHealth({ status: "expired" }, now).level, "bad");
  assert.match(accountHealth({ status: "expired" }, now).text, /Hubungkan ulang/);
  assert.match(accountHealth({ status: "connected", is_mock: true }, now).text, /tidak ada posting sungguhan/);
  assert.equal(daysLeft(null), null);
});
