import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import handler, { __test } from '../api/redescribe.js';

const { selectCandidates, runServerBatch, isAuthorizedCron, isAuthorizedChain,
        chainToken, MAX_ITEMS_PER_BATCH } = __test;

const richLook = { id: 'l1', photo_type: 'Full Outfit', description: JSON.stringify({
  description: 'Black fitted knit tucked into burgundy wide-leg trousers with loafers',
  pieces: [
    { category: 'Top', description: 'black fitted ribbed knit, long sleeves' },
    { category: 'Bottom', description: 'burgundy wide-leg tailored trousers, full length' },
    { category: 'Shoes', description: 'black leather loafers' }],
  colors: ['black', 'burgundy'], silhouette: 'defined waist, long wide leg',
  formula: 'fitted knit + wide-leg trousers', mood: 'polished work, mild season',
  style_notes: 'burgundy grounded by black, belt defines waist', rich_v: 1 }) };
const vagueLook = { id: 'l2', photo_type: 'Full Outfit', description: 'Nice outfit' };
const vaguePiece = { id: 'p1', photo_type: 'Individual Piece', description: 'Black top | Top' };

function mockRes() {
  return {
    statusCode: null, body: null, headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  delete process.env.CRON_SECRET;
});

test('server selection: vague in, rich out, looks before pieces', () => {
  const sel = selectCandidates([vaguePiece, richLook, vagueLook]);
  assert.equal(sel.candidates.map((r) => r.id).join(','), 'l2,p1');
  assert.equal(sel.skippedRich, 1);
});

test('batch bound: at most MAX_ITEMS_PER_BATCH even if more requested', async () => {
  const candidates = Array.from({ length: 30 }, (_, i) => ({ id: 'r' + i }));
  let calls = 0;
  const summary = await runServerBatch({
    candidates, maxItems: 999,
    processItem: async () => { calls += 1; return 'done'; },
  });
  assert.equal(calls, MAX_ITEMS_PER_BATCH);
  assert.equal(summary.improved, MAX_ITEMS_PER_BATCH);
  assert.equal(summary.remaining, 30 - MAX_ITEMS_PER_BATCH);
});

test('per-item failure isolation: one bad photo does not stop the batch', async () => {
  const summary = await runServerBatch({
    candidates: [{ id: 'a' }, { id: 'bad' }, { id: 'c' }, { id: 'noimg' }],
    processItem: async (row) => {
      if (row.id === 'bad') throw new Error('Photo download failed (404)');
      if (row.id === 'noimg') return 'no-image';
      return 'done';
    },
  });
  assert.equal(summary.improved, 2);
  assert.equal(summary.failed, 1);
  assert.equal(summary.skippedNoImage, 1);
  assert.match(summary.lastError, /404/);
  assert.equal(summary.remaining, 1); // only the failed one still needs work
});

test('time budget: stops starting new photos near the function cap', async () => {
  let t = 0;
  const summary = await runServerBatch({
    candidates: Array.from({ length: 8 }, (_, i) => ({ id: 'r' + i })),
    now: () => t,
    processItem: async () => { t += 20_000; return 'done'; },
  });
  assert.equal(summary.improved, 2); // 0s, 20s start; 40s > cutoff
  assert.ok(summary.remaining > 0);
});

test('cron auth: refuses without CRON_SECRET, accepts only the bearer secret', async () => {
  let res = mockRes();
  await handler({ method: 'GET', headers: { host: 'wardrobe.example.com' } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'cron_not_configured');

  process.env.CRON_SECRET = 's3cret-test';
  assert.equal(isAuthorizedCron({ headers: { authorization: 'Bearer s3cret-test' } }), true);
  assert.equal(isAuthorizedCron({ headers: { authorization: 'Bearer wrong' } }), false);
  assert.equal(isAuthorizedCron({ headers: {} }), false);

  res = mockRes();
  await handler({ method: 'GET', headers: { host: 'wardrobe.example.com', authorization: 'Bearer wrong' } }, res);
  assert.equal(res.statusCode, 401);
});

test('chain token: internal HMAC verifies, forged token does not', () => {
  const good = { headers: { 'x-redescribe-token': chainToken(Date.now()) } };
  assert.equal(isAuthorizedChain(good), true);
  assert.equal(isAuthorizedChain({ headers: { 'x-redescribe-token': 'forged' } }), false);
  assert.equal(isAuthorizedChain({ headers: {} }), false);
});

test('manual POST guard: cross-origin rejected before any work', async () => {
  const res = mockRes();
  await handler({
    method: 'POST',
    headers: { host: 'wardrobe.example.com', origin: 'https://evil.example.com', 'sec-fetch-site': 'cross-site' },
    body: {},
  }, res);
  assert.equal(res.statusCode, 403);
});

test('handler end-to-end (mocked fetch): improves, updates, chains while progress', async () => {
  const rows = [
    { id: 'l2', photo_type: 'Full Outfit', description: 'Nice outfit', image_url: 'https://img.example.com/l2.jpg' },
    richLook,
  ];
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', headers: options.headers || {} });
    if (String(url).includes('/rest/v1/outfits?select=id,photo_type')) {
      return { ok: true, status: 200, json: async () => rows };
    }
    if (String(url) === 'https://img.example.com/l2.jpg') {
      return { ok: true, status: 200, headers: { get: () => 'image/jpeg' },
               arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    }
    if (String(url).includes('api.anthropic.com')) {
      return { ok: true, status: 200, json: async () => ({ content: [{ text: JSON.stringify({
        description: 'Red floral midi dress with black sandals',
        pieces: [{ category: 'Dress', description: 'red floral satin midi dress' }],
        colors: ['red', 'black'], silhouette: 'fitted waist', formula: 'dress + sandals',
        mood: 'evening warm', style_notes: 'one statement print' }) }] }) };
    }
    if (String(url).includes('/rest/v1/outfits?id=eq.l2')) {
      assert.equal(options.method, 'PATCH');
      const body = JSON.parse(options.body);
      assert.equal(JSON.parse(body.description).rich_v, 1);
      return { ok: true, status: 200, json: async () => [{ id: 'l2' }] };
    }
    throw new Error('unexpected fetch ' + url);
  };
  try {
    const res = mockRes();
    await handler({
      method: 'POST',
      headers: { host: 'wardrobe.example.com', origin: 'https://wardrobe.example.com', 'sec-fetch-site': 'same-origin' },
      body: {},
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.improved, 1);
    assert.equal(res.body.remaining, 0);
    assert.equal(res.body.alreadyDetailed, 1);
    assert.equal(res.body.chained, false); // nothing left, no chain
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('vercel.json: daily cron (Hobby-safe) + 60s function cap', () => {
  const cfg = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(cfg.crons, [{ path: '/api/redescribe', schedule: '0 3 * * *' }]);
  assert.equal(cfg.functions['api/redescribe.js'].maxDuration, 60);
});
