// Tests for api/transcribe.js (Deepgram voice-note transcription) and the
// record-then-transcribe client wiring in index.html.
// No real Deepgram calls: fetch is mocked, the key is fake.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import handler from '../api/transcribe.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const AUDIO = Buffer.from('fake-audio-bytes');

function mockRes() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    end() { return this; },
  };
}

function mockReq(overrides = {}) {
  return {
    method: 'POST',
    headers: {
      host: 'wardrobe.example.com',
      origin: 'https://wardrobe.example.com',
      'content-type': 'audio/mp4',
      'sec-fetch-site': 'same-origin',
    },
    body: AUDIO,
    ...overrides,
  };
}

let fetchCalls;
beforeEach(() => {
  process.env.DEEPGRAM_API_KEY = 'test-key-not-real';
  delete process.env.ALLOWED_ORIGINS;
  fetchCalls = [];
  globalThis.fetch = async (url, options) => {
    fetchCalls.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        results: { channels: [{ alternatives: [{ transcript: '  I want a red dress, por favor  ' }] }] },
      }),
    };
  };
});

test('valid same-origin audio is transcribed via EU endpoint with mip_opt_out', async () => {
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.text, 'I want a red dress, por favor');
  assert.equal(fetchCalls.length, 1);
  const url = fetchCalls[0].url;
  assert.ok(url.startsWith('https://api.eu.deepgram.com/v1/listen?'), 'EU host');
  assert.match(url, /model=nova-3/);
  assert.match(url, /language=multi/);
  assert.match(url, /language_hint=en/);
  assert.match(url, /language_hint=pt/);
  assert.match(url, /mip_opt_out=true/, 'zero-retention flag hardcoded');
  assert.equal(fetchCalls[0].options.headers.Authorization, 'Token test-key-not-real');
  assert.equal(fetchCalls[0].options.headers['Content-Type'], 'audio/mp4');
  assert.equal(fetchCalls[0].options.body, AUDIO, 'raw audio forwarded, not base64');
  assert.equal(res.headers['access-control-allow-origin'], undefined);
});

test('codecs parameter is stripped from content type', async () => {
  const req = mockReq();
  req.headers['content-type'] = 'audio/webm;codecs=opus';
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(fetchCalls[0].options.headers['Content-Type'], 'audio/webm');
});

test('cross-origin request is rejected before calling Deepgram', async () => {
  const req = mockReq();
  req.headers.origin = 'https://evil.example.com';
  req.headers['sec-fetch-site'] = 'cross-site';
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 403);
  assert.equal(fetchCalls.length, 0);
});

test('request without origin or referer is rejected', async () => {
  const req = mockReq();
  delete req.headers.origin;
  delete req.headers['sec-fetch-site'];
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 403);
  assert.equal(fetchCalls.length, 0);
});

test('non-POST is rejected', async () => {
  const res = mockRes();
  await handler(mockReq({ method: 'GET' }), res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'POST');
});

test('non-audio content type is rejected', async () => {
  const req = mockReq();
  req.headers['content-type'] = 'application/json';
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 415);
  assert.equal(fetchCalls.length, 0);
});

test('empty body is rejected', async () => {
  const res = mockRes();
  await handler(mockReq({ body: Buffer.alloc(0) }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'empty_body');
  assert.equal(fetchCalls.length, 0);
});

test('oversize body is rejected (declared and actual)', async () => {
  const req = mockReq();
  req.headers['content-length'] = '5000000';
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 413);

  const res2 = mockRes();
  await handler(mockReq({ body: Buffer.alloc(4_000_001) }), res2);
  assert.equal(res2.statusCode, 413);
  assert.equal(fetchCalls.length, 0);
});

test('streamed body is read raw (bodyParser disabled path)', async () => {
  async function* stream() { yield Buffer.from('chunk1-'); yield Buffer.from('chunk2'); }
  const req = mockReq();
  delete req.body;
  Object.assign(req, stream());
  // handler iterates req itself; make req async-iterable
  req[Symbol.asyncIterator] = async function* () {
    yield Buffer.from('chunk1-');
    yield Buffer.from('chunk2');
  };
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(fetchCalls[0].options.body.toString(), 'chunk1-chunk2');
});

