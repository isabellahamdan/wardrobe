import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function block(startMark, endMark) {
  const s = html.indexOf(startMark), e = html.indexOf(endMark);
  assert.ok(s >= 0 && e > s, startMark + ' block present');
  return html.slice(s, e);
}
const ctx = { USER_PROFILE: 'test profile', console };
vm.createContext(ctx);
vm.runInContext(block('// STYLE-COMPAT-START', '// STYLE-COMPAT-END'), ctx);
vm.runInContext(block('// STYLE-INSPO-START', '// STYLE-INSPO-END'), ctx);
vm.runInContext(block('// PARITY-START', '// PARITY-END'), ctx);
vm.runInContext(block('// REDO-START', '// REDO-END'), ctx);
const { redoSlotKind, buildRedoPrompt, parseRedoResponse, fetchRedoCandidate, applyRedoResult } = ctx;

const outfit = (top, bottom, shoes) => ({
  top, bottom, shoes,
  outerwear: { name: '', wardrobeId: null },
  accessories: { name: '', wardrobeId: null },
});
const aiReply = obj => ({
  ok: true, status: 200,
  json: async () => ({ content: [{ text: JSON.stringify(obj) }], stop_reason: 'end_turn' }),
});

test('redo slot kind: evening labels stay evening, day stays day', () => {
  assert.equal(redoSlotKind({ day: 'Day 2 - Evening', occasion: 'Evening dinner' }), 'evening');
  assert.equal(redoSlotKind({ day: 'Day 2 - Day', occasion: 'Work' }), 'day');
  assert.equal(redoSlotKind({ dayLabel: 'Fri 16 Jan', occasion: 'Night Out' }), 'evening');
});

test('evening redo prompt carries rejected pieces, weather, archive-only, capsule', () => {
  const prompt = buildRedoPrompt({
    kind: 'evening', label: 'Day 2 - Evening', occasion: 'Evening dinner',
    weather: 'Warm (assumed typical climate, not a forecast) (22°–30°C)',
    notes: 'Work trip, evenings are nice dinners',
    rejectedOutfit: outfit(
      { name: 'Black ribbed tank', wardrobeId: 't-old' },
      { name: 'Black trousers', wardrobeId: 'b-old' },
      { name: 'Black ballet flats', wardrobeId: 's-old' }),
    usedTops: ['White cotton shirt'],
    capsulePieces: ['bottom: Navy tailored trousers', 'shoes: Black heeled sandals'],
    piecesList: '[ID:t-new] [TOP] Burgundy satin camisole',
    archiveOnly: true,
  });
  assert.match(prompt, /SLOT: EVENING look only/);
  assert.match(prompt, /nice-dinner appropriate/);
  assert.match(prompt, /REJECTED OUTFIT.*Black ribbed tank \[ID:t-old\]/s);
  assert.match(prompt, /top\/dress MUST be a different piece/);
  assert.match(prompt, /assumed typical climate, not a forecast/);
  assert.match(prompt, /ARCHIVE ONLY IS ON/);
  assert.match(prompt, /TOPS ALREADY USED.*White cotton shirt/s);
  assert.match(prompt, /CAPSULE PIECES ALREADY PACKED.*Navy tailored trousers/s);
  assert.match(prompt, /"why"/);
  assert.match(prompt, /PARITY RULES/);
});

