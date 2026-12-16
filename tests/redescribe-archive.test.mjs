import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('// REDESCRIBE-START');
const end = html.indexOf('// REDESCRIBE-END');
assert.ok(start >= 0 && end > start, 'redescribe block present');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(html.slice(start, end), ctx);
const { descriptionRichness, isRichDescription, needsRedescription,
        selectRedescribeCandidates, buildRedescribedDescription,
        runRedescribeBatch, redescribeSummaryText } = ctx;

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
const jsonVagueLook = { id: 'l3', photo_type: 'Full Outfit',
  description: JSON.stringify({ description: 'Dress with shoes' }) };
const vaguePiece = { id: 'p1', photo_type: 'Individual Piece', description: 'Black top | Top' };
const richPiece = { id: 'p2', photo_type: 'Individual Piece',
  description: 'Burgundy satin midi skirt | Bottom | satin | Deep burgundy satin midi skirt with bias cut, fluid drape, elastic waist and asymmetric hem. Colors: burgundy. Quiet statement piece for evening.' };

test('candidate selection: vague in, rich out, looks before pieces', () => {
  assert.equal(isRichDescription(richLook), true);
  assert.equal(isRichDescription(vagueLook), false);
  assert.equal(isRichDescription(jsonVagueLook), false);
  assert.equal(isRichDescription(richPiece), true);
  assert.equal(isRichDescription(vaguePiece), false);
  assert.ok(descriptionRichness(richLook) > descriptionRichness(vagueLook));
  const sel = selectRedescribeCandidates([vaguePiece, richLook, vagueLook, richPiece, jsonVagueLook], []);
  assert.equal(sel.candidates.map(r => r.id).join(','), 'l2,l3,p1');
  assert.equal(sel.looks, 2); assert.equal(sel.pieces, 1); assert.equal(sel.skippedRich, 2);
});

test('resume: already re-described ids are skipped', () => {
  const sel = selectRedescribeCandidates([vagueLook, vaguePiece], ['l2']);
  assert.equal(sel.candidates.map(r => r.id).join(','), 'p1');
  assert.equal(sel.skippedDone, 1);
  assert.equal(needsRedescription(vagueLook, ['l2']), false);
  assert.equal(needsRedescription(vagueLook, []), true);
});

test('buildRedescribedDescription: look gets rich JSON marker, piece keeps name/category', () => {
  const lookDesc = buildRedescribedDescription(vagueLook, {
    description: 'Red floral midi dress with black sandals',
    pieces: [{ category: 'Dress', description: 'red floral satin midi pencil dress' },
             { category: 'Shoes', description: 'only if visible' }],
    colors: ['red', 'black'], silhouette: 'fitted waist', formula: 'floral dress + sandals',
    mood: 'evening warm', style_notes: 'one statement print, quiet shoes' });
  const parsed = JSON.parse(lookDesc);
  assert.equal(parsed.rich_v, 1);
  assert.equal(parsed.pieces.length, 1, 'placeholder pieces dropped');
  assert.equal(isRichDescription({ photo_type: 'Full Outfit', description: lookDesc }), true,
    're-described look is rich, so reruns skip it');

  const pieceDesc = buildRedescribedDescription(vaguePiece, {
    name: 'Ignored New Name', category: 'Bottom', material: 'ribbed knit',
    description: 'Black fitted ribbed knit top with long sleeves and scoop neck',
    colors: ['black'], silhouette: 'fitted', style_notes: 'quiet base layer' });
  assert.match(pieceDesc, /^Black top \| Top \| ribbed knit \| /);
  assert.equal(isRichDescription({ photo_type: 'Individual Piece', description: pieceDesc }), true);
  assert.throws(() => buildRedescribedDescription(vagueLook, {}), /Empty/);
});

test('batch runner: progress, failure isolation, no-image skip', async () => {
  const progress = [];
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const summary = await runRedescribeBatch(rows, {
    processItem: async (row) => {
      if (row.id === 'b') throw new Error('api down');
      if (row.id === 'c') return 'no-image';
      return 'done';
    },
    onProgress: (s) => progress.push(s.processed + '/' + s.total),
  });
  assert.equal(progress.join(','), '1/4,2/4,3/4,4/4');
  assert.equal(summary.done, 2); assert.equal(summary.failed, 1);
  assert.equal(summary.skippedNoImage, 1); assert.equal(summary.stopped, false);
  assert.match(redescribeSummaryText(summary, 5), /2 improved, 1 skipped \(no usable photo\), 1 failed.*5 already detailed/);
});

