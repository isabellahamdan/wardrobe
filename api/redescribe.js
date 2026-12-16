// Wardrobe background re-description.
//
// Isabella, 2026-12-16: leaving the website stopped the in-page batch, so
// improving descriptions must run on the server, not in her browser tab.
//
// How it runs:
// - Daily Vercel Cron (vercel.json) GETs this endpoint. Vercel sends
//   "Authorization: Bearer <CRON_SECRET>" when that env var is set; without
//   CRON_SECRET the GET path refuses to run, so nobody can trigger AI spend
//   by visiting the URL.
// - The app also GETs ?status=1 same-origin for the passive one-line
//   "N to improve / All caught up" count in Archive. Read-only: one
//   archive read, no AI call, no CRON_SECRET needed, nothing scheduled.
// - The app's Improve button POSTs here same-origin (same guard as
//   api/chat.js). The handler answers 202 immediately and does the batch
//   AFTER the response via Vercel waitUntil, so Safari never waits on a
//   long fetch (the previous version held the POST open for the whole
//   ~45s batch; Isabella's phone killed it with "Load failed").
// - Each invocation processes a small bounded batch (Hobby function cap),
//   then, if photos remain and this batch made progress, triggers the next
//   invocation itself with a short-lived internal token (HMAC keyed by the
//   server-only Anthropic key, never exposed). The chain stops when the
//   archive is caught up, when a batch makes no progress (permanently
//   failing photos wait for the daily cron / next tap), or at a depth cap.
//   If the platform ever kills a chained invocation, nothing is lost:
//   improved descriptions are already saved and the next cron/tap resumes
//   exactly where it left off, because selection is by description richness.
//
// Data access: the browser app already reads/updates outfits with the
// public anon key (RLS allows it), so the server reuses the same project
// URL/anon key as defaults - no new Supabase setup. Env vars override:
// SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY or SUPABASE_KEY if she ever
// tightens RLS. ANTHROPIC_API_KEY is already configured for api/chat.js.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { waitUntil } from '@vercel/functions';

const MODEL = 'claude-sonnet-5-5';
const RICH_VERSION = 1;
const MAX_ITEMS_PER_BATCH = 8;
const TIME_BUDGET_MS = 45_000; // stay inside the 60s Hobby function cap
const START_NEXT_CUTOFF_MS = 32_000; // don't start a photo we can't finish
const MAX_CHAIN_DEPTH = 60;
const MAX_IMAGE_BYTES = 3_500_000;
const DEFAULT_SUPABASE_URL = 'https://yuxrzkqnyretndegkbip.supabase.co';
// Public anon key, identical to the one already shipped in index.html.
const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl1eHJ6a3FueXJldG5kZWdrYmlwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk2NDYwOTYsImV4cCI6MjA5NTIyMjA5Nn0.szoFwVC6qsxdehJuoHaNgz79wYw5gqkydoUskGRFYOY';
const ALLOWED_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

