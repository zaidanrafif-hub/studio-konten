const test = require('node:test');
const uploads = [];
const assert = require('node:assert/strict');
const path = require('node:path');

const root = path.join(__dirname, '..');
const libPath = path.join(root, 'api', '_lib.js');
require.cache[libPath] = { id: libPath, filename: libPath, loaded: true, exports: {
  send: (res, status, json) => { res.status = status; res.json = json; },
  requireUser: async () => ({ token: 't', user: { id: '11111111-2222-3333-4444-555555555555' } }),
  sb: async (token, p, opt) => { uploads.push({ p, body: opt.body }); return { ok: true, text: async () => '' }; },
  underDailyLimit: async () => true,
  logRun: async () => {},
} };

const pcm = Buffer.alloc(24000);
for (let i = 0; i < 12000; i++) pcm.writeInt16LE(Math.round(3000 * Math.sin(i / 10)), i * 2);
const audioB64 = pcm.toString('base64');
const CID = '11111111-2222-3333-4444-555555555555';

function mockFetch(handlers) {
  const calls = [];
  globalThis.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body);
    calls.push({ url, body });
    const h = handlers.shift();
    return h(url, body);
  };
  return calls;
}
const okInteractions = () => ({ ok: true, status: 200, json: async () => ({ steps: [{ content: [{ type: 'audio', data: audioB64 }] }] }) });
const failInteractions = () => ({ ok: false, status: 400, text: async () => 'bad field' });
const okGenerate = () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ inlineData: { data: audioB64 } }] } }] }) });

process.env.GEMINI_API_KEY = 'TEST_KEY_NOT_REAL';
const handler = require(path.join(root, 'api', 'voice.js'));
async function run(body) {
  const res = {};
  await handler({ method: 'POST', body: { contentId: CID, provider: 'gemini', text: 'Halo semua.', ...body } }, res);
  return res;
}

test('gaya dikirim sebagai speech_metadata lewat Interactions dan dipakai', async () => {
  const calls = mockFetch([okInteractions]);
  const r = await run({ style: 'ceria' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.styleApplied, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/v1beta\/interactions$/);
  const part = calls[0].body.input[0].content[0];
  assert.equal(part.text, 'Halo semua.', 'teks naskah tidak boleh berubah');
  assert.equal(part.annotations[0].type, 'speech_metadata');
  assert.match(part.annotations[0].style, /ceria/i);
});

test('kalau Interactions menolak, pakai jalur lama tanpa gaya dan tandai styleApplied false', async () => {
  const calls = mockFetch([failInteractions, okGenerate]);
  const r = await run({ style: 'serius' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.styleApplied, false);
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /:generateContent$/);
  assert.equal(calls[1].body.contents[0].parts[0].text, 'Halo semua.');
});

test('respons Interactions tanpa audio juga jatuh ke jalur lama', async () => {
  const calls = mockFetch([() => ({ ok: true, status: 200, json: async () => ({ steps: [] }) }), okGenerate]);
  const r = await run({ geminiStyle: 'bicara pelan' });
  assert.equal(r.status, 200);
  assert.equal(r.json.styleApplied, false);
  assert.equal(calls.length, 2);
});

test('tanpa gaya: hanya generateContent, naskah apa adanya', async () => {
  const calls = mockFetch([okGenerate]);
  const r = await run({ style: 'netral' });
  assert.equal(r.status, 200);
  assert.equal(r.json.styleApplied, false);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /:generateContent$/);
  assert.equal(calls[0].body.contents[0].parts[0].text, 'Halo semua.');
});

test('pratinjau juga membawa styleApplied dan mengembalikan WAV', async () => {
  mockFetch([okInteractions]);
  const r = await run({ preview: true, style: 'tenang' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.styleApplied, true);
  assert.ok(r.json.wavBase64 && r.json.wavBase64.length > 100);
});

const failGenerate = () => ({ ok: false, status: 500, text: async () => 'boom' });

test('mode per adegan: tiap adegan dapat gaya sendiri, digabung dengan jeda, satu unggahan', async () => {
  uploads.length = 0;
  mockFetch([okInteractions, okGenerate]);
  const r = await run({ contentId: CID, scenes: [{ text: 'Satu.', style: 'ceria' }, { text: 'Dua.', style: 'netral' }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.styleApplied, [true, false]);
  assert.equal(r.json.scenes, 2);
  assert.equal(uploads.length, 1);
  // header 44 + pcm adegan 1 (24000) + jeda 0,6 dtk (28800) + pcm adegan 2 (24000)
  assert.equal(uploads[0].body.length, 44 + 24000 + 28800 + 24000);
});

test('mode per adegan: satu adegan gagal membuat seluruh permintaan gagal, tanpa unggahan', async () => {
  uploads.length = 0;
  mockFetch([failInteractions, failGenerate, failGenerate]);
  const r = await run({ contentId: CID, scenes: [{ text: 'Satu.', style: 'ceria' }, { text: 'Dua.' }] });
  assert.equal(r.status, 502);
  assert.equal(uploads.length, 0);
});
