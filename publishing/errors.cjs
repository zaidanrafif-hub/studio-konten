"use strict";
// Error terstruktur untuk mesin publikasi. `retryable` menentukan apakah job dicoba lagi.

class PublishError extends Error {
  constructor(message, { code = "UNEXPECTED", retryable = true, retryAfterSec = null, detail = null } = {}) {
    super(message);
    this.name = "PublishError";
    this.code = code;
    this.retryable = retryable;
    this.retryAfterSec = retryAfterSec;
    this.detail = detail;
  }
}

// Integrasi produksi belum bisa jalan karena kredensial atau persetujuan platform belum ada.
const BLOCKED_PREFIX = "BLOCKED — CREDENTIALS/APPROVAL REQUIRED";
const blocked = (platformLabel, need) =>
  new PublishError(`${BLOCKED_PREFIX}: ${platformLabel}. ${need}`, { code: "BLOCKED", retryable: false });

// Ubah error apa pun menjadi PublishError. Error tak dikenal dianggap sementara (boleh dicoba lagi).
function wrap(err) {
  if (err instanceof PublishError) return err;
  return new PublishError(err?.message || String(err), {
    code: err?.code && typeof err.code === "string" ? err.code : "UNEXPECTED",
    retryable: err?.retryable !== false,
    retryAfterSec: err?.retryAfterSec ?? null,
  });
}

module.exports = { PublishError, blocked, wrap, BLOCKED_PREFIX };