// ---------- selection (mirrors the client richness scoring) ----------
function isPiece(row) {
  return !!row && String(row.photo_type || '').trim().toLowerCase() === 'individual piece';
}
function parseDescriptionJson(desc) {
  try {
    const p = JSON.parse(String(desc || ''));
    return p && typeof p === 'object' ? p : null;
  } catch {
    return null;
  }
}
function descriptionRichness(row) {
  const desc = String((row && row.description) || '').trim();
  if (!desc) return 0;
  if (isPiece(row)) {
    const parts = desc.split('|').map((x) => x.trim()).filter(Boolean);
    let score = 0;
    if (parts.length >= 2) score += 1;
    if (desc.length >= 60) score += 1;
    if (desc.length >= 120) score += 2;
    if (parts.length >= 4 && parts[3].length >= 50) score += 3;
    if (/\b(black|white|burgundy|navy|red|green|olive|pink|blue|beige|brown|cream|floral|striped|leopard)\b/i.test(desc)) score += 1;
    if (/\b(knit|linen|cotton|silk|satin|leather|wool|denim|lace|chiffon|crepe)\b/i.test(desc)) score += 1;
    return score;
  }
  const parsed = parseDescriptionJson(desc);
  if (!parsed) return desc.length >= 140 ? 4 : desc.length >= 70 ? 2 : 1;
  let s = 0;
  if (parsed.rich_v >= RICH_VERSION) s += 4;
  if (parsed.description && String(parsed.description).length >= 40) s += 2;
  const pieces = (parsed.pieces || []).filter(
    (x) => x && x.description && String(x.description).length >= 18 && x.description !== 'only if visible');
  if (pieces.length >= 2) s += 3;
  else if (pieces.length === 1) s += 1;
  if (parsed.colors && parsed.colors.length >= 2) s += 1;
  if (parsed.silhouette && String(parsed.silhouette).length >= 12) s += 1;
  if (parsed.formula && String(parsed.formula).length >= 10) s += 1;
  if (parsed.mood && String(parsed.mood).length >= 8) s += 1;
  if (parsed.style_notes && String(parsed.style_notes).length >= 20) s += 1;
  return s;
}
function isRichDescription(row) {
  return isPiece(row) ? descriptionRichness(row) >= 7 : descriptionRichness(row) >= 9;
}
function selectCandidates(rows) {
  const candidates = [];
  let skippedRich = 0;
  for (const row of rows || []) {
    if (!row || !row.id) continue;
    if (isRichDescription(row)) { skippedRich += 1; continue; }
    candidates.push(row);
  }
  // Mirror/full-outfit looks first: they teach combinations; pieces after.
  candidates.sort((a, b) => (isPiece(a) ? 1 : 0) - (isPiece(b) ? 1 : 0));
  return { candidates, skippedRich };
}
function buildRedescribedDescription(row, parsed) {
  if (!parsed || typeof parsed !== 'object') throw new Error('Empty analysis');
  if (isPiece(row)) {
    const old = String(row.description || '').split('|').map((x) => x.trim());
    const name = old[0] || parsed.name || 'Piece';
    const category = old[1] || parsed.category || '';
    const material = parsed.material || old[2] || '';
    let detail = [parsed.description || '', parsed.silhouette || '', parsed.style_notes || '']
      .map((x) => String(x).trim()).filter(Boolean).join('. ');
    if (parsed.colors && parsed.colors.length) detail += (detail ? '. ' : '') + 'Colors: ' + parsed.colors.join(', ');
    if (!detail) throw new Error('Empty piece analysis');
    return [name, category, material, detail].filter(Boolean).join(' | ');
  }
  const pieces = (parsed.pieces || []).filter(
    (x) => x && x.description && String(x.description).trim().length > 3 && x.description !== 'only if visible');
  if (!parsed.description && !pieces.length) throw new Error('Empty look analysis');
  return JSON.stringify({
    description: String(parsed.description || ''), pieces,
    colors: parsed.colors || [], silhouette: String(parsed.silhouette || ''),
    formula: String(parsed.formula || ''), mood: String(parsed.mood || ''),
    style_notes: String(parsed.style_notes || ''), rich_v: RICH_VERSION,
  });
}
function parseAnalysisJsonText(raw) {
  const text = String(raw || '').replace(/```json|```/g, '').trim();
  try { return JSON.parse(text); } catch { /* fall through */ }
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(text.slice(a, b + 1));
  throw new Error('Analysis reply was not JSON');
}
function richAnalysisSystem(piece) {
  return piece
    ? 'Fashion analyst cataloguing one wardrobe piece so the app can style it accurately. Describe ONLY what is visible - never invent fabric, brand or details. Respond ONLY in JSON: {"name":"[Color] [Material if visible] [Silhouette/Cut] [Item Type]","description":"detailed: exact color/pattern, fabric look, cut, sleeve/neckline/length, fit, texture, embellishment","category":"Top/Bottom/Dress/Shoes/Outerwear/Accessory/Bag/Jewellery","material":"visible material or empty","colors":["every color, dominant first"],\n'
      + '"seasons":["Warm","Mild","Cold/Rain","Winter"],\n'
      + '"confidence":"high|medium|low",\n'
      + '"uncertain_reason":"empty unless low confidence",\n'
      + '"silhouette":"fit, volume, length, waist/hem where relevant","style_notes":"what it pairs with, occasion/season it suits, statement or quiet"}'
    : 'Fashion analyst cataloguing a mirror photo of an outfit Isabella actually wore, so the app can learn her real combinations. Describe ONLY what is visible - never invent pieces, fabrics or details. Respond ONLY in JSON: {"description":"overall look in one vivid sentence","pieces":[{"category":"Top","description":"exact color, fabric, cut, sleeve and fit"},{"category":"Bottom","description":"exact color, fabric, cut and length"},{"category":"Dress","description":"only if she wears a dress"},{"category":"Shoes","description":"exact type, color, heel"},{"category":"Outerwear","description":"only if visible"},{"category":"Accessories","description":"only if visible: belt, bag, jewellery"}],"colors":["every color worn, dominant first"],"silhouette":"proportions: volume, length, waist definition (tuck/belt/fitted)","formula":"the outfit formula in a few words, e.g. fitted knit + wide-leg trousers + loafers","mood":"polished/relaxed/evening/etc and occasion/season it suits","style_notes":"color pairing and styling details worth learning from"}';
}

