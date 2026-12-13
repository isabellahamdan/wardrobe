import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/chat.js';

const VALID_BODY = {
  model: 'claude-sonnet-5-5',
  max_tokens: 400,
  system: 'You are a stylist.',
  messages: [{ role: 'user', content: 'Hello' }],
};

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
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
    },
    body: structuredClone(VALID_BODY),
    ...overrides,
  };
}

let fetchCalls;
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  delete process.env.ALLOWED_ORIGINS;
  fetchCalls = [];
  globalThis.fetch = async (url, options) => {
    fetchCalls.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ content: [{ type: 'text', text: 'hi' }] }),
    };
  };
});

test('valid same-origin request is forwarded with only allowed fields', async () => {
  const req = mockReq();
  req.body.temperature = 0.5;
  req.body.tools = [{ name: 'evil' }];
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(fetchCalls.length, 1);
  const sent = JSON.parse(fetchCalls[0].options.body);
  assert.deepEqual(Object.keys(sent).sort(), ['max_tokens', 'messages', 'model', 'system']);
  assert.equal(sent.model, 'claude-sonnet-5-5');
  assert.equal(res.headers['access-control-allow-origin'], undefined);
});

test('cross-origin request is rejected before calling Anthropic', async () => {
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

test('retired / non-allowlisted model is rejected', async () => {
  const req = mockReq();
  req.body.model = 'claude-sonnet-4-5-20250929';
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 400);
  assert.equal(fetchCalls.length, 0);
});

test('max_tokens above the app cap is rejected', async () => {
  const req = mockReq();
  req.body.max_tokens = 100000;
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 400);
});

test('invalid JSON string body is a 400, not a 500', async () => {
  const res = mockRes();
  await handler(mockReq({ body: '{not json' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'invalid_json');
});

test('oversized image is rejected', async () => {
  const req = mockReq();
  req.body.messages = [{
    role: 'user',
    content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'A'.repeat(4_000_001) } }],
  }];
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 400);
});

test('missing API key is a distinct server-configuration error', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.code, 'server_configuration');
  assert.equal(fetchCalls.length, 0);
});

test('upstream error status and message are propagated, not masked as 200', async () => {
  globalThis.fetch = async () => ({
    ok: false,
    status: 429,
    json: async () => ({ type: 'error', error: { type: 'rate_limit_error', message: 'Slow down' } }),
  });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 429);
  assert.equal(res.body.error, 'Slow down');
  assert.equal(res.body.code, 'rate_limit_error');
});

test('upstream network failure is a 502', async () => {
  globalThis.fetch = async () => { throw new Error('socket hang up'); };
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.code, 'upstream_unreachable');
});

test('localhost dev origin on another port is allowed', async () => {
  const req = mockReq();
  req.headers.host = 'localhost:3000';
  req.headers.origin = 'http://localhost:5173';
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 200);
});
