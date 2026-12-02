"use strict";
// Adapter Instagram Reels. STATUS: BLOCKED — butuh akun developer Meta + persetujuan. Belum ada panggilan API.
//
// Fakta yang sudah diverifikasi ke dokumentasi resmi (dibaca 25 Nov 2026):
//   - Spesifikasi video: 3–90 dtk, 9:16 (rasio 16:9 s/d 9:16 diterima), minimum 540×960, 24–60 fps,
//     H.264/H.265, AAC 48 kHz stereo. Maksimal 50 postingan lewat API per 24 jam.
//   - Alur: buat container REELS -> cek status container (IN_PROGRESS / FINISHED / ERROR / EXPIRED / PUBLISHED,
//     disarankan polling sekitar 1x per menit sampai 5 menit) -> media_publish. Container kedaluwarsa dalam 24 jam.
//   - video_url harus dapat diakses publik oleh Meta (signed URL waktu-terbatas dari bucket privat cukup).
// Yang BELUM terverifikasi dan harus dicek saat membangun: nama izin (instagram_content_publish /
//   instagram_business_content_publish), jenis akun yang didukung, dan versi Graph API.
//
// Kontrak yang wajib dipenuhi (lihat mock.cjs): simpan container_id di state SEGERA setelah dibuat;
// bila publish putus di tengah, cek status container (PUBLISHED?) sebelum mencoba publish lagi.

const { blocked } = require("../errors.cjs");

module.exports = {
  platform: "instagram",
  async publish() {
    throw blocked("Instagram Reels", "Perlu aplikasi Meta, akun Instagram profesional, izin publish yang disetujui, dan OAuth yang terhubung (Tahap B/C).");
  },
  async refresh() {
    throw blocked("Instagram Reels", "Pembaruan token belum diimplementasikan.");
  },
};
