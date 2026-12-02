"use strict";
// Adapter YouTube Shorts (Data API v3, videos.insert). STATUS: BLOCKED — butuh proyek Google Cloud + OAuth.
//
// Fakta yang sudah diverifikasi ke dokumentasi resmi (dibaca 25 Nov 2026):
//   - Endpoint: POST https://www.googleapis.com/upload/youtube/v3/videos (uploadType=resumable).
//   - Kuota: 1 unit pada bucket "Video Uploads", 100 panggilan per hari.
//   - Halaman itu menyatakan: "Videos uploaded from unverified API projects are not restricted to private viewing mode."
//     (Sumber lain pernah menyebut sebaliknya; periksa ulang saat proyek Google sungguhan sudah ada.)
//   - Ada bidang status.containsSyntheticMedia untuk pengungkapan konten sintetis (payload.ai_disclosure).
//   - Shorts tidak punya endpoint khusus: ditentukan oleh format dan durasi video.
// Yang BELUM terverifikasi: batas panjang judul/deskripsi/tag, aturan Shorts 3 menit dan rasio, dan masa berlaku
//   refresh token untuk aplikasi berstatus Testing (kabarnya ±7 hari). Cek sebelum produksi.
//
// Kontrak: simpan URL sesi resumable dan video id di state segera; bila terputus, lanjutkan sesi (cek offset),
//   jangan mulai unggahan baru; status pemrosesan = hasil "pending".

const { blocked } = require("../errors.cjs");

module.exports = {
  platform: "youtube",
  async publish() {
    throw blocked("YouTube Shorts", "Perlu proyek Google Cloud, layar persetujuan OAuth dengan scope youtube.upload, dan akun yang terhubung.");
  },
  async refresh() {
    throw blocked("YouTube Shorts", "Pembaruan token belum diimplementasikan.");
  },
};
