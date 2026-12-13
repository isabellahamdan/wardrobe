import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('// STYLE-INSPO-START');
const end = html.indexOf('// STYLE-INSPO-END');
assert.ok(start >= 0 && end > start, 'style-inspo block present');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(html.slice(start, end), ctx);
const { STYLE_PROFILE_BLOCK, buildInspirationOutfitContext, INSPIRATION_MATCH_RULE,
        INSPO_OUTFIT_MAX_ITEMS, INSPO_OUTFIT_MAX_CHARS_TOTAL } = ctx;

test('style profile is color-forward and archive-grounded', () => {
  assert.match(STYLE_PROFILE_BLOCK, /Black is her real base/);
  assert.match(STYLE_PROFILE_BLOCK, /green\/olive, red, burgundy/);
  assert.match(STYLE_PROFILE_BLOCK, /Do not default to all-neutral/);
  assert.match(STYLE_PROFILE_BLOCK, /defined waist/);
  assert.match(STYLE_PROFILE_BLOCK, /structured layer/);
  assert.match(STYLE_PROFILE_BLOCK, /Recent inspirations outweigh older/);
  assert.ok(STYLE_PROFILE_BLOCK.length < 1600, 'profile block stays compact');
});

test('palette: navy preferred for purchases, owned colorful pieces still styled', () => {
  assert.match(STYLE_PROFILE_BLOCK, /navy\/blue is especially flattering and preferred for future purchases/);
  assert.match(STYLE_PROFILE_BLOCK, /owns and loves orange, hot pink/);
  assert.match(STYLE_PROFILE_BLOCK, /never exclude an owned piece just for its color/);
  // General profile (Travel/Plan too): flattery guidance, not a wearing ban.
  assert.doesNotMatch(html, /AVOID: Orange/);
  assert.match(html, /LESS FLATTERING \(for future purchases prefer BEST COLORS, especially navy\/blue\)/);
  assert.match(html, /NOT a wearing ban/);
  assert.match(html, /never exclude them just for color/);
});

test('inspiration outfits are numbered, recent-first, URL lines stripped', () => {
  const out = buildInspirationOutfitContext([
    { type: 'photo', ai_summary: 'Burgundy knit with wide-leg trousers and loafers', text_content: 'https://www.instagram.com/reel/x' },
    { type: 'text', ai_summary: '', text_content: 'Long skirt with fitted top and knee boots\nhttps://example.com' },
    { type: 'photo', ai_summary: '', text_content: 'https://www.instagram.com/reel/only-url' },
    { type: 'photo', ai_summary: 'short', text_content: '' },
  ]);
  assert.match(out, /INSPO-1: Burgundy knit/);
  assert.match(out, /INSPO-2: Long skirt/);
  assert.doesNotMatch(out, /instagram\.com/);
  assert.doesNotMatch(out, /INSPO-3/);
  assert.match(out, /most recent first/);
});

test('inspiration context is capped by count and total chars', () => {
  const rows = Array.from({ length: 80 }, (_, i) => ({
    type: 'photo', ai_summary: 'Outfit formula number ' + i + ' ' + 'x'.repeat(400), text_content: '',
  }));
  const out = buildInspirationOutfitContext(rows);
  const lines = out.split('\n').filter(l => l.startsWith('INSPO-'));
  assert.ok(lines.length <= INSPO_OUTFIT_MAX_ITEMS, 'count cap');
  assert.ok(lines.join('\n').length <= INSPO_OUTFIT_MAX_CHARS_TOTAL, 'char cap');
  assert.ok(lines.every(l => l.length <= 300), 'per-item cap');
});

test('empty inspiration list yields empty context', () => {
  assert.equal(buildInspirationOutfitContext([]), '');
  assert.equal(buildInspirationOutfitContext(null), '');
});

test('matching rule: build on inspiration with her similar pieces, name it in why', () => {
  assert.match(INSPIRATION_MATCH_RULE, /similar to an inspiration outfit/);
  assert.match(INSPIRATION_MATCH_RULE, /exact WARDROBE_ID/);
  assert.match(INSPIRATION_MATCH_RULE, /Based on your saved inspiration INSPO-3/);
  assert.match(INSPIRATION_MATCH_RULE, /NOT IN ARCHIVE/);
  assert.match(INSPIRATION_MATCH_RULE, /never invent an archive piece/);
  assert.match(INSPIRATION_MATCH_RULE, /never overrides compatibility, weather/);
});

test('Style Me, Travel and Plan prompts wire profile, inspirations and rule', () => {
  assert.match(html, /buildInspirationOutfitContext\(regularInspo\)/);
  assert.match(html, /STYLE_PROFILE_BLOCK\+inspoContext\+inspoOutfitContext/);
  assert.match(html, /INSPIRATION_MATCH_RULE/);
  assert.match(html, /Based on your saved inspiration INSPO-n/);
  // PR #7 parity: Travel and Plan get the same profile + inspiration matching.
  const travel = html.slice(html.indexOf('async function planTravel'), html.indexOf('function renderTravelResult'));
  assert.match(travel, /STYLE_PROFILE_BLOCK\+inspoOutfitContext/);
  assert.match(travel, /INSPIRATION_MATCH_RULE/);
  const plan = html.slice(html.indexOf('async function composePlanAhead'), html.indexOf('function renderPlanResult'));
  assert.match(plan, /STYLE_PROFILE_BLOCK\+inspoOutfitContext/);
  assert.match(plan, /INSPIRATION_MATCH_RULE/);
});
