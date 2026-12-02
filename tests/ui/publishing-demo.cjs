// Uji UI Publishing Center di mode demo (Chromium). Jalankan server statis dulu: python3 -m http.server 8123
// Pakai: node tests/ui/publishing-demo.cjs <folder-tangkapan-layar>
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const SP = process.argv[2] || require('os').tmpdir();
let step = 0; const ok = (m) => console.log(`✓ ${++step}. ${m}`);
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  p.on('console', m => m.type()==='error' && !/ERR_TUNNEL|Failed to load resource/.test(m.text()) && errs.push('console: ' + m.text()));
  const dialogs = []; p.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  await p.goto('http://localhost:8123/'); await p.waitForTimeout(600);
  await p.click('.tab:has-text("Studio AI")'); await p.waitForTimeout(300);
  await p.click('button:has-text("Buka Studio") >> nth=0'); await p.waitForTimeout(500);
  await p.click('[data-st="goto"][data-step="publish"]'); await p.waitForTimeout(700);

  // 1. Awal: belum ada akun, tidak ada form
  assert.ok(await p.isVisible('h2:has-text("Publikasi")'));
  assert.equal(await p.locator('#pub-h-form').count(), 0, 'form tidak tampil tanpa akun');
  assert.ok(await p.locator('text=Mode demo:').first().isVisible());
  assert.equal(await p.locator('button:has-text("Hubungkan akun sungguhan")[disabled]').count(), 3, 'akun sungguhan harus nonaktif (BLOCKED)');
  assert.equal(await p.locator('#pub-blocked:has-text("BLOCKED — CREDENTIALS/APPROVAL REQUIRED")').count(), 1);
  ok('panel Publikasi tampil; akun sungguhan ditandai BLOCKED; form belum muncul');
  await p.screenshot({ path: `${SP}/pub-1-empty.png`, fullPage: true });

  // 2. Hubungkan 3 akun contoh
  for (const pl of ['instagram','tiktok','youtube']) { await p.click(`[data-pub="connect-mock"][data-platform="${pl}"]`); await p.waitForTimeout(250); }
  assert.equal(await p.locator('.pub-acc-row').count(), 3);
  assert.equal(await p.locator('#pub-h-form').count(), 1);
  assert.ok(await p.locator('text=hanya bisa memposting privat').first().isVisible(), 'catatan TikTok privat');
  ok('3 akun contoh terhubung; form Terbitkan muncul; catatan TikTok privat tampil');

  // 3. Pilih semua akun; validasi
  for (let i = 0; i < 3; i++) await p.locator('[data-pub-acc]').nth(i).check();
  await p.waitForTimeout(200);
  let prob = await p.locator('#pub-problems').innerText();
  assert.match(prob, /Pilih privasi TikTok/);
  assert.match(prob, /Judul|Perlu diperbaiki/);
  ok('TikTok tanpa privasi dikeluhkan sebelum kirim: ' + prob.split('\n').find(l => /privasi/i.test(l)));
  await p.selectOption('[data-pub-privacy]:near(:text("TikTok"))', 'SELF_ONLY').catch(async () => {
    const sel = await p.$$('[data-pub-privacy]'); await sel[0].selectOption('SELF_ONLY');
  });
  await p.fill('[data-pub-field="caption"]', 'Tiga kebiasaan kecil yang mengubah cara kamu membuat konten.');
  await p.fill('[data-pub-field="hashtags"]', '#konten #tips');
  await p.waitForTimeout(200);
  prob = await p.locator('#pub-problems').innerText().catch(() => '');
  assert.ok(!/privasi/i.test(prob), 'masalah privasi hilang setelah dipilih: ' + prob);
  assert.match(await p.locator('#pub-count').innerText(), /Instagram Reels: \d+ karakter/);
  ok('mengisi caption/hashtag/privasi memperbarui validasi dan hitungan karakter secara langsung');

  // 4. Hashtag berlebih memblokir
  await p.fill('[data-pub-field="hashtags"]', Array.from({length: 31}, (_, i) => '#t' + i).join(' '));
  await p.waitForTimeout(150);
  assert.match(await p.locator('#pub-problems').innerText(), /Maksimal 30 hashtag/);
  await p.click('[data-pub="save"][data-mode="now"]'); await p.waitForTimeout(300);
  assert.equal(await p.locator('.pub-job').count(), 0, 'tidak ada job dibuat saat validasi gagal');
  ok('31 hashtag: pesan jelas dan aksi publikasi ditolak tanpa membuat job');
  await p.fill('[data-pub-field="hashtags"]', '#konten #tips');

  // 5. Simpan draf
  await p.click('[data-pub="save"][data-mode="draft"]'); await p.waitForTimeout(500);
  assert.equal(await p.locator('.pub-job').count(), 3);
  assert.equal(await p.locator('.pub-badge.s-draft').count(), 3);
  assert.equal(await p.locator('.pub-badge:text-is("DRAFT")').count(), 3);
  ok('Simpan draf: 3 job berstatus DRAFT');

  // 6. Jadwalkan masa depan -> memperbarui job yang sama (tidak duplikat)
  await p.click('[data-pub="save"][data-mode="schedule"]'); await p.waitForTimeout(500);
  assert.equal(await p.locator('.pub-job').count(), 3, 'tidak membuat duplikat');
  assert.equal(await p.locator('.pub-badge:text-is("SCHEDULED")').count(), 3);
  assert.match(await p.locator('.pub-job-meta').first().innerText(), /Terbit otomatis/);
  ok('Jadwalkan: job yang sama menjadi SCHEDULED dengan jam terbit; tidak ada duplikat');
  await p.screenshot({ path: `${SP}/pub-2-scheduled.png`, fullPage: true });

  // 7. Batalkan satu
  await p.click('.pub-job:has-text("YouTube") [data-pub="cancel"]'); await p.waitForTimeout(400);
  assert.equal(await p.locator('.pub-badge:text-is("CANCELLED")').count(), 1);
  ok('Batalkan: satu job menjadi CANCELLED');

  // 8. Publikasikan sekarang (Instagram + TikTok; YouTube dibatalkan -> dipilih lagi membuat job baru)
  for (let i = 0; i < 3; i++) await p.locator('[data-pub-acc]').nth(i).uncheck();
  await p.waitForTimeout(150);
  await p.check('label:has-text("Instagram Reels") [data-pub-acc]'); await p.check('label:has-text("TikTok") [data-pub-acc]');
  await p.waitForTimeout(150);
  await p.click('[data-pub="save"][data-mode="now"]'); await p.waitForTimeout(600);
  assert.ok(await p.locator('.pub-job:has-text("Instagram") .pub-badge:text-is("SCHEDULED"), .pub-job:has-text("Instagram") .pub-badge:text-is("PROCESSING")').count() >= 1);
  ok('Publikasikan sekarang: job masuk antrean');
  await p.waitForFunction(() => document.querySelectorAll('.pub-badge.s-published').length >= 2, null, { timeout: 20000 });
  assert.equal(await p.locator('.pub-job:has-text("Instagram") .pub-badge:text-is("PUBLISHED")').count(), 1);
  const tt = await p.locator('.pub-job:has-text("TikTok") .pub-job-meta').innerText();
  assert.match(tt, /PRIVAT/); assert.match(tt, /Simulasi/);
  const ig = await p.locator('.pub-job:has-text("Instagram") .pub-job-meta').innerText();
  assert.match(ig, /Simulasi/);
  ok('Status berjalan sendiri sampai PUBLISHED; TikTok ditandai PRIVAT; keduanya diberi label simulasi');

  // 9. Papan: konten menjadi Terupload
  await p.click('[data-st="back"]'); await p.waitForTimeout(400);
  await p.click('.tab:has-text("Papan")'); await p.waitForTimeout(300);
  const col = await p.locator('text=Terupload').count(); assert.ok(col >= 1);
  ok('Setelah terbit, konten ditandai Terupload di papan');

  // 10. Terbit ulang meminta konfirmasi duplikat
  await p.click('.tab:has-text("Studio AI")'); await p.click('button:has-text("Buka Studio") >> nth=0'); await p.waitForTimeout(400);
  await p.click('[data-st="goto"][data-step="publish"]'); await p.waitForTimeout(700);
  assert.equal(await p.locator('.pub-badge.s-published').count(), 2, 'riwayat tetap ada setelah buka ulang');
  await p.check('label:has-text("Instagram Reels") [data-pub-acc]').catch(()=>{}); await p.waitForTimeout(150);
  const before = dialogs.length;
  await p.click('[data-pub="save"][data-mode="now"]'); await p.waitForTimeout(500);
  assert.ok(dialogs.length > before && /sudah pernah terbit/.test(dialogs[dialogs.length - 1]), 'konfirmasi duplikat: ' + dialogs.join(' | '));
  ok('Terbit ulang ke akun yang sama meminta konfirmasi: "' + dialogs[dialogs.length - 1].slice(0, 60) + '…"');

  // 11. Log dibuka (tunggu job baru selesai dulu)
  await p.waitForFunction(() => document.querySelectorAll('.pub-badge.s-published').length >= 4, null, { timeout: 25000 });
  await p.click('.pub-job:has-text("TikTok") >> nth=0 >> [data-pub="logs"]'); await p.waitForTimeout(500);
  const log = await p.locator('.pub-log').first().innerText();
  assert.match(log, /Log/); assert.match(log, /terbit/i);
  ok('Lihat log menampilkan percobaan dan log');
  await p.screenshot({ path: `${SP}/pub-3-published.png`, fullPage: true });

  // 12. Putuskan akun -> job aktif dibatalkan
  await p.click('.pub-card:has(h4:text("YouTube Shorts")) [data-pub="disconnect"]'); await p.waitForTimeout(500);
  assert.equal(await p.locator('.pub-card:has(h4:text("YouTube Shorts")) .pub-acc-row').count(), 0);
  ok('Putuskan akun: kartu kembali kosong; dialog: "' + dialogs[dialogs.length - 1].slice(0, 50) + '…"');

  // 13. Job gagal (dibuat langsung di penyimpanan) -> tampil FAILED + Coba lagi
  await p.evaluate(() => {
    const k = 'studio-konten:demo:publishing:v1'; const d = JSON.parse(localStorage.getItem(k));
    const j = d.jobs.find(x => x.platform === 'instagram'); j.status = 'failed'; j.attempts = 5; j.last_error = 'BLOCKED — CREDENTIALS/APPROVAL REQUIRED: Instagram Reels. Perlu aplikasi Meta.'; j.last_error_code = 'BLOCKED';
    localStorage.setItem(k, JSON.stringify(d));
  });
  await p.reload(); await p.waitForTimeout(600);
  await p.click('.tab:has-text("Studio AI")'); await p.click('button:has-text("Buka Studio") >> nth=0'); await p.waitForTimeout(400);
  await p.click('[data-st="goto"][data-step="publish"]'); await p.waitForTimeout(700);
  assert.equal(await p.locator('.pub-badge:text-is("FAILED")').count(), 1);
  assert.match(await p.locator('.pub-job:has(.s-failed) .st-error').innerText(), /BLOCKED — CREDENTIALS\/APPROVAL REQUIRED/);
  await p.click('.pub-job:has(.s-failed) [data-pub="retry"]'); await p.waitForTimeout(500);
  assert.equal(await p.locator('.pub-badge:text-is("FAILED")').count(), 0);
  ok('Job FAILED menampilkan galat BLOCKED apa adanya; "Coba lagi" menjadwalkan ulang');
  await p.waitForFunction(() => document.querySelectorAll('.pub-badge.s-failed').length === 0 && document.querySelectorAll('.pub-badge.s-processing, .pub-badge.s-scheduled').length === 0, null, { timeout: 20000 }).catch(()=>{});

  // 14. Cadangan manual masih ada
  assert.ok(await p.locator('summary:has-text("Unggah manual")').isVisible());
  ok('Penandaan manual lama tetap tersedia sebagai cadangan');

  // 15. Mobile
  await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(300);
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, 'tidak ada scroll horizontal, selisih=' + overflow);
  await p.screenshot({ path: `${SP}/pub-4-mobile.png`, fullPage: true });
  ok('Lebar 390px: tidak ada scroll horizontal');

  console.log('\nGALAT HALAMAN:', errs.length ? errs : 'tidak ada');
  await b.close();
})().catch(async e => { console.error('GAGAL:', e.message); process.exit(1); });