test('batch runner: cancel and repeated-error stop', async () => {
  let n = 0;
  const cancelled = await runRedescribeBatch([{ id: 'a' }, { id: 'b' }, { id: 'c' }], {
    processItem: async () => { n++; return 'done'; },
    shouldCancel: () => n >= 1,
  });
  assert.equal(cancelled.done, 1); assert.equal(cancelled.cancelled, true);
  assert.match(redescribeSummaryText(cancelled, 0), /resume where it left off/);

  const stopped = await runRedescribeBatch(
    [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }], {
      processItem: async () => { throw new Error('rate limited'); },
    });
  assert.equal(stopped.failed, 3, 'stops after 3 consecutive errors');
  assert.equal(stopped.processed, 3);
  assert.equal(stopped.stopReason, 'repeated-errors');
});

test('UI wiring: button, pause/cancel, confirm count, update payload, gallery stays visual', () => {
  assert.match(html, /id="redescribe-btn" onclick="startRedescribe\(\)">Improve descriptions</);
  assert.match(html, /onclick="toggleRedescribePause\(\)">Pause</);
  assert.match(html, /onclick="cancelRedescribe\(\)">Cancel</);
  assert.match(html, /confirm\('Improve '\+sel\.candidates\.length\+' descriptions behind the scenes\?/);
  assert.match(html, /sb\.from\('outfits'\)\.update\(\{description:newDesc\}\)\.eq\('id',row\.id\)/);
  assert.match(html, /wb_redescribedIds/);
  assert.match(html, /Your gallery stays pictures only/);
  // Gallery cards: pictures + piece name overlay only, no description text block
  const gallery = html.slice(html.indexOf('async function loadGallery()'), html.indexOf('async function deleteItem'));
  assert.doesNotMatch(gallery, /redescribe|rich_v|style_notes/);
  assert.match(gallery, /gallery-img/);
});

test('upload paths all get rich analysis automatically', () => {
  // Archive piece/look + calendar mirror share analyzePhoto -> strict rich schema
  assert.match(html, /async function analyzePhotoStrict/);
  assert.match(html, /richAnalysisSystem\(isPiece\)/);
  assert.match(html, /var analysed=await analyzePhoto\(imageData,false\)/);
  assert.match(html, /var fullDesc=await analyzePhoto\(compressed,isPieces,pieceName,selectedCategoryTag\)/);
  // Batch pieces store rich detail segment
  assert.match(html, /item\.description=parsed\.description/);
  assert.match(html, /\[item\.name,item\.category,item\.material,richDetail\]/);
  // Inspiration photo (incl. shared imports) rich summary, not 12 words
  assert.match(html, /analyzePhotoStrict\(compressed,false\)/);
  assert.doesNotMatch(html, /Extract key style lesson in max 12 words/);
  // Worn context prefers rich descriptions
  assert.match(html, /descriptionRichness\(b\)/);
});

test('regression: stored image shapes normalize (URL, data URL, raw base64)', () => {
  const { normalizeStoredImageSrc } = ctx;
  assert.equal(normalizeStoredImageSrc('https://x.supabase.co/storage/v1/object/public/wardrobe/a.jpg').kind, 'url');
  assert.equal(normalizeStoredImageSrc('data:image/jpeg;base64,AAAA').kind, 'data-url');
  const raw = normalizeStoredImageSrc('A'.repeat(400));
  assert.equal(raw.kind, 'data-url');
  assert.match(raw.src, /^data:image\/jpeg;base64,A+$/);
  assert.equal(normalizeStoredImageSrc(''), null);
  assert.equal(normalizeStoredImageSrc(null), null);
  assert.equal(normalizeStoredImageSrc('not a photo').kind, 'unknown');
});

test('regression: analysis JSON parse tolerates fences/preamble, rejects truncation', () => {
  const { parseAnalysisJsonText } = ctx;
  assert.equal(parseAnalysisJsonText('```json\n{"a":1}\n```').a, 1);
  assert.equal(parseAnalysisJsonText('Here you go: {"a":2} hope that helps').a, 2);
  assert.throws(() => parseAnalysisJsonText('{"description":"cut off mid'));
  assert.throws(() => parseAnalysisJsonText('no json here'), /not JSON/);
});

test('regression: summary shows last error detail on phone', async () => {
  const summary = await runRedescribeBatch([{ id: 'a' }, { id: 'b' }, { id: 'c' }], {
    processItem: async () => { throw new Error('Analysis reply was cut off (too long)'); },
  });
  assert.match(redescribeSummaryText(summary, 0), /Last error: Analysis reply was cut off/);
});

test('regression wiring: strict analysis token budget, retry, decode error', () => {
  assert.match(html, /max_tokens:compact\?2200:1600/);
  assert.doesNotMatch(html, /richAnalysisSystem\(isPiece\),messages:\[\{role:'user',content:\[\{type:'image'/);
  assert.match(html, /stop_reason==='max_tokens'/);
  assert.match(html, /parseAnalysisJsonText\(raw\)/);
  assert.match(html, /img\.onerror=function\(\)\{reject\(new Error\('Photo could not be decoded'\)\)/);
  assert.match(html, /normalizeStoredImageSrc\(img&&\(img\.image_data\|\|img\.image_url\)\)/);
});
