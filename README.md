# Studio Konten + AI Media Studio

Satu aplikasi untuk seluruh perjalanan sebuah video: ide, hook, naskah, adegan, animasi karakter yang bisa diunduh, caption, jadwal, publikasi, sampai catatan performa.

- **Papan, daftar, kalender**: mengelola semua konten dan jadwal upload.
- **Studio AI**: langkah Brief, Riset (opsional), Hook, Naskah, Adegan, Animasi dan unduh, Caption, Publikasi, Performa. Tombol "Buat naskah, adegan, dan caption sekaligus" memakai **satu** panggilan AI.
- **Video animasi karakter** dibuat langsung di browser (`js/anim.js`): tanpa worker, tanpa ffmpeg, tanpa stok video. Hasilnya MP4 atau WebM yang bisa diunduh.
- Stack: HTML/JS tanpa build, **Vercel** (hosting + fungsi `/api`), **Supabase** (login, database, file), **GitHub** (kode), **VS Code**.

## Apa yang nyata dan apa yang belum

| Bagian | Status |
|---|---|
| Papan, daftar, kalender, mode demo | Diuji di browser (alur lengkap) |
| Video animasi karakter 1080×1920 (adegan, subtitle, suara, musik, ekspor) | Diuji di Chromium: pratinjau, ekspor dengan suara, dan unduh. Hasil di Chrome/Edge Windows bisa berbeda kodek |
| Render video klip stok (worker ffmpeg, jalur lama) | Diuji dengan ffmpeg memakai klip dan suara buatan. Tidak lagi dipakai alur utama |
| Endpoint `/api` (login, batas harian, penyaringan sumber, Pexels, ElevenLabs) | Diuji dengan layanan palsu. **Belum pernah memanggil Anthropic, Pexels, ElevenLabs, atau Supabase yang asli** karena tempat saya membuatnya tidak punya akses internet bebas |
| Login, RLS, upload file ke Supabase | Ditulis mengikuti dokumentasi, belum diuji pada proyek Supabase sungguhan |
| Posting otomatis Instagram/TikTok | **Belum ada.** Lihat "Tahap berikutnya" |
| Generator video AI (Veo, Runway, Kling) | Belum terhubung |
| Agen AI (Gemini atau Anthropic) | Belum pernah dipanggil ke layanan asli dari sini. Kuota gratis Gemini cepat habis |

Kemungkinan ada penyesuaian kecil saat pertama kali dijalankan dengan kunci asli. Itu normal; kirim pesan error-nya dan mudah diperbaiki.

## Struktur

```
index.html            halaman utama
css/style.css
js/app.js             papan, daftar, kalender, login
js/studio.js          ruang kerja Studio AI (langkah, pemutar, ekspor)
js/anim.js            mesin animasi karakter di canvas + perekam video
js/anim-scenes.js     data adegan, pembuat adegan otomatis tanpa AI, waktu subtitle
js/agents.js          klien /api (jatuh ke agen contoh bila kunci belum ada)
js/mock-agents.js     agen contoh tanpa AI (mode demo)
js/store.js           data: localStorage (demo) atau Supabase
js/config.js          isi URL dan kunci Supabase di sini
api/agent.js          agen teks: research, hooks, script, storyboard, caption, insight
api/visuals.js        video stok vertikal dari Pexels
api/voice.js          voice-over ElevenLabs, disimpan ke Supabase Storage
api/_lib.js, _agents.js
worker/render.mjs     render video dengan ffmpeg
supabase/schema.sql   tabel, keamanan (RLS), bucket file
```

## 1. Coba dulu di komputer (mode demo)

1. Buka folder ini di **VS Code**. Pasang ekstensi **Live Server** (VS Code akan menawarkannya).
2. Klik kanan `index.html`, pilih **Open with Live Server**.
3. Aplikasi berjalan dalam **mode demo**: data tersimpan di browser, agen memakai contoh otomatis (diberi label jelas). Cukup untuk mencoba seluruh alur dan tampilan.

## 2. Siapkan Supabase

