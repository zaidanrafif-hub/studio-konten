"use strict";
// Memilih adapter untuk sebuah akun. Akun contoh (is_mock) selalu memakai platform tiruan.

const { MockPlatform } = require("./mock.cjs");

const real = {
  instagram: require("./instagram.cjs"),
  tiktok: require("./tiktok.cjs"),
  youtube: require("./youtube.cjs"),
};

// Satu platform tiruan per proses worker; menyimpan ID unggahan agar rekonsiliasi retry bisa diuji.
const runtimeMock = new MockPlatform({ processingPolls: 1 });

function getAdapter(account, { mockPlatform } = {}) {
  if (account.is_mock) return (mockPlatform || runtimeMock).adapter(account.platform);
  const adapter = real[account.platform];
  if (!adapter) throw new Error(`Platform tidak dikenal: ${account.platform}`);
  return adapter;
}

module.exports = { getAdapter, real, MockPlatform };
