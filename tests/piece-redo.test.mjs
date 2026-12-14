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
vm.runInContext(block('// PIECE-REDO-START', '// PIECE-REDO-END'), ctx);
const {
  buildRedoSignal, recordRedoSignal, isRedoSignalRow, redoSignalsSection,
  feedbackSectionFromRows, pieceHistoryFor, seedPieceHistory, recordPieceShown,
  buildPieceRedoPrompt, parsePieceRedoResponse, pieceRedoViolations,
  fetchPieceRedoCandidate, applyPieceSwap, swappedOutfit,
} = ctx;

const outfit = (top, bottom, shoes, accessories) => ({
  top, bottom, shoes,
  outerwear: { name: '', wardrobeId: null },
  accessories: accessories || { name: '', wardrobeId: null },
});
const aiReply = obj => ({
  ok: true, status: 200,
  json: async () => ({ content: [{ text: JSON.stringify(obj) }], stop_reason: 'end_turn' }),
});
const evening = () => outfit(
  { name: 'Black satin slip midi dress', wardrobeId: 'd-a' },
  { name: '', wardrobeId: null },
  { name: 'Black strappy sandals', wardrobeId: 's-a' },
  { name: 'Leopard belt', wardrobeId: 'a-a' });

test('piece swap keeps rest of outfit fixed, only tapped slot changes', async () => {
  const entries = [
    { day: 'Day 1 - Day', occasion: 'Work', why: 'day why', outfit: outfit(
      { name: 'White cotton shirt', wardrobeId: 't-day' },
      { name: 'Navy trousers', wardrobeId: 'b1' },
      { name: 'Black loafers', wardrobeId: 's1' }) },
    { day: 'Day 1 - Evening', occasion: 'Evening dinner', why: 'old why', outfit: evening() },
  ];
  seedPieceHistory(entries);
  const dayBefore = entries[0];
  const promptOpts = {
    slot: 'accessories', label: 'Day 1 - Evening', occasion: 'Evening dinner',
    weather: 'Warm', outfit: entries[1].outfit,
    history: pieceHistoryFor(entries[1], 'accessories'),
    capsulePieces: ['accessories: Gold hoop earrings'],
    piecesList: '[ID:a-b] [ACCESSORIES] Gold hoop earrings', archiveOnly: true,
  };
  const prompt = buildPieceRedoPrompt(promptOpts);
  assert.match(prompt, /replace only the ACCESSORIES/);
  assert.match(prompt, /KEEP THE REST OF THE OUTFIT EXACTLY AS IS/);
  assert.match(prompt, /Black satin slip midi dress/);
  assert.match(prompt, /REJECTED ACCESSORIES.*Leopard belt/s);
  assert.match(prompt, /PREFER ALREADY-PACKED CAPSULE PIECES/);
  const mockFetch = async () => aiReply({
    piece: { name: 'Gold hoop earrings', wardrobeId: 'a-b' }, bottom: null,
    why: 'Gold hoops keep the slip dress quiet and polished.', wardrobeGap: '',
  });
  const { candidate, violations } = await fetchPieceRedoCandidate(mockFetch, prompt, {
    promptOpts, slot: 'accessories', outfit: entries[1].outfit,
    history: promptOpts.history, validIds: { 'a-b': true },
  });
  assert.equal(violations.length, 0);
  applyPieceSwap(entries, 1, 'accessories', candidate);
  assert.equal(entries[0], dayBefore);
  assert.equal(entries[1].outfit.accessories.name, 'Gold hoop earrings');
  assert.equal(entries[1].outfit.top.name, 'Black satin slip midi dress');
  assert.equal(entries[1].outfit.shoes.name, 'Black strappy sandals');
  assert.match(entries[1].why, /Gold hoops/);
});

