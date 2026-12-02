# Variabel Lingkungan

Jangan pernah menaruh nilai asli di kode, dokumentasi, atau commit.

| Variabel | Tempat | Wajib? | Keterangan |
|---|---|---|---|
| `SUPABASE_URL` | `js/config.js` (browser), `worker/.env` | Ya | URL proyek. Boleh di browser. |
| `SUPABASE_ANON_KEY` | `js/config.js` (browser) | Ya | Kunci publik. Aman di browser karena dilindungi RLS. |
| `SUPABASE_SERVICE_ROLE_KEY` | `worker/.env`, Vercel server (Tahap B) | Ya untuk worker | **Melewati RLS.** Jangan di browser, jangan di-commit. |
| `TOKEN_ENCRYPTION_KEY` | `worker/.env`, Vercel server (Tahap B) | Untuk akun sungguhan | 32 byte base64. Hilang = semua akun harus dihubungkan ulang. |
| `ANTHROPIC_API_KEY` | Vercel | Opsional | Agen AI. Tanpa ini, agen memakai contoh otomatis. |
| `PEXELS_API_KEY` | Vercel | Opsional | Stok video. |
| `ELEVENLABS_API_KEY` | Vercel | Opsional | Suara. |
| `META_APP_ID`, `META_APP_SECRET` | Vercel (Tahap B) | Untuk Instagram | **BLOCKED** sampai aplikasi Meta dibuat. |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | Vercel (Tahap B) | Untuk TikTok | **BLOCKED** sampai aplikasi TikTok dibuat. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Vercel (Tahap B) | Untuk YouTube | **BLOCKED** sampai proyek Google Cloud dibuat. |

## Membuat kunci enkripsi
```
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

## Contoh `worker/.env` (contoh, jangan pakai nilai ini)
```
SUPABASE_URL=https://xxxxxxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=isi-dari-dashboard
TOKEN_ENCRYPTION_KEY=isi-hasil-perintah-di-atas
```