1. Buat proyek di supabase.com.
2. **SQL Editor** → New query → tempel isi `supabase/schema.sql` → **Run**.
3. **Project Settings → API**: salin *Project URL* dan kunci *anon/publishable* ke `js/config.js`.
4. **Authentication → Providers → Email**: saat mencoba, matikan "Confirm email" agar bisa langsung masuk.

## 3. GitHub

```bash
git init
git add .
git commit -m "Studio Konten + AI Media Studio"
git branch -M main
git remote add origin https://github.com/USERNAME/NAMA-REPO.git
git push -u origin main
```
Atau lewat VS Code: panel *Source Control* → **Publish to GitHub**.

## 4. Vercel

1. vercel.com → **Add New → Project** → impor repo GitHub.
2. Framework Preset: **Other**. Build Command dan Output Directory dikosongkan.
3. **Settings → Environment Variables** (lalu *Redeploy*):

| Nama | Isi | Wajib untuk |
|---|---|---|
| `SUPABASE_URL` | Project URL | semua `/api` |
| `SUPABASE_ANON_KEY` | kunci anon | semua `/api` |
| `ANTHROPIC_API_KEY` | kunci API Anthropic | agen teks |
| `ANTHROPIC_MODEL` | opsional, bawaan `claude-sonnet-5-5` | |
| `PEXELS_API_KEY` | kunci gratis dari pexels.com/api | video stok |
| `ELEVENLABS_API_KEY` | kunci ElevenLabs | suara |
| `ELEVENLABS_VOICE_ID` | ID suara (boleh diisi per proyek di UI) | suara |
| `DAILY_AGENT_LIMIT` | opsional, bawaan 80 pemanggilan/hari/pengguna | |

4. Supabase → **Authentication → URL Configuration**: isi *Site URL* dan *Redirect URLs* dengan alamat Vercel-mu.

Semua kunci rahasia hanya ada di Vercel. Browser tidak pernah melihatnya. Setiap endpoint menolak pengguna yang belum masuk, dan ada batas harian supaya biaya tidak melonjak.

## 5. Worker render

Vercel tidak cocok untuk merender video (waktu terbatas, tanpa ffmpeg), jadi render dikerjakan worker terpisah. Mulai dari komputer sendiri:

1. Pasang **ffmpeg** (sudah termasuk libass untuk subtitle) dan Node 20.12+.
2. Salin `worker/.env.example` menjadi `worker/.env`, isi `SUPABASE_URL` dan `SUPABASE_SERVICE_ROLE_KEY` (Project Settings → API → *service_role*).
   **Kunci ini melewati semua keamanan. Jangan di-commit, jangan dipasang di Vercel.**
3. Jalankan: `node worker/render.mjs`. Di Studio, tombol **Antrekan render** mengisi antrean; worker mengambilnya, merender, mengunggah MP4, dan halaman Studio menampilkan hasilnya.

Uji tanpa Supabase: `node worker/render.mjs --local spec.json hasil.mp4`.
Nanti worker bisa dipindah ke server kecil (VPS, Railway, Fly.io) agar jalan terus.

## Cara pakai

1. Tulis perintah di kolom kuning, mis. *"Buatkan video tentang bagaimana kecerdasan buatan akan mengubah dunia pendidikan dalam 10 tahun ke depan"*, lalu **Buat dengan AI**. Kosongkan kolom untuk meminta agen mencari topik sendiri.
2. Klik **Jalankan semua langkah**, atau jalankan satu per satu. Di tiap langkah kamu bisa memberi instruksi tambahan ("lebih santai", "durasi lebih pendek") lalu **Ulangi**.
3. Pilih ide dan hook favorit, sunting naskah, ganti klip dengan URL sendiri bila perlu.
4. Di **Animasi dan unduh**: pratinjau, pilih gaya, tambahkan suara narasi dan musik (opsional), lalu **Ekspor video** dan **Unduh**. Unggah ke Instagram atau TikTok, lalu tandai **sudah diunggah**.

Tanpa kunci AI, semua langkah tetap jalan: adegan dibuat otomatis dari kata kunci naskah ("Buat otomatis tanpa AI"), dan video tetap bisa diekspor.
5. Catat metrik di langkah Performa; agen membaca polanya untuk video berikutnya.

