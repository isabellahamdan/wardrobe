import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
const moduleStart = script.indexOf('// ── PR #10 full set');
const moduleCode = script.slice(moduleStart);
const batchHelper = script.slice(script.indexOf('function batchItemNeedsReview'), script.indexOf('async function analyzeBatchItem'));
const ctx = {
  console, window: {}, document: { getElementById: () => null },
  localStorage: { getItem: () => null, setItem: () => {} },
  ACCESSORY_CATS: ['Accessory', 'Bag', 'Jewellery'],
  currentOptions: [], currentOptionIdx: 0, selectedOccasion: 'Day', selectedWeatherStyle: 'Warm',
  suggestedOutfitPieces: () => [], sb: { from: () => ({ insert: async () => ({}) }) },
};
vm.createContext(ctx);
vm.runInContext(batchHelper + '\n' + moduleCode, ctx);

test('expanded reject chips: her reasons, all three flows, tell-me-more optional', () => {
  assert.deepEqual([...ctx.REJECT_REASONS], ["Doesn't go together", 'Material / fabric', 'Shape / silhouette',
    'Colour', 'Too formal', 'Too casual', 'Weather', 'Repeat']);
  for (const r of ctx.REJECT_REASONS) assert.ok(html.includes(r.replace("'", "\\'")) || html.includes(r), r);
  assert.match(html, /rejectChipsHtml\('travel',dayIdx-1\)/);
  assert.match(html, /rejectChipsHtml\('plan',evIdx\)/);
  assert.match(html, /Tell me more \(optional\)/);
  assert.ok(html.includes('toggleMicForFeedback'));
  const chips = ctx.rejectChipsHtml('travel', 2);
  assert.match(chips, /saveRejectReason\('travel',2,/);
  assert.match(chips, /Tell me more \(optional\)/);
  assert.match(html, /feedback:'dislike',\s*\n?\s*reason:'Thumbs down: '\+reason/);
});

test('packing checklist dedupes day+evening capsule, tick/manual/reset persisted', () => {
  const result = { outfits: [
    { day: 'Day 1 - Day', occasion: 'Work', outfit: { top: { name: 'White silk blouse' }, bottom: { name: 'Navy trousers' }, shoes: { name: 'Black loafers' }, accessories: { name: 'Gold hoops' } } },
    { day: 'Day 1 - Evening', occasion: 'Evening dinner', outfit: { top: { name: 'Black slip dress' }, shoes: { name: 'Black loafers' }, accessories: { name: 'Gold hoops' } } },
  ], packingList: { tops: ['White silk blouse'], extras: ['Sunscreen'] } };
  const items = ctx.buildPackingChecklist(result);
  assert.equal(items.length, 6);
  assert.equal(items.filter(i => i.name === 'Black loafers').length, 1);
  assert.ok(items.some(i => i.cat === 'Extras' && i.name === 'Sunscreen'));
  assert.match(html, /wb_packingChecklist/);
  assert.match(html, /function togglePackingItem/);
  assert.match(html, /function addPackingManual/);
  assert.match(html, /function resetPackingChecklist/);
  assert.match(html, /packed/);
});

test('Miami capsule summary counts looks and finite gaps', () => {
  const cap = ctx.capsuleSummary({ outfits: [
    { day: 'Day 1 - Day', occasion: 'Work', outfit: { top: { name: 'Blouse' }, bottom: { name: 'Trousers' }, shoes: { name: 'Loafers' } }, wardrobeGap: 'No light blazer catalogued' },
    { day: 'Day 1 - Evening', occasion: 'Evening dinner', outfit: { top: { name: 'Dress' }, shoes: { name: 'Heels' } } },
  ] });
  assert.equal(cap.looks, 2); assert.equal(cap.eveningLooks, 1); assert.equal(cap.dayLooks, 1);
  assert.ok(cap.gaps.some(g => /blazer/.test(g)));
  assert.ok(cap.gaps.some(g => /accessories/.test(g)));
  assert.match(html, /Miami capsule/);
  assert.match(html, /Finite gap list/);
});

test('wear stats: most worn, neglected, category and colour wears', () => {
  const rows = [
    { id: 1, photo_type: 'Individual Piece', description: 'Navy wide-leg trousers | Bottom | wool | navy', image_url: 'a' },
    { id: 2, photo_type: 'Individual Piece', description: 'Orange blouse | Top | silk | orange', image_url: 'b' },
    { id: 3, photo_type: 'Individual Piece', description: 'Black loafers | Shoes | leather | black', image_url: 'c' },
    { id: 4, photo_type: 'Full Outfit', description: 'mirror look' },
  ];
  const wore = [
    { date: '2026-12-14', pieces: ['bottom: Navy wide-leg trousers', 'shoes: Black loafers'] },
    { date: '2026-12-10', pieces: ['bottom: Navy wide-leg trousers'] },
  ];
  const stats = ctx.computeWearStats(rows, wore, '2026-12-16');
  assert.equal(stats.totalPieces, 3); assert.equal(stats.totalLooks, 1); assert.equal(stats.loggedDays, 2);
  assert.equal(stats.mostWorn[0].name, 'Navy wide-leg trousers');
  assert.equal(stats.mostWorn[0].wears, 2);
  assert.ok(stats.neglected.some(x => x.name === 'Orange blouse'));
  assert.equal(stats.wearsByCategory.Bottom, 2);
  assert.equal(stats.wearsByColor.navy, 2);
  assert.match(html, /id="btn-stats"/);
  assert.match(html, /Cost-per-wear is skipped/);
});

test('batch cataloguing: sequential queue, pause/cancel/resume, review only uncertain', () => {
  assert.match(html, /async function processBatchQueue\(\)/);
  assert.match(html, /status:'queued'/);
  assert.match(html, /function toggleBatchPause/);
  assert.match(html, /function cancelBatchAnalysis/);
  assert.match(html, /function resumeBatchAnalysis/);
  assert.match(html, /Show only to check/);
  assert.match(html, /"seasons":\["Warm","Mild","Cold\/Rain","Winter"\]/);
  assert.equal(ctx.batchItemNeedsReview({ name: 'Navy coat', category: 'Outerwear', occasions: ['Work'], weathers: ['Winter'], confidence: 'high' }), false);
  assert.equal(ctx.batchItemNeedsReview({ name: 'Navy coat', category: 'Outerwear', occasions: ['Work'], weathers: ['Winter'], confidence: 'low' }), true);
  assert.equal(ctx.batchItemNeedsReview({ name: '', category: '', occasions: [], weathers: [] }), true);
  assert.equal(ctx.batchItemNeedsReview({ name: 'Gold hoops', category: 'Jewellery', occasions: [], weathers: [], confidence: 'high' }), false);
});

test('buy check parses verdict, duplicates, outfits; palette guidance, no shopping', () => {
  const check = ctx.parseBuyCheckResponse('```json {"item":"Navy blazer","verdict":"Think twice","duplicates":["Black blazer"],"outfits":["a","b","c","d"],"gap_or_repeat":"repeat","color_guidance":"navy flatters","uncertainty":"fabric unseen"} ```');
  assert.equal(check.verdict, 'Think twice');
  assert.equal(check.outfits.length, 3);
  assert.deepEqual([...check.duplicates], ['Black blazer']);
  assert.match(html, /Should I buy this\?/);
  assert.match(html, /never treat colour as a ban/);
  assert.match(html, /No shopping links/);
  assert.doesNotMatch(html.slice(html.indexOf('async function runBuyCheck'), html.indexOf('async function runBuyCheck') + 3000), /https?:\/\/(www\.)?(zara|amazon|zalando)/i);
});

test('visual filters: colour dots, season, not-worn-lately, inspirations type', () => {
  assert.match(html, /id="visual-filters"/);
  assert.match(html, /class="color-dot/);
  assert.match(html, /Not worn lately/);
  assert.match(html, /id="btn-inspirations-type"/);
  const item = { description: 'Navy trousers | Bottom | navy', weather: 'Mild,Winter' };
  assert.equal(ctx.archiveItemMatchesVisualFilters(item, { color: 'navy', season: 'Winter', notWorn: false }, []), true);
  assert.equal(ctx.archiveItemMatchesVisualFilters(item, { color: 'red', season: 'All', notWorn: false }, []), false);
  const wore = [{ date: new Date().toISOString().slice(0, 10), pieces: ['bottom: Navy trousers'] }];
  assert.equal(ctx.archiveItemMatchesVisualFilters(item, { color: 'All', season: 'All', notWorn: true }, wore), false);
  assert.equal(ctx.archiveItemMatchesVisualFilters(item, { color: 'All', season: 'All', notWorn: true }, []), true);
});
