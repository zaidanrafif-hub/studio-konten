// Sambungkan aplikasi ke Supabase.
//
// 1. Supabase → Project Settings → API (atau "API Keys")
// 2. Salin "Project URL" ke SUPABASE_URL
// 3. Salin kunci "anon" / "publishable" ke SUPABASE_ANON_KEY
//
// Kunci anon/publishable AMAN ditaruh di sini karena data dilindungi Row Level
// Security (lihat supabase/schema.sql). JANGAN PERNAH menaruh kunci "service_role".
//
// Selama dua nilai ini kosong, aplikasi berjalan dalam MODE DEMO
// (data tersimpan di browser saja, tanpa login dan tanpa upload file).

export const SUPABASE_URL = "https://blyrlxgucsfypjscmotc.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_iFA2aVw8KOqBg8qPumrL-w_MF0kJb21";