test('repeated swaps of same slot never cycle A->B->A', async () => {
  const entries = [{ day: 'Day 1 - Evening', occasion: 'Evening dinner', outfit: evening() }];
  seedPieceHistory(entries);
  // First swap: leopard belt -> gold hoops.
  applyPieceSwap(entries, 0, 'accessories', {
    piece: { name: 'Gold hoop earrings', wardrobeId: 'a-b' }, bottom: null,
    why: 'hoops', wardrobeGap: '',
  });
  const entry = entries[0];
  const history = pieceHistoryFor(entry, 'accessories');
  assert.deepEqual([...history.map(h => h.name)], ['Leopard belt', 'Gold hoop earrings']);
  // Prompt lists both; returning the leopard belt is a history-repeat.
  const prompt = buildPieceRedoPrompt({
    slot: 'accessories', label: entry.day, occasion: entry.occasion, weather: 'Warm',
    outfit: entry.outfit, history, piecesList: 'x', archiveOnly: true,
  });
  assert.match(prompt, /ALREADY SHOWN FOR THIS ACCESSORIES SLOT/);
  assert.match(prompt, /Leopard belt/);
  assert.match(prompt, /Gold hoop earrings/);
  assert.match(prompt, /Cycling back to an earlier piece is a failure/);
  const v = pieceRedoViolations(
    { piece: { name: 'Leopard belt', wardrobeId: 'a-a' }, bottom: null, why: '', wardrobeGap: '' },
    { slot: 'accessories', outfit: entry.outfit, history });
  assert.ok(v.some(x => x.code === 'history-repeat'));
  // Fetch: model cycles back, corrective retry lands a third piece.
  const replies = [
    { piece: { name: 'Leopard belt', wardrobeId: 'a-a' }, bottom: null, why: 'again', wardrobeGap: '' },
    { piece: { name: 'Pearl stud earrings', wardrobeId: 'a-c' }, bottom: null, why: 'pearls', wardrobeGap: '' },
  ];
  const prompts = [];
  const mockFetch = async (url, opts) => {
    prompts.push(JSON.parse(opts.body).messages[0].content);
    return aiReply(replies[prompts.length - 1]);
  };
  const { candidate, violations } = await fetchPieceRedoCandidate(mockFetch, prompt, {
    slot: 'accessories', outfit: entry.outfit, history,
    validIds: { 'a-a': true, 'a-b': true, 'a-c': true },
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /already shown for this accessories slot earlier/);
  assert.equal(candidate.piece.name, 'Pearl stud earrings');
  assert.equal(violations.length, 0);
});

test('dress-top swap: another dress, or separates with bottom; never dress+bottom', () => {
  const prompt = buildPieceRedoPrompt({
    slot: 'top', label: 'Day 1 - Evening', occasion: 'Evening dinner', weather: 'Warm',
    outfit: evening(), history: [{ name: 'Black satin slip midi dress', wardrobeId: 'd-a' }],
    piecesList: '[ID:d-b] [DRESS] Red wrap dress', archiveOnly: true,
  });
  assert.match(prompt, /DRESS SWAP/);
  assert.match(prompt, /another dress as "piece" with "bottom":null, OR return separates/);
  // Dress + bottom is a violation.
  let v = pieceRedoViolations(
    { piece: { name: 'Red wrap dress', wardrobeId: 'd-b' },
      bottom: { name: 'Cream trousers', wardrobeId: 'b-c' }, why: '', wardrobeGap: '' },
    { slot: 'top', outfit: evening(), history: [] });
  assert.ok(v.some(x => x.code === 'dress-with-bottom'));
  // Top without bottom after a dress is a violation.
  v = pieceRedoViolations(
    { piece: { name: 'Emerald satin camisole', wardrobeId: 't-c' }, bottom: null, why: '', wardrobeGap: '' },
    { slot: 'top', outfit: evening(), history: [] });
  assert.ok(v.some(x => x.code === 'dress-to-separates-no-bottom'));
  // Separates with bottom applies cleanly, shoes/accessories fixed.
  const entries = [{ day: 'Day 1 - Evening', occasion: 'Evening dinner', outfit: evening() }];
  seedPieceHistory(entries);
  applyPieceSwap(entries, 0, 'top', {
    piece: { name: 'Emerald satin camisole', wardrobeId: 't-c' },
    bottom: { name: 'Cream tailored trousers', wardrobeId: 'b-c' },
    why: 'Separates for dinner.', wardrobeGap: '',
  });
  assert.equal(entries[0].outfit.top.name, 'Emerald satin camisole');
  assert.equal(entries[0].outfit.bottom.name, 'Cream tailored trousers');
  assert.equal(entries[0].outfit.shoes.name, 'Black strappy sandals');
  assert.equal(entries[0].outfit.accessories.name, 'Leopard belt');
  // And back to a dress clears the bottom.
  applyPieceSwap(entries, 0, 'top', {
    piece: { name: 'Red wrap dress', wardrobeId: 'd-b' }, bottom: null,
    why: 'Red dress.', wardrobeGap: '',
  });
  assert.equal(entries[0].outfit.top.name, 'Red wrap dress');
  assert.equal(entries[0].outfit.bottom.name, '');
});

test('rain-shoe swap stays closed: open shoes flagged via parity, retry fixes', async () => {
  const rainy = outfit(
    { name: 'Navy silk blouse', wardrobeId: 't1' },
    { name: 'Black tailored trousers', wardrobeId: 'b1' },
    { name: 'Black ankle boots', wardrobeId: 's-old' });
  rainy.outerwear = { name: 'Black wool coat', wardrobeId: 'o1' };
  const promptOpts = {
    slot: 'shoes', label: 'Day 2 - Day', occasion: 'Work', weather: 'Cold/Rain',
    outfit: rainy, history: [{ name: 'Black ankle boots', wardrobeId: 's-old' }],
    piecesList: '[ID:s-new] [SHOES] Burgundy leather loafers', archiveOnly: true,
  };
  const prompt = buildPieceRedoPrompt(promptOpts);
  assert.match(prompt, /SHOES SWAP/);
  assert.match(prompt, /closed-toe AND closed-heel/);
  const parityEntries = candidate => [{
    label: 'Day 2 - Day', outfit: swappedOutfit(rainy, 'shoes', candidate),
    weather: 'Cold/Rain', notes: '', why: candidate.why, stylistNote: '',
    wardrobeGap: candidate.wardrobeGap,
  }];
  const replies = [
    { piece: { name: 'Black strappy sandals', wardrobeId: 's-bad' }, bottom: null, why: 'sandals', wardrobeGap: '' },
    { piece: { name: 'Burgundy leather loafers', wardrobeId: 's-new' }, bottom: null, why: 'Closed loafers for rain.', wardrobeGap: '' },
  ];
  let calls = 0;
  const mockFetch = async () => aiReply(replies[calls++]);
  const { candidate, violations } = await fetchPieceRedoCandidate(mockFetch, prompt, {
    promptOpts, slot: 'shoes', outfit: rainy, history: promptOpts.history,
    validIds: { 's-bad': true, 's-new': true }, parityEntries,
  });
  assert.equal(calls, 2, 'open shoes in rain triggered corrective retry');
  assert.equal(candidate.piece.name, 'Burgundy leather loafers');
  assert.equal(violations.length, 0);
});

test('implicit signal recorded to style_feedback, soft in prompt, repeats strengthen', async () => {
  const row = buildRedoSignal({
    slot: 'accessories', pieceName: 'Leopard belt', context: 'Day 1 - Evening',
    occasion: 'Evening dinner', weather: 'Warm',
    outfitSummary: 'top: Black satin slip midi dress; accessories: Leopard belt',
  });
  assert.equal(row.feedback, 'note');
  assert.equal(row.piece_name, 'Leopard belt');
  assert.ok(isRedoSignalRow(row));
  assert.match(row.reason, /She redid the accessories piece "Leopard belt" in Day 1 - Evening/);
  assert.match(row.reason, /Soft signal: avoid repeating this piece in this combination\/context/);
  assert.match(row.reason, /not a ban/);
  // Recorded through the existing table; failures degrade gracefully.
  const inserted = [];
  const client = { from: table => ({ insert: async r => { inserted.push([table, r]); return { error: null }; } }) };
  assert.equal(await recordRedoSignal(client, row), true);
  assert.equal(inserted[0][0], 'style_feedback');
  assert.equal(inserted[0][1], row);
  const broken = { from: () => ({ insert: async () => ({ error: { message: 'no table' } }) }) };
  assert.equal(await recordRedoSignal(broken, row), false);
  assert.equal(await recordRedoSignal(null, row), false);
  // Prompt section: soft, counted, capped; hard feedback stays separate.
  const rows = [row, row,
    { piece_name: 'x', feedback: 'note', reason: 'Never pair the belt with satin, I said so.' },
    buildRedoSignal({ fullOutfit: true, pieceName: 'Black tank', context: 'Day 2 - Evening',
      occasion: 'Evening dinner', weather: 'Warm', outfitSummary: 'top: Black tank' })];
  const section = feedbackSectionFromRows(rows);
  assert.match(section, /HER FEEDBACK \(mandatory\):\n- Never pair the belt with satin/);
  assert.match(section, /IMPLICIT REDO SIGNALS \(soft guidance/);
  assert.match(section, /NOT a ban/);
  assert.match(section, /\(rejected 2x - stronger signal\) She redid the accessories piece "Leopard belt"/);
  assert.match(section, /She redid the whole outfit in Day 2 - Evening/);
  assert.equal((section.match(/Leopard belt/g) || []).length, 2, 'deduped to one line');
  const many = Array.from({ length: 20 }, (_, i) => buildRedoSignal({
    slot: 'top', pieceName: 'Top ' + i, context: 'Day ' + i, occasion: 'Work',
    weather: 'Mild', outfitSummary: 'top: Top ' + i }));
  assert.equal((redoSignalsSection(many).match(/^- /gm) || []).length, 12, 'capped at 12');
});

test('truncated swap auto-retries compact; parse errors surface', async () => {
  const promptOpts = {
    slot: 'accessories', label: 'Day 1 - Evening', occasion: 'Evening dinner',
    weather: 'Warm', outfit: evening(),
    history: [{ name: 'Leopard belt', wardrobeId: 'a-a' }],
    piecesList: '[ID:a-b] [ACCESSORIES] Gold hoop earrings', archiveOnly: true,
  };
  const bodies = [];
  const mockFetch = async (url, opts) => {
    bodies.push(JSON.parse(opts.body));
    if (bodies.length === 1) return { ok: true, status: 200, json: async () => ({
      content: [{ text: '{"piece":{"name":"Gold ho' }], stop_reason: 'max_tokens' }) };
    return aiReply({ piece: { name: 'Gold hoop earrings', wardrobeId: 'a-b' },
      bottom: null, why: 'Hoops instead of belt.', wardrobeGap: '' });
  };
  const { candidate } = await fetchPieceRedoCandidate(
    mockFetch, buildPieceRedoPrompt(promptOpts),
    { promptOpts, slot: 'accessories', outfit: evening(), history: promptOpts.history,
      validIds: { 'a-b': true } });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].max_tokens, 4000);
  assert.equal(bodies[1].max_tokens, 6000);
  assert.match(bodies[1].messages[0].content, /COMPACT REPLY/);
  assert.equal(candidate.piece.name, 'Gold hoop earrings');
  assert.throws(() => parsePieceRedoResponse('no json'), /Could not read/);
  assert.throws(() => parsePieceRedoResponse('{"piece":{"name":""}}'), /no replacement/);
});