## Prinsip yang dipegang

- **Tidak mengarang sumber.** Agen riset memakai pencarian web, dan server membuang tautan yang tidak benar-benar ditemukan pencarian.
- **Hook tidak menyesatkan.** Skor hook menilai daya tarik dan kejujuran terhadap isi video.
- **Klaim ditandai.** Naskah menandai klaim yang "perlu dicek" sebelum tayang.
- **Jadwal terbaik adalah perkiraan.** Tidak ada data akun asli, jadi diberi label jujur sampai kamu punya data performa sendiri.
- **Hasil contoh selalu berlabel** "bukan hasil AI".

## Batas yang perlu diketahui

- Paket gratis Supabase: 50 MB per file; video 60 detik hasil render biasanya 15-25 MB.
- Posisi kartu dalam satu kolom papan diurutkan menurut tanggal upload, bukan manual.
- Klip stok Pexels gratis dipakai dengan atribusi yang disarankan (nama pembuat tersimpan di Studio).
- Ekspor memakai perekaman layar secara real-time, jadi durasi ekspor sama dengan panjang video. Jangan pindah tab selama ekspor.
- Chrome dan Edge terbaru di komputer dapat merekam MP4. Browser lain mungkin hanya WebM.
- Karakter adalah satu tokoh orisinal. Gaya gerak sederhana dibanding animasi 3D penuh.
- Pemutar dan ekspor butuh browser modern; di perangkat lemah, ekspor bisa lebih lama.

## Tahap berikutnya

1. **Posting otomatis.** Instagram Reels lewat Instagram Graph API butuh akun bisnis/kreator, aplikasi Meta, token, dan URL video publik. TikTok lewat Content Posting API butuh aplikasi developer yang lolos audit (sebelum itu, hanya bisa mengunggah sebagai draf/privat). Rancangan: tabel `publish_jobs`, tombol "Jadwalkan", dan fungsi terjadwal yang mengirim pada waktunya.
2. **Generator video/gambar AI** sebagai sumber visual (adaptor di `api/visuals.js`).
3. **Subtitle per kata** dan teks layar bergaya, serta karakter tambahan.
4. **Profil merek**: suara, nada, audiens, dan gaya visual yang dipakai ulang semua agen.
5. **Perencana seri konten** dan pengujian A/B hook memakai data performa.
6. **Impor metrik otomatis** dari API platform, bukan ketik manual.
7. **Kuota dan penagihan** per pengguna bila dibuka untuk orang lain.

## Publishing Center (Instagram Reels, TikTok, YouTube Shorts)

Langkah **Publikasi** di Studio sekarang memuat Publishing Center: akun, pilihan platform, caption dan hashtag, privasi per akun, jadwal, status, log, dan coba lagi.

**Status platform:** ketiga integrasi sungguhan masih **BLOCKED — CREDENTIALS/APPROVAL REQUIRED**. Gunakan "Hubungkan akun contoh" untuk mencoba seluruh alur. Akun contoh tidak memposting apa pun.

### Langkah penyiapan
1. Jalankan `supabase/migrations/002_publishing.sql` di Supabase SQL Editor.
2. Buat `worker/.env` (lihat `worker/.env.example`). Isi `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, dan `TOKEN_ENCRYPTION_KEY`. **Jangan di-commit.**
3. Jalankan worker dari folder proyek: `node worker/publish.mjs`. Untuk satu putaran saja: `node worker/publish.mjs --once`. Worker harus menyala agar job terjadwal bisa terbit.
4. Syarat: Node 20.12 atau lebih baru, dan `ffprobe` (bagian dari ffmpeg) di PATH.

### Pengujian
```
node --test "tests/*.test.cjs" "tests/*.test.mjs"   # 92 tes
bash tests/sql/run.sh                               # butuh Postgres lokal
node tests/ui/publishing-demo.cjs /tmp/shots        # butuh: python3 -m http.server 8123
```

Dokumentasi lengkap ada di `docs/`: arsitektur, penyiapan API platform, variabel lingkungan, migrasi, laporan pengujian, dan status proyek.