test('simulated evening redo replaces only the evening slot, why updated', async () => {
  const dayLook = {
    day: 'Day 2 - Day', occasion: 'Work', why: 'Day why',
    outfit: outfit(
      { name: 'White cotton shirt', wardrobeId: 't-day' },
      { name: 'Navy tailored trousers', wardrobeId: 'b1' },
      { name: 'Black loafers', wardrobeId: 's1' }),
  };
  const eveningLook = {
    day: 'Day 2 - Evening', occasion: 'Evening dinner', why: 'Old evening why',
    outfit: outfit(
      { name: 'Black ribbed tank', wardrobeId: 't-old' },
      { name: 'Black trousers', wardrobeId: 'b-old' },
      { name: 'Black ballet flats', wardrobeId: 's-old' }),
  };
  const entries = [dayLook, eveningLook];
  const prompts = [];
  const mockFetch = async (url, opts) => {
    prompts.push(JSON.parse(opts.body).messages[0].content);
    return aiReply({
      outfit: outfit(
        { name: 'Burgundy satin camisole', wardrobeId: 't-new' },
        { name: 'Navy tailored trousers', wardrobeId: 'b1' },
        { name: 'Black heeled sandals', wardrobeId: 's2' }),
      why: 'Warm evening, burgundy for dinner, capsule trousers reused.',
      stylistNote: 'Add gold hoops.', wardrobeGap: '',
    });
  };
  const prompt = buildRedoPrompt({
    kind: 'evening', label: eveningLook.day, occasion: eveningLook.occasion,
    weather: 'Warm', rejectedOutfit: eveningLook.outfit,
    usedTops: ['White cotton shirt'], capsulePieces: ['bottom: Navy tailored trousers'],
    piecesList: '[ID:t-new] [TOP] Burgundy satin camisole', archiveOnly: true,
  });
  const { candidate, violations } = await fetchRedoCandidate(mockFetch, prompt, {
    rejectedOutfit: eveningLook.outfit, usedTops: ['White cotton shirt'],
    validIds: { 't-new': true, b1: true, s2: true },
  });
  assert.equal(violations.length, 0);
  applyRedoResult(entries, 1, candidate);
  assert.equal(entries[0], dayLook); // day look object untouched
  assert.equal(entries[0].outfit.top.name, 'White cotton shirt');
  assert.equal(entries[1].day, 'Day 2 - Evening');
  assert.equal(entries[1].occasion, 'Evening dinner');
  assert.equal(entries[1].outfit.top.name, 'Burgundy satin camisole');
  assert.match(entries[1].why, /burgundy for dinner/);
  assert.match(prompts[0], /REJECTED OUTFIT/);
});