test('missing API key is a distinct server-configuration error', async () => {
  delete process.env.DEEPGRAM_API_KEY;
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.code, 'server_configuration');
  assert.equal(fetchCalls.length, 0);
});

test('upstream error status and message are propagated, not masked as 200', async () => {
  globalThis.fetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ err_code: 'INVALID_AUTH', err_msg: 'Invalid credentials.' }),
  });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error, 'Invalid credentials.');
  assert.equal(res.body.code, 'INVALID_AUTH');
});

test('upstream network failure is a 502', async () => {
  globalThis.fetch = async () => { throw new Error('socket hang up'); };
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.code, 'upstream_unreachable');
});

test('client: record-then-transcribe wiring with dictation fallback', () => {
  assert.match(html, /function startVoiceNote\(/);
  assert.match(html, /getUserMedia\(\{audio:true\}\)/);
  assert.match(html, /isTypeSupported/);
  assert.match(html, /'audio\/mp4','audio\/webm;codecs=opus'/);
  assert.match(html, /VOICE_NOTE_MAX_MS=120000/);
  assert.match(html, /VOICE_NOTE_MAX_BYTES=3500000/);
  assert.match(html, /fetch\('\/api\/transcribe'/);
  assert.match(html, /Retry transcription/);
  assert.match(html, /Use live dictation/);
  assert.match(html, /function toggleMicForTextareaDictation\(/);
  assert.match(html, /function toggleMicForFeedbackDictation\(/);
  assert.match(html, /function toggleMicForSearchDictation\(/, 'search dictation is fallback-only');
  assert.doesNotMatch(html, /DEEPGRAM_API_KEY/, 'no key name/value in client');
});

// ── All mics record-then-transcribe (Style Me voice / Travel / Plan / search) ──
import vm from 'node:vm';

test('client: every getSpeechRecognition call site is fallback-only dictation', () => {
  const dictationFns = [
    'toggleMicForTextareaDictation', 'toggleMicForSearchDictation',
    'toggleMicForFeedbackDictation', 'startVoiceListeningDictation',
    'startTravelVoiceDictation', 'startPlanVoiceDictation',
  ];
  for (const fn of dictationFns) assert.match(html, new RegExp('function ' + fn + '\\('), fn);
  // Each SpeechRec lookup must lie inside one of those dictation functions:
  // check the nearest preceding function declaration.
  const fnDecls = [...html.matchAll(/^function (\w+)\(/gm)].map((m) => ({ name: m[1], at: m.index }));
  const lookups = [...html.matchAll(/var SpeechRec=getSpeechRecognition\(\)/g)];
  assert.equal(lookups.length, dictationFns.length);
  for (const look of lookups) {
    const enclosing = [...fnDecls].reverse().find((f) => f.at < look.index);
    assert.ok(dictationFns.includes(enclosing.name),
      `SpeechRecognition lookup in ${enclosing.name} must be fallback-only`);
  }
  // Primary paths route through the recorder.
  for (const kind of ['voiceMode', 'travel', 'plan', 'search']) {
    assert.match(html, new RegExp("startVoiceNote\\('" + kind + "'"), kind + ' uses recorder');
  }
  assert.match(html, /function toggleMicForSearch\(/, 'search mic converted');
  assert.match(html, /interpretVoiceRequest\(voiceModeTranscript\)/);
  assert.match(html, /parseTravelVoice\(travelVoiceAccumulated\)/);
  assert.match(html, /parsePlanVoice\(planVoiceAccumulated\)/);
});

function makeRecorderEnv() {
  const elements = {};
  const el = (id) => (elements[id] ||= {
    id, value: '', textContent: '', placeholder: 'orig', style: {},
    classList: { add() {}, remove() {} },
    parentNode: { insertBefore() {}, removeChild() {} }, appendChild() {}, nextSibling: null,
    dispatchEvent() {},
  });
  const calls = { interpret: [], travel: [], plan: [], search: [], fetch: [] };
  class FakeRecorder {
    constructor(stream, opts) { this.mimeType = (opts && opts.mimeType) || 'audio/mp4'; this.state = 'inactive'; }
    static isTypeSupported() { return true; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      if (this.ondataavailable) this.ondataavailable({ data: new Blob(['audio']) });
      if (this.onstop) this.onstop();
    }
  }
  const ctx = {
    console, Blob, Event: class { constructor(type) { this.type = type; } },
    document: { getElementById: el, createElement: () => el('created-' + Math.random()) },
    window: {},
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
    MediaRecorder: FakeRecorder,
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    fetch: async (url) => {
      calls.fetch.push(url);
      return { ok: true, status: 200, json: async () => ({ text: 'night out, trenchcoat, por favor' }) };
    },
    interpretVoiceRequest: (t) => calls.interpret.push(t),
    parseTravelVoice: (t) => calls.travel.push(t),
    parsePlanVoice: (t) => calls.plan.push(t),
    checkTravelReady() {},
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  const seg = (from, to) => {
    const a = html.indexOf(from), b = html.indexOf(to, a);
    assert.ok(a > 0 && b > a, from);
    return html.slice(a, b);
  };
  const code = 'var travelVoiceRec=null;var travelVoiceActive=false;var travelVoiceAccumulated="";'
    + 'var planVoiceRec=null;var planVoiceActive=false;var planVoiceAccumulated="";\n'
    + seg('var voiceRecognition=null', '// ── VOICE MODE')
    + seg('function voiceModeResetUi', 'async function interpretVoiceRequest')
    + seg('function startTravelVoice()', 'function startTravelVoiceDictation()')
    + seg('function startPlanVoice()', 'function startPlanVoiceDictation()');
  vm.runInContext(code, ctx);
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return { ctx, elements, calls, flush };
}

test('Style Me voice mode: record, pause, stop -> transcript reaches interpret flow', async () => {
  const { ctx, elements, calls, flush } = makeRecorderEnv();
  ctx.handleVoiceMicTap();
  await flush();
  assert.match(elements['voice-listening-label'].textContent, /Recording 0:0\d/);
  assert.equal(elements['voice-done-btn'].style.display, 'block');
  ctx.handleVoiceMicTap(); // tap mic again to stop (after a long pause)
  await flush();
  assert.deepEqual(calls.fetch, ['/api/transcribe']);
  assert.deepEqual(calls.interpret, ['night out, trenchcoat, por favor']);
  assert.equal(ctx.voiceModeTranscript, 'night out, trenchcoat, por favor');
});

test('Travel, Plan and search mics: transcript reaches their parse/result flow', async () => {
  const { ctx, elements, calls, flush } = makeRecorderEnv();
  ctx.startTravelVoice(); await flush();
  assert.match(elements['travel-voice-status'].textContent, /Recording/);
  ctx.startTravelVoice(); await flush();
  assert.deepEqual(calls.travel, ['night out, trenchcoat, por favor']);

  ctx.startPlanVoice(); await flush();
  assert.match(elements['plan-voice-status'].textContent, /Recording/);
  ctx.stopVoiceNote(); await flush();
  assert.deepEqual(calls.plan, ['night out, trenchcoat, por favor']);

  ctx.toggleMicForSearch('archive-search-input', 'archive-search-mic', (v) => calls.search.push(v));
  await flush();
  assert.match(elements['archive-search-input'].placeholder, /Recording/);
  ctx.toggleMicForSearch('archive-search-input', 'archive-search-mic', (v) => calls.search.push(v));
  await flush();
  assert.equal(elements['archive-search-input'].value, 'night out, trenchcoat, por favor');
  assert.deepEqual(calls.search, ['night out, trenchcoat, por favor']);
  assert.equal(elements['archive-search-input'].placeholder, 'orig');
  assert.equal(calls.fetch.length, 3);
});