test('UI: per-piece Swap replaces per-item Feedback; outfit feedback remains', () => {
  assert.doesNotMatch(html, /showPieceFeedback|savePieceFeedback/);
  assert.doesNotMatch(html, /showTravelDislike|saveTravelDislike/);
  assert.doesNotMatch(html, /showPlanDislike|savePlanDislike/);
  assert.doesNotMatch(html, /Your note on this piece in this outfit/);
  assert.match(html, /onclick="swapStylePiece\('\+idx\+','\+origIdx\+'\)"/);
  assert.match(html, /onclick="swapTravelPiece\('\+dayIdx\+',/);
  assert.match(html, /onclick="swapPlanPiece\('\+evIdx\+',/);
  assert.equal((html.match(/Swap<\/button>/g) || []).length, 3);
  // Full-outfit feedback boxes remain in all three flows.
  assert.match(html, /Feedback on this look/);
  assert.match(html, /Feedback on this trip plan/);
  assert.match(html, /savePlanLookFeedback/);
  assert.match(html, /saveStyleFeedbackNote/);
  // Handlers: progress, per-card error, signal recording, history.
  for (const fn of ['swapTravelPiece', 'swapPlanPiece', 'swapStylePiece']) {
    assert.match(html, new RegExp('async function ' + fn + '\\('));
  }
  assert.match(html, /Finding a different '\+slot\+' for this outfit/);
  assert.match(html, /Swap failed: /);
  assert.match(html, /Tap Swap to try again/);
  assert.equal((html.match(/recordRedoSignal\(sb,buildRedoSignal\(\{slot:slot/g) || []).length, 3);
  assert.equal((html.match(/recordRedoSignal\(sb,buildRedoSignal\(\{fullOutfit:true/g) || []).length, 2);
  assert.match(html, /seedPieceHistory\(result\.outfits\)/);
  assert.match(html, /seedPieceHistory\(result\.events\)/);
  // Prompt builders split signals out of hard corrections.
  assert.match(html, /!isRedoSignalRow\(f\)/);
  assert.match(html, /redoSignalsSection\(fbData\)/);
  assert.match(html, /feedbackSectionFromRows\(fbResp\.data\|\|\[\]\)/);
});
