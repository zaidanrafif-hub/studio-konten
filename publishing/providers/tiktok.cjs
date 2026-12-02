"use strict";
// Adapter TikTok (Content Posting API, Direct Post). STATUS: BLOCKED — butuh aplikasi developer TikTok.
//
// Fakta yang sudah diverifikasi ke dokumentasi resmi (dibaca 25 Nov 2026):
//   - "All content posted by unaudited clients will be restricted to private viewing mode." UI wajib menampilkan
//     status ini dan tidak boleh mengklaim terbit publik. Mock memakai can_publish_public=false untuk meniru ini.
//   - Pilihan privasi harus diambil dari creator_info (privacy_level_options); tidak ada pilihan bawaan.
//   - title maksimal 2200 karakter (UTF-16). Durasi maksimal berbeda per kreator (max_video_post_duration_sec).
//   - Status publish: POST https://open.tiktokapis.com/v2/post/publish/status/fetch/ dengan publish_id.
//   - PULL_FROM_URL mensyaratkan domain/URL prefix terverifikasi; FILE_UPLOAD dari worker tidak.
//   - Batas laju: 6 permintaan/menit per token untuk init.
// Yang BELUM terverifikasi: aturan chunk FILE_UPLOAD (lihat Media Transfer Guide), nilai status yang
//   dikembalikan, dan bidang penanda konten AI (is_aigc). Cek sebelum produksi.
//
// Kontrak: simpan publish_id di state segera setelah init; polling status = hasil "pending" (bukan percobaan gagal).

const { blocked } = require("../errors.cjs");

module.exports = {
  platform: "tiktok",
  async publish() {
    throw blocked("TikTok", "Perlu aplikasi developer TikTok dengan izin video.publish. Sebelum lolos audit, hasil hanya bisa privat.");
  },
  async refresh() {
    throw blocked("TikTok", "Pembaruan token belum diimplementasikan.");
  },
};
