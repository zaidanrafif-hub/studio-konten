"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createVault } = require("../publishing/vault.cjs");

const newKey = () => crypto.randomBytes(32).toString("base64");

test("enkripsi lalu dekripsi mengembalikan teks asli (termasuk unicode)", () => {
  const v = createVault(newKey());
  for (const text of ["token-abc", "", "tokén ✓ 日本語", "x".repeat(5000)]) {
    assert.equal(v.decrypt(v.encrypt(text, "acc-1"), "acc-1"), text);
  }
});

test("ciphertext tidak memuat teks asli dan berbeda tiap kali (IV acak)", () => {
  const v = createVault(newKey());
  const a = v.encrypt("rahasia-sekali", "acc-1");
  const b = v.encrypt("rahasia-sekali", "acc-1");
  assert.notEqual(a, b);
  assert.ok(!a.includes("rahasia-sekali"));
  assert.ok(a.startsWith("v1."));
});

test("aad berbeda (dipindah ke akun lain) gagal didekripsi", () => {
  const v = createVault(newKey());
  const blob = v.encrypt("rahasia", "acc-1");
  assert.throws(() => v.decrypt(blob, "acc-2"), /gagal didekripsi/);
});

test("data yang diubah terdeteksi", () => {
  const v = createVault(newKey());
  const [ver, iv, tag, ct] = v.encrypt("rahasia", "a").split(".");
  const flipped = Buffer.from(ct, "base64url");
  flipped[0] ^= 1;
  assert.throws(() => v.decrypt([ver, iv, tag, flipped.toString("base64url")].join("."), "a"), /gagal didekripsi/);
  const badTag = Buffer.from(tag, "base64url");
  badTag[0] ^= 1;
  assert.throws(() => v.decrypt([ver, iv, badTag.toString("base64url"), ct].join("."), "a"), /gagal didekripsi/);
});

test("kunci yang salah gagal didekripsi", () => {
  const blob = createVault(newKey()).encrypt("rahasia", "a");
  assert.throws(() => createVault(newKey()).decrypt(blob, "a"), /gagal didekripsi/);
});

test("format tidak dikenal ditolak dengan pesan jelas", () => {
  const v = createVault(newKey());
  assert.throws(() => v.decrypt("bukan-token"), /tidak dikenal/);
  assert.throws(() => v.decrypt("v2.a.b.c"), /tidak dikenal/);
});

test("kunci kosong atau panjangnya salah ditolak dan pesannya tidak membocorkan kunci", () => {
  for (const bad of [undefined, "", "pendek", crypto.randomBytes(16).toString("base64")]) {
    assert.throws(() => createVault(bad), /TOKEN_ENCRYPTION_KEY harus 32 byte/);
  }
  try { createVault("kunci-rahasia-salah"); } catch (e) { assert.ok(!e.message.includes("kunci-rahasia-salah")); }
});
