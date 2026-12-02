"use strict";
// Validasi video dan isi publikasi terhadap batas tiap platform (publishing/limits.json).
// Dipakai worker sebelum mengunggah. Mengembalikan daftar pesan kesalahan (kosong = lolos).

const limits = require("./limits.json");

const isNum = (n) => typeof n === "number" && Number.isFinite(n);
const hashtagsOf = (p) => (Array.isArray(p.hashtags) ? p.hashtags : []).map((h) => String(h).replace(/^#/, "")).filter(Boolean);

// Teks akhir yang dikirim ke platform: caption/deskripsi + hashtag.
function buildText(payload, platform) {
  const base = platform === "youtube" ? payload.description || "" : payload.caption || "";
  const tags = hashtagsOf(payload).map((h) => "#" + h).join(" ");
  return [base.trim(), tags].filter(Boolean).join("\n\n");
}

// Panjang dalam "UTF-16 code unit" (cara TikTok menghitung title).
const len16 = (s) => String(s).length;

function validate(platform, video, payload = {}, account = {}) {
  const L = limits[platform];
  if (!L) return [`Platform tidak dikenal: ${platform}.`];
  const errs = [];

  // ---- Video ----
  if (!video || !isNum(video.seconds) || !isNum(video.width) || !isNum(video.height)) {
    errs.push("Video belum bisa dibaca (durasi atau ukuran tidak diketahui).");
  } else {
    const maxSec = platform === "tiktok" && isNum(account?.capabilities?.max_video_post_duration_sec)
      ? Math.min(L.maxSeconds, account.capabilities.max_video_post_duration_sec)
      : L.maxSeconds;
    if (video.seconds < L.minSeconds || video.seconds > maxSec) {
      errs.push(`Durasi ${video.seconds.toFixed(1)} dtk di luar batas ${L.label} (${L.minSeconds}–${maxSec} dtk).`);
    }
    const aspect = video.width / video.height;
    if (L.minAspect && aspect < L.minAspect - 0.005) errs.push(`Rasio ${video.width}×${video.height} terlalu sempit untuk ${L.label}.`);
    if (L.maxAspect && aspect > L.maxAspect + 0.005) {
      errs.push(platform === "youtube"
        ? `YouTube Shorts harus persegi atau vertikal, video ini ${video.width}×${video.height}.`
        : `Rasio ${video.width}×${video.height} terlalu lebar untuk ${L.label}.`);
    }
    if (L.minWidth && video.width < L.minWidth) errs.push(`Lebar ${video.width}px kurang dari minimum ${L.minWidth}px untuk ${L.label}.`);
    if (L.minHeight && video.height < L.minHeight) errs.push(`Tinggi ${video.height}px kurang dari minimum ${L.minHeight}px untuk ${L.label}.`);
    if (isNum(video.fps) && L.minFps && video.fps < L.minFps - 0.5) errs.push(`Frame rate ${video.fps.toFixed(0)} fps di bawah ${L.minFps} fps.`);
    if (isNum(video.fps) && L.maxFps && video.fps > L.maxFps + 0.5) errs.push(`Frame rate ${video.fps.toFixed(0)} fps di atas ${L.maxFps} fps.`);
  }

  // ---- Teks ----
  const tags = hashtagsOf(payload);
  if (L.hashtagsMax && tags.length > L.hashtagsMax) errs.push(`Maksimal ${L.hashtagsMax} hashtag untuk ${L.label}.`);
  if (platform === "youtube") {
    const title = String(payload.title || "").trim();
    if (!title) errs.push("Judul wajib diisi untuk YouTube.");
    if (len16(title) > L.titleMax) errs.push(`Judul maksimal ${L.titleMax} karakter untuk YouTube.`);
    if (len16(buildText(payload, "youtube")) > L.descriptionMax) errs.push(`Deskripsi maksimal ${L.descriptionMax} karakter untuk YouTube.`);
    if (tags.join("").length > L.tagsMaxChars) errs.push(`Total karakter tag maksimal ${L.tagsMaxChars}.`);
  } else if (platform === "tiktok") {
    if (len16(buildText(payload, "tiktok")) > L.titleMax) errs.push(`Judul/caption TikTok maksimal ${L.titleMax} karakter.`);
  } else if (len16(buildText(payload, platform)) > L.captionMax) {
    errs.push(`Caption maksimal ${L.captionMax} karakter untuk ${L.label}.`);
  }

  // ---- Privasi ----
  const options = account?.capabilities?.privacy_options || L.privacyOptions;
  if (platform === "tiktok" && !payload.privacy) errs.push("Pilih privasi TikTok (tidak ada pilihan bawaan).");
  if (payload.privacy && !options.includes(payload.privacy)) errs.push(`Privasi "${payload.privacy}" tidak tersedia untuk akun ini (${options.join(", ")}).`);

  return errs;
}

module.exports = { validate, buildText, limits };