// ---------- auth ----------
function headerValue(req, name) {
  const value = req.headers && req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}
function isAuthorizedCron(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return safeEqual(headerValue(req, 'authorization') || '', 'Bearer ' + secret);
}
function chainToken(nowMs) {
  const hour = Math.floor((nowMs || Date.now()) / 3_600_000);
  return createHmac('sha256', process.env.ANTHROPIC_API_KEY || '')
    .update('redescribe-chain:' + hour).digest('hex');
}
function isAuthorizedChain(req) {
  if (!process.env.ANTHROPIC_API_KEY) return false;
  const given = headerValue(req, 'x-redescribe-token') || '';
  const now = Date.now();
  return safeEqual(given, chainToken(now)) || safeEqual(given, chainToken(now - 3_600_000));
}
function hostOf(urlValue) {
  try { return new URL(urlValue).host.toLowerCase(); } catch { return null; }
}
function isLocalHost(host) {
  if (!host) return false;
  const hostname = host.split(':')[0];
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}
function isAllowedOrigin(req) {
  const forwardedHost = headerValue(req, 'x-forwarded-host');
  const requestHost = ((forwardedHost && forwardedHost.split(',')[0].trim()) ||
    headerValue(req, 'host') || '').toLowerCase();
  if (!requestHost) return false;
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',').map((o) => o.trim()).filter(Boolean);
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

// ---------- bounded batch runner (injectable for tests) ----------
async function runServerBatch({ candidates, processItem, maxItems, timeBudgetMs, now }) {
  const clock = now || Date.now;
  const started = clock();
  const limit = Math.max(1, Math.min(maxItems || MAX_ITEMS_PER_BATCH, MAX_ITEMS_PER_BATCH));
  const summary = {
    total: candidates.length, processed: 0, improved: 0, failed: 0,
    skippedNoImage: 0, lastError: '',
  };
  for (const row of candidates) {
    if (summary.processed >= limit) break;
    const elapsed = clock() - started;
    if (summary.processed > 0 && elapsed > START_NEXT_CUTOFF_MS) break;
    if (elapsed > (timeBudgetMs || TIME_BUDGET_MS)) break;
    try {
      const result = await processItem(row);
      if (result === 'no-image') summary.skippedNoImage += 1;
      else summary.improved += 1;
    } catch (e) {
      summary.failed += 1;
      summary.lastError = String((e && e.message) || e || 'unknown error').slice(0, 160);
    }
    summary.processed += 1;
  }
  summary.remaining = Math.max(0, summary.total - summary.improved - summary.skippedNoImage);
  return summary;
}

