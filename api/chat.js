// Wardrobe AI proxy.
//
// Security model: this endpoint is only for the Wardrobe app itself.
// - Same-origin requests only (Origin/Referer host must match the Host the
//   request was made to, or an origin listed in ALLOWED_ORIGINS).
// - POST with a JSON body only; no CORS headers are emitted, so other
//   websites cannot call it from a browser.
// - The request shape is validated and only the fields the app actually
//   uses are forwarded to Anthropic, with caps on model, max_tokens,
//   message count/size, and image size.
// - Upstream errors are propagated with their real HTTP status instead of
//   being masked as 200, so failures are visible in the app.
//
// Note: same-origin checks stop other websites from using this endpoint
// from a visitor's browser; they are not authentication. Anyone who can
// reach the deployment can still craft a request with matching headers.
// The caps below bound the cost of any single request. If stronger
// protection is ever needed, put the deployment behind real auth
// (e.g. Vercel deployment protection) or add a shared-secret check.

const ALLOWED_MODELS = new Set(['claude-sonnet-5-5']);
const MAX_TOKENS_CAP = 6000; // largest value the app requests
const MAX_BODY_CHARS = 6_000_000;
const MAX_MESSAGES = 100;
const MAX_SYSTEM_CHARS = 50_000;
const MAX_TEXT_CHARS_PER_BLOCK = 200_000;
const MAX_TOTAL_TEXT_CHARS = 500_000;
const MAX_IMAGES_PER_REQUEST = 4;
const MAX_IMAGE_BASE64_CHARS = 4_000_000; // ~3 MB decoded
const ALLOWED_IMAGE_MEDIA_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
]);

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
    // Local development: page and API on different localhost ports.
    return isLocalHost(candidateHost) && isLocalHost(requestHost);
  });
}

function validateBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'Request body must be a JSON object.';
  }
  if (!ALLOWED_MODELS.has(body.model)) {
    return 'Model is not allowed.';
  }
  if (!Number.isInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > MAX_TOKENS_CAP) {
    return `max_tokens must be an integer between 1 and ${MAX_TOKENS_CAP}.`;
  }
  if (body.system !== undefined && (typeof body.system !== 'string' || body.system.length > MAX_SYSTEM_CHARS)) {
    return 'system must be a string within the size limit.';
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > MAX_MESSAGES) {
    return `messages must be an array of 1 to ${MAX_MESSAGES} messages.`;
  }

  let totalTextChars = 0;
  let imageCount = 0;

  for (const message of body.messages) {
    if (!message || typeof message !== 'object') return 'Each message must be an object.';
    if (message.role !== 'user' && message.role !== 'assistant') {
      return 'Message role must be "user" or "assistant".';
    }
    const blocks = typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : message.content;
    if (!Array.isArray(blocks) || blocks.length === 0) {
      return 'Message content must be a string or a non-empty array of blocks.';
    }
    for (const block of blocks) {
      if (!block || typeof block !== 'object') return 'Content blocks must be objects.';
      if (block.type === 'text') {
        if (typeof block.text !== 'string' || block.text.length > MAX_TEXT_CHARS_PER_BLOCK) {
          return 'Text blocks must be strings within the size limit.';
        }
        totalTextChars += block.text.length;
        if (totalTextChars > MAX_TOTAL_TEXT_CHARS) return 'Total message text exceeds the size limit.';
      } else if (block.type === 'image') {
        imageCount += 1;
        if (imageCount > MAX_IMAGES_PER_REQUEST) return 'Too many images in one request.';
        const source = block.source;
        if (!source || source.type !== 'base64' || !ALLOWED_IMAGE_MEDIA_TYPES.has(source.media_type)) {
          return 'Images must be base64 with an allowed media type.';
        }
        if (typeof source.data !== 'string' || source.data.length === 0 || source.data.length > MAX_IMAGE_BASE64_CHARS) {
          return 'Image data exceeds the size limit.';
        }
      } else {
        return `Content block type "${block.type}" is not allowed.`;
      }
    }
  }
  return null;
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

  const contentType = headerValue(req, 'content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return sendError(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
  }

  let body = req.body;
  if (typeof body === 'string') {
    if (body.length > MAX_BODY_CHARS) {
      return sendError(res, 413, 'payload_too_large', 'Request body is too large.');
    }
    try {
      body = JSON.parse(body);
    } catch {
      return sendError(res, 400, 'invalid_json', 'Request body is not valid JSON.');
    }
  }
  if (body && JSON.stringify(body).length > MAX_BODY_CHARS) {
    return sendError(res, 413, 'payload_too_large', 'Request body is too large.');
  }

  const validationError = validateBody(body);
  if (validationError) {
    return sendError(res, 400, 'invalid_request', validationError);
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return sendError(res, 500, 'server_configuration', 'AI service is not configured.');
  }

  // Forward only the fields the app uses; drop anything else.
  const upstreamBody = {
    model: body.model,
    max_tokens: body.max_tokens,
    messages: body.messages,
  };
  if (body.system !== undefined) upstreamBody.system = body.system;

  let response;
  try {
    response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(upstreamBody),
    });
  } catch {
    return sendError(res, 502, 'upstream_unreachable', 'Could not reach the AI service. Please try again.');
  }

  let data;
  try {
    data = await response.json();
  } catch {
    return sendError(res, 502, 'upstream_invalid_response', 'The AI service returned an unreadable response.');
  }

  if (!response.ok) {
    const upstreamError = data && typeof data === 'object' ? data.error : null;
    const message =
      (upstreamError && typeof upstreamError.message === 'string' && upstreamError.message) ||
      'The AI service returned an error.';
    const code =
      (upstreamError && typeof upstreamError.type === 'string' && upstreamError.type) || 'upstream_error';
    return sendError(res, response.status, code, message);
  }

  return res.status(200).json(data);
}
