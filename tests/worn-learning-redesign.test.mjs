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
const { buildWornStyleContext, wornLookText, WORN_LEARNING_RULE, trimWornContext,
        WORN_MAX_ITEMS, WORN_MAX_CHARS_TOTAL } = ctx;

const mirror = (desc, occ = 'Work', wx = 'Mild') => ({
  photo_type: 'Full Outfit', occasion: occ, weather: wx,
  description: JSON.stringify(desc),
});

test('worn context derives profile from mirror looks and numbers examples', () => {
  const out = buildWornStyleContext([
    mirror({ description: 'Black fitted knit tucked into burgundy wide-leg trousers with loafers and a belt',
             pieces: [{ category: 'Top', description: 'black fitted knit' }, { category: 'Bottom', description: 'burgundy wide-leg trousers' }],
             colors: ['black', 'burgundy'], silhouette: 'defined waist', formula: 'fitted knit + wide-leg trousers', mood: 'polished work' }),
    mirror({ description: 'Red floral midi dress with black heeled sandals', colors: ['red', 'black'] }, 'Night Out', 'Warm'),
    mirror({ description: 'Black blazer over white shirt and dark jeans with loafers', colors: ['black', 'white'] }),
    { photo_type: 'Individual Piece', description: 'Black top | Top | knit' },
  ]);
  assert.match(out, /HER WORN LOOKS - LEARN FROM WHAT SHE ACTUALLY WEARS/);
  assert.match(out, /Derived worn profile:/);
  assert.match(out, /black \(\d+\)/);
  assert.match(out, /WORN-1: \[Work\/Mild\] Black fitted knit/);
  assert.match(out, /Formula: fitted knit \+ wide-leg trousers/);
  assert.match(out, /WORN-2:/);
  assert.doesNotMatch(out, /WORN-4:/, 'individual pieces are not worn looks');
});

test('worn context dedupes near-identical looks and caps size', () => {
  const rows = Array.from({ length: 60 }, (_, i) => mirror({
    description: 'Look number ' + i + ' black dress with belt and boots ' + 'x'.repeat(300),
    colors: ['black'],
  }));
  rows.push(rows[0], rows[0]);
  const out = buildWornStyleContext(rows);
  const lines = out.split('\n').filter(l => l.startsWith('WORN-'));
  assert.ok(lines.length <= WORN_MAX_ITEMS, 'count cap');
  assert.ok(out.length <= WORN_MAX_CHARS_TOTAL + 400, 'total cap (header + examples)');
  assert.ok(lines.every(l => l.length <= 320), 'per-item cap');
  assert.equal(buildWornStyleContext([]), '');
  assert.equal(buildWornStyleContext(null), '');
  assert.equal(buildWornStyleContext([{ photo_type: 'Individual Piece', description: 'x'.repeat(50) }]), '');
});

test('plain-text worn descriptions still teach', () => {
  const t = wornLookText({ photo_type: 'Full Outfit', occasion: 'Day', weather: 'Warm', description: 'White shirt tucked into olive wide-leg trousers with gold hoops' });
  assert.match(t, /\[Day\/Warm\] White shirt/);
});

test('worn rule: patterns not copies, worn wins over inspiration', () => {
  assert.match(WORN_LEARNING_RULE, /actually chose and wore/);
  assert.match(WORN_LEARNING_RULE, /Do NOT copy or repeat an exact WORN-n outfit/);
  assert.match(WORN_LEARNING_RULE, /when the two conflict, the worn pattern wins/);
  assert.match(WORN_LEARNING_RULE, /never overrides compatibility, weather, diversity or past-feedback/);
});

test('trimWornContext keeps header profile and caps examples for redo/swap', () => {
  const full = buildWornStyleContext(Array.from({ length: 10 }, (_, i) =>
    mirror({ description: 'Distinct worn look ' + i + ' with black trousers and a colorful blouse and heels' })));
  const trimmed = trimWornContext(full, 3, 120);
  assert.match(trimmed, /Derived worn profile:/);
  assert.equal(trimmed.split('\n').filter(l => l.startsWith('WORN-')).length, 3);
  assert.equal(trimWornContext('', 3, 120), '');
});

test('worn learning wired into Style Me, Travel, Plan, Redo and Swap', () => {
  assert.ok((html.match(/buildWornStyleContext\(looks\)/g) || []).length >= 3, 'compose/travel/plan build it');
  assert.match(html, /inspoOutfitContext\+wornStyleContext\+fbContext/, 'Style Me prompt');
  assert.ok((html.match(/WORN_LEARNING_RULE/g) || []).length >= 6, 'rule in all prompt builders');
  assert.match(html, /trimWornContext\(o\.wornContext/, 'redo builder');
  assert.match(html, /trimWornContext\(opts\.wornContext/, 'swap builder');
  assert.match(html, /window\._lastWornContext=wornStyleContext/);
});

test('calendar worn-date on mirror upload, existing localStorage, no schema change', () => {
  assert.match(html, /id="worn-date-input"/);
  assert.match(html, /I wore this on/);
  assert.match(html, /logWornToCalendar\(wornDate/);
  assert.match(html, /localStorage\.setItem\('wb_whatIWore'/);
  assert.match(html, /Added to your calendar/);
  // Calendar mirror save analyses and archives the look so it teaches
  assert.match(html, /analyzePhoto\(imageData,false\)/);
  assert.match(html, /photo_type:'Full Outfit',description:analysed/);
});

test('mirror analysis prompt asks pieces, colors, silhouette, formula, mood', () => {
  assert.match(html, /mirror photo of an outfit Isabella actually wore/);
  assert.match(html, /"formula"/);
  assert.match(html, /"mood"/);
  assert.match(html, /never invent pieces/);
});

test('redesign layer: ivory, burgundy, serif display, soft cards, pill controls', () => {
  assert.match(html, /PR9 redesign: elevated editorial/);
  assert.match(html, /--bg:#FAF7F2/);
  assert.match(html, /--burgundy:#6B2D3E/);
  assert.match(html, /family=Inter/);
  assert.match(html, /\.piece-card\{[^}]*border-radius:var\(--radius\)/);
  assert.match(html, /\.btn-primary\{[^}]*border-radius:999px/);
  assert.match(html, /\.gallery-grid[^{]*\{background:transparent;gap:12px\}/);
  assert.match(html, /\.travel-day-card\{[^}]*box-shadow/);
});
