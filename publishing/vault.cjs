"use strict";
// Brankas token: enkripsi AES-256-GCM. Kunci (32 byte, base64) hanya ada di server: TOKEN_ENCRYPTION_KEY.
// Format hasil: "v1.<iv>.<tag>.<ciphertext>" (base64url). `aad` (mis. ID akun) mengikat ciphertext ke
// satu akun, jadi token tidak bisa dipindah ke baris lain tanpa terdeteksi.

const crypto = require("node:crypto");

const b64u = (buf) => Buffer.from(buf).toString("base64url");

function keyFrom(secret) {
  const key = Buffer.from(String(secret || ""), "base64");
  if (key.length !== 32) {
    throw new Error("TOKEN_ENCRYPTION_KEY harus 32 byte dalam base64. Buat dengan: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"");
  }
  return key;
}

function createVault(secret) {
  const key = keyFrom(secret);
  return {
    encrypt(plaintext, aad = "") {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv("aes-256-gcm", key, iv);
      c.setAAD(Buffer.from(String(aad)));
      const ct = Buffer.concat([c.update(String(plaintext), "utf8"), c.final()]);
      return `v1.${b64u(iv)}.${b64u(c.getAuthTag())}.${b64u(ct)}`;
    },
    decrypt(blob, aad = "") {
      const [v, iv, tag, ct] = String(blob).split(".");
      if (v !== "v1" || !iv || !tag || ct === undefined) throw new Error("Format token terenkripsi tidak dikenal.");
      const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
      d.setAAD(Buffer.from(String(aad)));
      d.setAuthTag(Buffer.from(tag, "base64url"));
      try {
        return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
      } catch {
        throw new Error("Token gagal didekripsi (kunci salah atau data diubah).");
      }
    },
  };
}

module.exports = { createVault };
