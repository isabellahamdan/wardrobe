// Wardrobe voice-note transcription proxy (Deepgram).
//
// Isabella records a complete voice note in the app (pauses and all) and
// the finished audio is transcribed in one go, like a WhatsApp voice note.
// Live browser dictation ended whenever she paused to think.
//
// Security model mirrors api/chat.js:
// - Same-origin requests only (Origin/Referer host must match the Host the
//   request was made to, or an origin listed in ALLOWED_ORIGINS).
// - POST with a raw audio body only; no CORS headers are emitted.
// - Content-type allowlist and a ~4 MB body cap (under Vercel's 4.5 MB
//   serverless limit) bound the cost of any single request.
// - The Deepgram key lives server-side in DEEPGRAM_API_KEY only.
// - Audio is forwarded to Deepgram's EU endpoint with mip_opt_out=true
//   hardcoded: zero data retention, never used for model improvement.
//   Audio is never logged or stored here.
// - Upstream errors are propagated with their real HTTP status.
//
// Note: same-origin checks are not authentication (see api/chat.js).

export const config = { api: { bodyParser: false } };

const MAX_BODY_BYTES = 4_000_000; // under Vercel's 4.5 MB function limit
const ALLOWED_AUDIO_TYPES = new Set([
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
]);

// EU endpoint, multilingual (English + Portuguese code-switching),
// mip_opt_out=true is a privacy requirement: do not remove.
const DEEPGRAM_URL =
  'https://api.eu.deepgram.com/v1/listen?model=nova-3&language=multi' +
  '&language_hint=en&language_hint=pt&smart_format=true&mip_opt_out=true';

function sendError(res, status, code, message) {
  res.status(status).json({ error: message, code });
}

function headerValue(req, name) {
  const value = req.headers && req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function hostOf(urlValue) {
  try {
    return new URL(urlValue).host.toLowerCase();
  } catch {
    return null;
  }
}

function isLocalHost(host) {
  if (!host) return false;
  const hostname = host.split(':')[0];
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function isAllowedOrigin(req) {
  const forwardedHost = headerValue(req, 'x-forwarded-host');
  const requestHost = (
    (forwardedHost && forwardedHost.split(',')[0].trim()) ||
    headerValue(req, 'host') ||
    ''
  ).toLowerCase();
  if (!requestHost) return false;

  const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const candidates = [headerValue(req, 'origin'), headerValue(req, 'referer')].filter(Boolean);
  if (candidates.length === 0) return false;

  return candidates.some((candidate) => {
    if (allowedOrigins.includes(candidate)) return true;
    const candidateHost = hostOf(candidate);
    if (!candidateHost) return false;
    if (candidateHost === requestHost) return true;
    return isLocalHost(candidateHost) && isLocalHost(requestHost);
  });
}

// Read the raw audio body. With bodyParser disabled the request is a
// stream; tests may pass a Buffer/string body directly.
async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body);
  if (req.body instanceof Uint8Array) return Buffer.from(req.body);

  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      const err = new Error('payload_too_large');
      err.code = 'payload_too_large';
      throw err;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'method_not_allowed', 'Only POST is allowed.');
  }

  const secFetchSite = headerValue(req, 'sec-fetch-site');
  if (secFetchSite && !['same-origin', 'same-site', 'none'].includes(secFetchSite)) {
    return sendError(res, 403, 'cross_site_forbidden', 'Cross-site requests are not allowed.');
  }
  if (!isAllowedOrigin(req)) {
    return sendError(res, 403, 'origin_forbidden', 'Requests are only accepted from the Wardrobe app itself.');
  }

  const contentType = (headerValue(req, 'content-type') || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!ALLOWED_AUDIO_TYPES.has(contentType)) {
    return sendError(res, 415, 'unsupported_media_type', 'Content-Type must be a supported audio type.');
  }

  const declaredLength = Number(headerValue(req, 'content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return sendError(res, 413, 'payload_too_large', 'Recording is too large. Please keep voice notes under 2 minutes.');
  }

  if (!process.env.DEEPGRAM_API_KEY) {
    return sendError(res, 500, 'server_configuration', 'Voice transcription is not configured.');
  }

  let audio;
  try {
    audio = await readRawBody(req);
  } catch (err) {
    if (err && err.code === 'payload_too_large') {
      return sendError(res, 413, 'payload_too_large', 'Recording is too large. Please keep voice notes under 2 minutes.');
    }
    return sendError(res, 400, 'invalid_body', 'Could not read the recording.');
  }
  if (!audio || audio.length === 0) {
    return sendError(res, 400, 'empty_body', 'Recording was empty.');
  }
  if (audio.length > MAX_BODY_BYTES) {
    return sendError(res, 413, 'payload_too_large', 'Recording is too large. Please keep voice notes under 2 minutes.');
  }

  let response;
  try {
    response = await fetch(DEEPGRAM_URL, {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`,
      },
      body: audio,
    });
  } catch {
    return sendError(res, 502, 'upstream_unreachable', 'Could not reach the transcription service. Please try again.');
  }

  let data;
  try {
    data = await response.json();
  } catch {
    return sendError(res, 502, 'upstream_invalid_response', 'The transcription service returned an unreadable response.');
  }

  if (!response.ok) {
    const message =
      (data && typeof data === 'object' && typeof data.err_msg === 'string' && data.err_msg) ||
      (data && typeof data === 'object' && typeof data.message === 'string' && data.message) ||
      'The transcription service returned an error.';
    const code =
      (data && typeof data === 'object' && typeof data.err_code === 'string' && data.err_code) ||
      'upstream_error';
    return sendError(res, response.status, code, message);
  }

  const transcript =
    data &&
    data.results &&
    Array.isArray(data.results.channels) &&
    data.results.channels[0] &&
    Array.isArray(data.results.channels[0].alternatives) &&
    data.results.channels[0].alternatives[0] &&
    typeof data.results.channels[0].alternatives[0].transcript === 'string'
      ? data.results.channels[0].alternatives[0].transcript
      : '';

  return res.status(200).json({ text: transcript.trim() });
}