// ---------- real data / AI wiring ----------
function supabaseConfig() {
  return {
    url: (process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/$/, ''),
    key: process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || DEFAULT_SUPABASE_ANON_KEY,
  };
}
async function supabaseFetch(path, options) {
  const { url, key } = supabaseConfig();
  const res = await fetch(url + path, {
    signal: AbortSignal.timeout(15_000),
    ...options,
    headers: {
      apikey: key,
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
      ...(options && options.headers),
    },
  });
  return res;
}
async function fetchRows() {
  const res = await supabaseFetch(
    '/rest/v1/outfits?select=id,photo_type,description,image_url,created_at&order=created_at.desc&limit=1000');
  if (!res.ok) throw new Error('Archive load failed (' + res.status + ')');
  return res.json();
}
async function fetchImageBase64(row) {
  let src = row.image_url || '';
  if (!src) {
    const res = await supabaseFetch(
      '/rest/v1/outfits?select=image_data&id=eq.' + encodeURIComponent(row.id));
    if (res.ok) {
      const rows = await res.json();
      src = (rows && rows[0] && rows[0].image_data) || '';
    }
  }
  src = String(src || '').trim();
  if (!src) return null;
  if (src.startsWith('data:')) {
    const match = src.match(/^data:([^;,]+);base64,(.*)$/s);
    if (!match) throw new Error('Stored photo format not recognised');
    const mediaType = ALLOWED_MEDIA_TYPES.has(match[1]) ? match[1] : 'image/jpeg';
    return { mediaType, data: match[2].replace(/\s+/g, '') };
  }
  if (/^https?:\/\//i.test(src)) {
    const res = await fetch(src, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error('Photo download failed (' + res.status + ')');
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (type && !type.startsWith('image/')) throw new Error('Stored photo is not an image (' + type + ')');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) return null;
    if (buf.length > MAX_IMAGE_BYTES) throw new Error('Stored photo is too large to analyse');
    return { mediaType: ALLOWED_MEDIA_TYPES.has(type) ? type : 'image/jpeg', data: buf.toString('base64') };
  }
  if (src.length > 200 && /^[A-Za-z0-9+/=\s]+$/.test(src)) {
    return { mediaType: 'image/jpeg', data: src.replace(/\s+/g, '') };
  }
  throw new Error('Stored photo format not recognised');
}
async function analyzeImage(image, row) {
  const piece = isPiece(row);
  const oldParts = String(row.description || '').split('|').map((x) => x.trim());
  const userMsg = piece
    ? 'Analyze this item.' + (oldParts[0] ? ' Name: ' + oldParts[0] : '') + (oldParts[1] ? ' Category: ' + oldParts[1] : '')
    : 'Analyze this worn outfit photo piece by piece.';
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const compact = attempt > 0;
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: compact ? 2200 : 1600,
        system: richAnalysisSystem(piece) + (compact ? ' Keep every description short so the JSON completes.' : ''),
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } },
            { type: 'text', text: userMsg },
          ],
        }],
      }),
      signal: AbortSignal.timeout(40_000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.error || !data.content) {
      const msg = (data && data.error && (data.error.message || data.error)) || ('Analysis failed (' + res.status + ')');
      throw new Error(String(msg));
    }
    const raw = data.content.map((i) => i.text || '').join('');
    try {
      const parsed = parseAnalysisJsonText(raw);
      if (!parsed || typeof parsed !== 'object') throw new Error('Analysis returned no description');
      return parsed;
    } catch {
      lastErr = new Error(data.stop_reason === 'max_tokens'
        ? 'Analysis reply was cut off (too long)' : 'Analysis reply could not be read as JSON');
    }
  }
  throw lastErr || new Error('Analysis failed');
}
async function processRow(row) {
  const image = await fetchImageBase64(row);
  if (!image) return 'no-image';
  const parsed = await analyzeImage(image, row);
  const newDesc = buildRedescribedDescription(row, parsed);
  const res = await supabaseFetch('/rest/v1/outfits?id=eq.' + encodeURIComponent(row.id), {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ description: newDesc }),
  });
  if (!res.ok) throw new Error('Description update failed (' + res.status + ')');
  const updated = await res.json().catch(() => null);
  if (!Array.isArray(updated) || updated.length !== 1) {
    throw new Error('Description update did not apply (check database permissions)');
  }
  return 'done';
}
async function triggerNextBatch(req, depth) {
  const host = headerValue(req, 'x-forwarded-host') || headerValue(req, 'host');
  if (!host) return false;
  const proto = headerValue(req, 'x-forwarded-proto') || 'https';
  try {
    // The next invocation also answers 202 immediately (its batch runs in
    // waitUntil), so this fetch resolves as soon as it has started.
    const res = await fetch(proto + '://' + host + '/api/redescribe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-redescribe-token': chainToken(Date.now()),
        'x-redescribe-depth': String(depth + 1),
      },
      body: JSON.stringify({ chain: true }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch { return false; /* cron/tap resumes regardless */ }
}

// ---------- immediate 202 + waitUntil background work ----------
let waitUntilImpl = waitUntil;
function scheduleBackground(promise) {
  // waitUntil takes a Promise and keeps the invocation alive after the
  // response is sent (still bounded by maxDuration, hence bounded batches
  // + chaining). Errors are logged, never surfaced to a departed client;
  // resume-by-richness makes any interruption safe.
  const guarded = Promise.resolve(promise).catch((e) => {
    console.error('redescribe background batch failed:', (e && e.message) || e);
  });
  waitUntilImpl(guarded);
  return guarded;
}
async function runBatchAndChain(req, depth, requestedLimit, candidates) {
  const summary = await runServerBatch({
    candidates,
    processItem: processRow,
    maxItems: requestedLimit,
  });
  summary.depth = depth;
  // Keep going by itself while progress is being made. A batch with no
  // improvement stops the chain so a permanently failing photo cannot
  // loop AI spend; the daily cron (or next tap) retries it later.
  summary.chained = false;
  if (summary.remaining > 0 && summary.improved > 0 && depth < MAX_CHAIN_DEPTH) {
    summary.chained = await triggerNextBatch(req, depth);
  }
  return summary;
}

function isStatusRequest(req) {
  if (req.query && String(req.query.status || '') === '1') return true;
  try {
    return new URL(req.url || '', 'https://wardrobe.invalid').searchParams.get('status') === '1';
  } catch { return false; }
}
function sendError(res, status, code, message) {
  res.status(status).json({ error: message, code });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const depth = Math.max(0, parseInt(headerValue(req, 'x-redescribe-depth') || '0', 10) || 0);

  if (req.method === 'GET' && isStatusRequest(req)) {
    // Passive status for the Archive one-liner. Same-origin only, and
    // strictly read-only: it must never trigger AI spend or a batch, and
    // it works before CRON_SECRET / the daily schedule are configured.
    const secFetchSite = headerValue(req, 'sec-fetch-site');
    if (secFetchSite && !['same-origin', 'same-site', 'none'].includes(secFetchSite)) {
      return sendError(res, 403, 'cross_site_forbidden', 'Cross-site requests are not allowed.');
    }
    if (!isAllowedOrigin(req)) {
      return sendError(res, 403, 'origin_forbidden', 'Requests are only accepted from the Wardrobe app itself.');
    }
    try {
      const rows = await fetchRows();
      const { candidates, skippedRich } = selectCandidates(rows);
      return res.status(200).json({
        remaining: candidates.length, alreadyDetailed: skippedRich,
      });
    } catch (e) {
      return sendError(res, 502, 'status_failed',
        String((e && e.message) || 'Status check failed.').slice(0, 200));
    }
  } else if (req.method === 'GET') {
    // Vercel Cron path.
    if (!process.env.CRON_SECRET) {
      return sendError(res, 401, 'cron_not_configured',
        'Background schedule is not configured yet: add a CRON_SECRET environment variable in Vercel (Production) so the daily run can authenticate.');
    }
    if (!isAuthorizedCron(req)) {
      return sendError(res, 401, 'unauthorized', 'Cron authentication failed.');
    }
  } else if (req.method === 'POST') {
    const secFetchSite = headerValue(req, 'sec-fetch-site');
    const chained = isAuthorizedChain(req);
    if (!chained) {
      if (secFetchSite && !['same-origin', 'same-site', 'none'].includes(secFetchSite)) {
        return sendError(res, 403, 'cross_site_forbidden', 'Cross-site requests are not allowed.');
      }
      if (!isAllowedOrigin(req)) {
        return sendError(res, 403, 'origin_forbidden', 'Requests are only accepted from the Wardrobe app itself.');
      }
    }
  } else {
    res.setHeader('Allow', 'GET, POST');
    return sendError(res, 405, 'method_not_allowed', 'Only GET (cron) and POST (app) are allowed.');
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return sendError(res, 500, 'server_configuration', 'AI service is not configured.');
  }

  let requestedLimit = MAX_ITEMS_PER_BATCH;
  if (req.body && typeof req.body === 'object' && Number.isInteger(req.body.limit)) {
    requestedLimit = req.body.limit;
  }

  let candidates;
  let skippedRich;
  try {
    // One quick archive read so the reply can say how many are left; the
    // slow per-photo work happens after the response, never in it.
    const rows = await fetchRows();
    ({ candidates, skippedRich } = selectCandidates(rows));
  } catch (e) {
    return sendError(res, 502, 'redescribe_failed',
      String((e && e.message) || 'Background re-description failed.').slice(0, 200));
  }
  if (candidates.length === 0) {
    return res.status(200).json({
      started: false, remaining: 0, alreadyDetailed: skippedRich, depth,
    });
  }
  scheduleBackground(runBatchAndChain(req, depth, requestedLimit, candidates));
  return res.status(202).json({
    started: true, remaining: candidates.length,
    alreadyDetailed: skippedRich, depth,
  });
}

export const __test = {
  descriptionRichness, isRichDescription, selectCandidates,
  buildRedescribedDescription, parseAnalysisJsonText, runServerBatch,
  isAuthorizedCron, isAuthorizedChain, chainToken, isAllowedOrigin, isStatusRequest,
  scheduleBackground, runBatchAndChain,
  setWaitUntilForTests(fn) { const prev = waitUntilImpl; waitUntilImpl = fn; return prev; },
  MAX_ITEMS_PER_BATCH, MAX_CHAIN_DEPTH,
};