test('returning the rejected top triggers a corrective retry', async () => {
  const rejected = outfit(
    { name: 'Black ribbed tank', wardrobeId: 't-old' },
    { name: 'Black trousers', wardrobeId: 'b-old' },
    { name: 'Black ballet flats', wardrobeId: 's-old' });
  const replies = [
    { outfit: rejected, why: 'same again', stylistNote: '', wardrobeGap: '' },
    {
      outfit: outfit(
        { name: 'Emerald wrap blouse', wardrobeId: 't2' },
        { name: 'Black trousers', wardrobeId: 'b-old' },
        { name: 'Black heeled sandals', wardrobeId: 's2' }),
      why: 'Different top for dinner.', stylistNote: '', wardrobeGap: '',
    },
  ];
  const prompts = [];
  const mockFetch = async (url, opts) => {
    prompts.push(JSON.parse(opts.body).messages[0].content);
    return aiReply(replies[prompts.length - 1]);
  };
  const { candidate, violations } = await fetchRedoCandidate(mockFetch, 'base prompt', {
    rejectedOutfit: rejected, usedTops: [],
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /same top\/dress she rejected/);
  assert.equal(candidate.outfit.top.name, 'Emerald wrap blouse');
  assert.equal(violations.length, 0);
});

test('invented archive ID is flagged for retry', async () => {
  const replies = [
    {
      outfit: outfit(
        { name: 'Invented silk top', wardrobeId: 'nope-123' },
        { name: 'Navy trousers', wardrobeId: 'b1' },
        { name: 'Black loafers', wardrobeId: 's1' }),
      why: 'x', stylistNote: '', wardrobeGap: '',
    },
    {
      outfit: outfit(
        { name: 'Burgundy satin camisole', wardrobeId: 't-new' },
        { name: 'Navy trousers', wardrobeId: 'b1' },
        { name: 'Black loafers', wardrobeId: 's1' }),
      why: 'Real archive pieces.', stylistNote: '', wardrobeGap: '',
    },
  ];
  let calls = 0;
  const mockFetch = async () => aiReply(replies[calls++]);
  const { candidate } = await fetchRedoCandidate(mockFetch, 'base', {
    rejectedOutfit: outfit({ name: 'Old top', wardrobeId: 't-old' },
      { name: 'Old bottom', wardrobeId: 'b-old' }, { name: 'Old shoes', wardrobeId: 's-old' }),
    usedTops: [], validIds: { 't-new': true, b1: true, s1: true },
  });
  assert.equal(calls, 2);
  assert.equal(candidate.outfit.top.wardrobeId, 't-new');
});

test('AI error rejects with a message the card can show (never silent)', async () => {
  const mockFetch = async () => ({
    ok: false, status: 502,
    json: async () => ({ error: 'Upstream unavailable' }),
  });
  await assert.rejects(
    fetchRedoCandidate(mockFetch, 'base', { rejectedOutfit: {}, usedTops: [] }),
    /Upstream unavailable/);
  const noContent = async () => ({ ok: true, status: 200, json: async () => ({}) });
  await assert.rejects(
    fetchRedoCandidate(noContent, 'base', { rejectedOutfit: {}, usedTops: [] }),
    /No outfit came back/);
});

test('parse accepts nested schema, legacy flat schema, and preamble', () => {
  const nested = parseRedoResponse('Here you go:\n```json\n{"outfit":{"top":{"name":"Red dress","wardrobeId":"d1"}},"why":"Dinner-ready."}\n```');
  assert.equal(nested.outfit.top.name, 'Red dress');
  assert.equal(nested.why, 'Dinner-ready.');
  const flat = parseRedoResponse('{"top":{"name":"White shirt","wardrobeId":"t1"},"bottom":{"name":"Navy trousers","wardrobeId":"b1"}}');
  assert.equal(flat.outfit.bottom.name, 'Navy trousers');
  assert.throws(() => parseRedoResponse('no json here'), /Could not read/);
  assert.throws(() => parseRedoResponse('{"outfit":{"top":{"name":""}}}'), /no outfit/);
});

test('plan redo prompt keeps anchor + event weather; apply touches one event', async () => {
  const prompt = buildRedoPrompt({
    kind: 'evening', label: 'Fri 16 Jan', occasion: 'Night Out', weather: 'Cold/Rain',
    anchorPiece: 'red floral skirt',
    rejectedOutfit: outfit(
      { name: 'Black tank', wardrobeId: 't-old' },
      { name: 'Red floral skirt', wardrobeId: 'sk1' },
      { name: 'Ballet flats', wardrobeId: 's-old' }),
    usedTops: [], capsulePieces: [], piecesList: '[ID:t2] [TOP] Cream knit',
    archiveOnly: true,
  });
  assert.match(prompt, /MUST START FROM THIS PIECE: "red floral skirt"/);
  assert.match(prompt, /WEATHER: Cold\/Rain/);
  const events = [
    { dayLabel: 'Thu 15 Jan', occasion: 'Work', why: 'keep', outfit: outfit(
      { name: 'White shirt', wardrobeId: 't1' }, { name: 'Navy trousers', wardrobeId: 'b1' },
      { name: 'Black loafers', wardrobeId: 's1' }) },
    { dayLabel: 'Fri 16 Jan', occasion: 'Night Out', why: 'old', outfit: outfit(
      { name: 'Black tank', wardrobeId: 't-old' }, { name: 'Red floral skirt', wardrobeId: 'sk1' },
      { name: 'Ballet flats', wardrobeId: 's-old' }) },
  ];
  const first = events[0];
  applyRedoResult(events, 1, {
    outfit: outfit(
      { name: 'Cream knit top', wardrobeId: 't2' },
      { name: 'Red floral skirt', wardrobeId: 'sk1' },
      { name: 'Black ankle boots', wardrobeId: 's9' }),
    why: 'Anchor skirt, warmer top, closed boots for rain.', stylistNote: '', wardrobeGap: '',
  });
  assert.equal(events[0], first);
  assert.equal(events[1].outfit.top.name, 'Cream knit top');
  assert.match(events[1].why, /Anchor skirt/);
});

test('handlers wire progress, per-card error, double-tap guard, eventIndex', () => {
  const travel = html.slice(html.indexOf('async function regenerateTravelDay'),
    html.indexOf('function saveTripPlan'));
  assert.match(travel, /travel-redo-status-/);
  assert.match(travel, /Redoing\.\.\./);
  assert.match(travel, /Finding a different '\+kind\+' look/);
  assert.match(travel, /Redo failed: /);
  assert.match(travel, /Tap Redo to try again/);
  assert.match(travel, /_redoInFlight\[flightKey\]/);
  assert.match(travel, /applyRedoResult\(result\.outfits,dayIdx,candidate\)/);
  assert.doesNotMatch(travel, /catch\(e\)\{redoBtns/); // old silent catch gone
  const plan = html.slice(html.indexOf('async function regeneratePlanEvent'),
    html.indexOf('function savePlanAhead'));
  assert.match(plan, /plan-redo-status-/);
  assert.match(plan, /Redo failed: /);
  assert.match(plan, /ev\.eventIndex!==undefined\?ev\.eventIndex:evIdx/);
  assert.match(plan, /applyRedoResult\(result\.events,evIdx,candidate\)/);
  assert.doesNotMatch(plan, /catch\(e\)\{redoBtns/);
  // Status containers rendered on each card.
  assert.match(html, /id="travel-redo-status-'\+dayIdx\+'"/);
  assert.match(html, /id="plan-redo-status-'\+evIdx\+'"/);
});

test('redo prompt is trimmed: 12 inspirations max, feedback capped, JSON-only', () => {
  const inspoContext = '\n\nHER SAVED INSPIRATION OUTFITS (most recent first):\n' +
    Array.from({ length: 24 }, (_, i) => 'INSPO-' + (i + 1) + ': ' + 'x'.repeat(280)).join('\n');
  const prompt = buildRedoPrompt({
    kind: 'evening', label: 'Day 1 - Evening', occasion: 'Evening dinner', weather: 'Warm',
    rejectedOutfit: outfit({ name: 'Black satin slip midi dress', wardrobeId: 'd-old' },
      { name: '', wardrobeId: null }, { name: 'Black strappy sandals', wardrobeId: 's-old' }),
    usedTops: [], capsulePieces: [], piecesList: '[ID:d-new] [DRESS] Red wrap dress',
    feedbackSection: '\n\nHER FEEDBACK (mandatory):\n' + 'y'.repeat(5000),
    archiveOnly: true, inspoContext,
  });
  assert.equal((prompt.match(/^INSPO-\d+:/gm) || []).length, 12);
  assert.doesNotMatch(prompt, /INSPO-13:/);
  assert.ok(prompt.length < 12000, 'prompt bounded, got ' + prompt.length);
  assert.match(prompt, /Respond ONLY in JSON, no thinking, no reasoning preamble, no markdown/);
  assert.match(prompt, /"why":"max 25 words/);
  const compact = buildRedoPrompt({
    kind: 'evening', label: 'Day 1 - Evening', occasion: 'Evening dinner', weather: 'Warm',
    rejectedOutfit: outfit({ name: 'Black satin slip midi dress', wardrobeId: 'd-old' },
      { name: '', wardrobeId: null }, { name: 'Black strappy sandals', wardrobeId: 's-old' }),
    usedTops: [], capsulePieces: [], piecesList: '[ID:d-new] [DRESS] Red wrap dress',
    feedbackSection: '\n\nHER FEEDBACK (mandatory):\n' + 'y'.repeat(5000),
    archiveOnly: true, inspoContext, compact: true,
  });
  assert.equal((compact.match(/^INSPO-\d+:/gm) || []).length, 4);
  assert.match(compact, /"why":"max 12 words"/);
  assert.doesNotMatch(compact, /"accessories"/);
  assert.doesNotMatch(compact, /"stylistNote"/);
  assert.ok(compact.length < prompt.length);
});

test('truncated redo auto-retries compact with bigger budget, then succeeds', async () => {
  const inspoContext = '\n\nHER SAVED INSPIRATION OUTFITS (most recent first):\n' +
    Array.from({ length: 24 }, (_, i) => 'INSPO-' + (i + 1) + ': look ' + i).join('\n');
  const redoOpts = {
    kind: 'evening', label: 'Day 1 - Evening', occasion: 'Evening dinner', weather: 'Warm',
    rejectedOutfit: outfit({ name: 'Black satin slip midi dress', wardrobeId: 'd-old' },
      { name: '', wardrobeId: null }, { name: 'Black strappy sandals', wardrobeId: 's-old' }),
    usedTops: [], capsulePieces: [], piecesList: '[ID:d-new] [DRESS] Red wrap dress',
    archiveOnly: true, inspoContext,
  };
  const bodies = [];
  const mockFetch = async (url, opts) => {
    bodies.push(JSON.parse(opts.body));
    if (bodies.length === 1) {
      return { ok: true, status: 200, json: async () => ({
        content: [{ text: '{"outfit":{"top":{"name":"Red wrap dre' }], stop_reason: 'max_tokens' }) };
    }
    return aiReply({
      outfit: outfit({ name: 'Red wrap dress', wardrobeId: 'd-new' },
        { name: '', wardrobeId: null }, { name: 'Gold heeled sandals', wardrobeId: 's2' }),
      why: 'Warm evening, red for dinner.', wardrobeGap: '',
    });
  };
  const { candidate, violations } = await fetchRedoCandidate(mockFetch, buildRedoPrompt(redoOpts), {
    promptOpts: redoOpts, rejectedOutfit: redoOpts.rejectedOutfit, usedTops: [],
    validIds: { 'd-new': true, s2: true },
  });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].max_tokens, 4000);
  assert.equal(bodies[1].max_tokens, 6000);
  const retryPrompt = bodies[1].messages[0].content;
  assert.equal((retryPrompt.match(/^INSPO-\d+:/gm) || []).length, 4);
  assert.match(retryPrompt, /COMPACT REPLY/);
  assert.match(retryPrompt, /"why":"max 12 words"/);
  assert.doesNotMatch(retryPrompt, /"accessories"/);
  assert.equal(candidate.outfit.top.name, 'Red wrap dress');
  assert.equal(violations.length, 0);
});

test('unparseable redo reply also recovers compactly; double truncation errors visibly', async () => {
  const good = {
    outfit: outfit({ name: 'Emerald wrap blouse', wardrobeId: 't2' },
      { name: 'Black trousers', wardrobeId: 'b1' }, { name: 'Black heeled sandals', wardrobeId: 's2' }),
    why: 'Different top for dinner.', wardrobeGap: '',
  };
  let calls = 0;
  const flaky = async () => (++calls === 1
    ? { ok: true, status: 200, json: async () => ({ content: [{ text: 'thinking out loud, no json' }], stop_reason: 'end_turn' }) }
    : aiReply(good));
  const { candidate } = await fetchRedoCandidate(flaky, 'base prompt', {
    rejectedOutfit: outfit({ name: 'Old top', wardrobeId: 't-old' },
      { name: 'Old bottom', wardrobeId: 'b-old' }, { name: 'Old shoes', wardrobeId: 's-old' }),
    usedTops: [],
  });
  assert.equal(calls, 2);
  assert.equal(candidate.outfit.top.name, 'Emerald wrap blouse');
  const alwaysCut = async () => ({ ok: true, status: 200, json: async () => ({
    content: [{ text: '{"outfit":' }], stop_reason: 'max_tokens' }) });
  await assert.rejects(
    fetchRedoCandidate(alwaysCut, 'base prompt', { rejectedOutfit: {}, usedTops: [] }),
    /cut off/);
});

test('handlers pass promptOpts so compact recovery can rebuild trimmed', () => {
  assert.match(html, /promptOpts:redoOpts,\n      rejectedOutfit:day\.outfit/);
  assert.match(html, /promptOpts:redoOpts,\n      rejectedOutfit:ev\.outfit/);
  assert.match(html, /max_tokens:compact\?REDO_COMPACT_MAX_TOKENS:REDO_MAX_TOKENS/);
});

const { redoHistoryFor, seedRedoHistory, ensureRedoHistory, redoHardViolations,
  redoCandidateViolations, redoHistoryEntry } = ctx;

test('redo prompt lists ALL previously shown looks, variety + inspo rotation', () => {
  const history = [
    redoHistoryEntry(outfit({ name: 'Black satin slip midi dress', wardrobeId: 'd-a' },
      { name: '', wardrobeId: null }, { name: 'Black strappy sandals', wardrobeId: 's-a' }),
      'Based on your saved inspiration INSPO-5: all-black minimalism.'),
    redoHistoryEntry(outfit({ name: 'Red floral wrap dress', wardrobeId: 'd-b' },
      { name: '', wardrobeId: null }, { name: 'Gold heeled sandals', wardrobeId: 's-b' }),
      'Based on your saved inspiration INSPO-2: red dress formula.'),
  ];
  const prompt = buildRedoPrompt({
    kind: 'evening', label: 'Day 1 - Evening', occasion: 'Evening dinner', weather: 'Warm',
    rejectedOutfit: outfit({ name: 'Red floral wrap dress', wardrobeId: 'd-b' },
      { name: '', wardrobeId: null }, { name: 'Gold heeled sandals', wardrobeId: 's-b' }),
    history, usedTops: [], capsulePieces: [],
    piecesList: '[ID:t-c] [TOP] Emerald satin camisole', archiveOnly: true,
  });
  assert.match(prompt, /ALREADY SHOWN FOR THIS SLOT/);
  assert.match(prompt, /Black satin slip midi dress/);
  assert.match(prompt, /Red floral wrap dress/);
  assert.match(prompt, /DO NOT REPEAT any of them/);
  assert.match(prompt, /cycling back to an earlier look is a failure/);
  assert.match(prompt, /VARIETY: change the formula, mood and color family/);
  assert.match(prompt, /Scan the WHOLE wardrobe list/);
  assert.match(prompt, /Rotate the inspiration basis: avoid INSPO-5, INSPO-2/);
  assert.match(prompt, /archive options for this slot are exhausted/);
});

test('A->B->redo: returning A is a history-repeat and triggers corrective retry to C', async () => {
  const lookA = outfit({ name: 'Black satin slip midi dress', wardrobeId: 'd-a' },
    { name: '', wardrobeId: null }, { name: 'Black strappy sandals', wardrobeId: 's-a' });
  const lookB = outfit({ name: 'Red floral wrap dress', wardrobeId: 'd-b' },
    { name: '', wardrobeId: null }, { name: 'Gold heeled sandals', wardrobeId: 's-b' });
  const history = [redoHistoryEntry(lookA, 'why A'), redoHistoryEntry(lookB, 'why B')];
  // Validator alone flags A (and a near-identical black slip dress).
  const v = redoCandidateViolations(
    { outfit: lookA, why: 'again', wardrobeGap: '' },
    { rejectedOutfit: lookB, history, usedTops: [] });
  assert.ok(v.some(x => x.code === 'history-repeat'));
  const vNear = redoCandidateViolations(
    { outfit: outfit({ name: 'Black satin slip dress', wardrobeId: 'd-other' },
      { name: '', wardrobeId: null }, { name: 'Black heels', wardrobeId: 's9' }), why: '', wardrobeGap: '' },
    { rejectedOutfit: lookB, history, usedTops: [] });
  assert.ok(vNear.some(x => x.code === 'history-repeat'), 'same color+type counts as repeat');
  // Full fetch: model cycles back to A, corrective retry must avoid A and B, lands C.
  const replies = [
    { outfit: lookA, why: 'back to A', stylistNote: '', wardrobeGap: '' },
    { outfit: outfit({ name: 'Emerald satin camisole', wardrobeId: 't-c' },
        { name: 'Cream tailored trousers', wardrobeId: 'b-c' },
        { name: 'Gold heeled sandals', wardrobeId: 's-b' }),
      why: 'Separates this time, emerald for dinner.', stylistNote: '', wardrobeGap: '' },
  ];
  const prompts = [];
  const mockFetch = async (url, opts) => {
    prompts.push(JSON.parse(opts.body).messages[0].content);
    return aiReply(replies[prompts.length - 1]);
  };
  const redoOpts = {
    kind: 'evening', label: 'Day 1 - Evening', occasion: 'Evening dinner', weather: 'Warm',
    rejectedOutfit: lookB, history, usedTops: [], capsulePieces: [],
    piecesList: '[ID:t-c] [TOP] Emerald satin camisole', archiveOnly: true,
  };
  const { candidate, violations } = await fetchRedoCandidate(mockFetch, buildRedoPrompt(redoOpts), {
    promptOpts: redoOpts, rejectedOutfit: lookB, history, usedTops: [],
    validIds: { 'd-a': true, 'd-b': true, 't-c': true, 'b-c': true, 's-a': true, 's-b': true },
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /already shown for this slot earlier/);
  assert.match(prompts[1], /Black satin slip midi dress/);
  assert.equal(candidate.outfit.top.name, 'Emerald satin camisole');
  assert.equal(violations.length, 0);
});

test('history accumulates per slot across redos; fresh plan resets it', () => {
  const entries = [
    { day: 'Day 1 - Day', occasion: 'Work', why: 'day', outfit: outfit(
      { name: 'White cotton shirt', wardrobeId: 't-day' }, { name: 'Navy trousers', wardrobeId: 'b1' },
      { name: 'Black loafers', wardrobeId: 's1' }) },
    { day: 'Day 1 - Evening', occasion: 'Evening dinner', why: 'Based on INSPO-5', outfit: outfit(
      { name: 'Black satin slip midi dress', wardrobeId: 'd-a' }, { name: '', wardrobeId: null },
      { name: 'Black strappy sandals', wardrobeId: 's-a' }) },
  ];
  seedRedoHistory(entries);
  assert.equal(redoHistoryFor(entries[1]).length, 1);
  assert.equal(redoHistoryFor(entries[1])[0].inspo, 'INSPO-5');
  applyRedoResult(entries, 1, { outfit: outfit(
    { name: 'Red floral wrap dress', wardrobeId: 'd-b' }, { name: '', wardrobeId: null },
    { name: 'Gold heeled sandals', wardrobeId: 's-b' }), why: 'why B', stylistNote: '', wardrobeGap: '' });
  applyRedoResult(entries, 1, { outfit: outfit(
    { name: 'Emerald satin camisole', wardrobeId: 't-c' }, { name: 'Cream trousers', wardrobeId: 'b-c' },
    { name: 'Gold heeled sandals', wardrobeId: 's-b' }), why: 'why C', stylistNote: '', wardrobeGap: '' });
  const tops = redoHistoryFor(entries[1]).map(h => h.top.name);
  assert.deepEqual([...tops], ['Black satin slip midi dress', 'Red floral wrap dress', 'Emerald satin camisole']);
  assert.equal(redoHistoryFor(entries[0]).length, 1); // other slot untouched
  // Fresh plan generation reseeds: history back to just the new outfit.
  seedRedoHistory(entries);
  assert.deepEqual([...redoHistoryFor(entries[1]).map(h => h.top.name)], ['Emerald satin camisole']);
  // ensure (saved-trip load) does not wipe existing history.
  applyRedoResult(entries, 1, { outfit: outfit(
    { name: 'Navy silk blouse', wardrobeId: 't-d' }, { name: 'Cream trousers', wardrobeId: 'b-c' },
    { name: 'Gold heeled sandals', wardrobeId: 's-b' }), why: 'why D', stylistNote: '', wardrobeGap: '' });
  ensureRedoHistory(entries);
  assert.equal(redoHistoryFor(entries[1]).length, 2);
});

test('history prompt capped at last 6; exhausted archive is labelled, not hard', () => {
  const history = Array.from({ length: 9 }, (_, i) => redoHistoryEntry(
    outfit({ name: 'Dress number ' + i, wardrobeId: 'd' + i },
      { name: '', wardrobeId: null }, { name: 'Sandals ' + i, wardrobeId: 's' + i }), 'why ' + i));
  const prompt = buildRedoPrompt({
    kind: 'evening', label: 'Day 1 - Evening', occasion: 'Evening dinner', weather: 'Warm',
    rejectedOutfit: outfit({ name: 'Dress number 8', wardrobeId: 'd8' },
      { name: '', wardrobeId: null }, { name: 'Sandals 8', wardrobeId: 's8' }),
    history, usedTops: [], capsulePieces: [], piecesList: 'x', archiveOnly: true,
  });
  assert.doesNotMatch(prompt, /Dress number 0/);
  assert.doesNotMatch(prompt, /Dress number 2/);
  assert.match(prompt, /Dress number 3/);
  assert.match(prompt, /Dress number 8/);
  const repeat = [{ code: 'history-repeat', message: 'repeat' }];
  assert.equal(redoHardViolations(repeat, { wardrobeGap: '', why: '' }).length, 1);
  assert.equal(redoHardViolations(repeat,
    { wardrobeGap: 'Archive options for this slot are exhausted.', why: '' }).length, 0);
  assert.equal(redoHardViolations([{ code: 'invented-id', message: 'x' }],
    { wardrobeGap: 'exhausted', why: '' }).length, 1);
});

test('handlers pass slot history and fresh plans reset it', () => {
  assert.match(html, /history:redoHistoryFor\(day\)/);
  assert.match(html, /history:redoHistoryFor\(ev\)/);
  assert.match(html, /history:redoOpts\.history/);
  assert.match(html, /seedRedoHistory\(result\.outfits\)/);
  assert.match(html, /seedRedoHistory\(result\.events\)/);
  assert.match(html, /ensureRedoHistory\(trip\.result&&trip\.result\.outfits\)/);
  assert.match(html, /redoHardViolations\(outcome\.violations,candidate\)/);
});
