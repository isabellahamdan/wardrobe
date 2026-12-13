import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('// STYLE-COMPAT-START');
const end = html.indexOf('// STYLE-COMPAT-END');
assert.ok(start >= 0 && end > start, 'style-compat block present');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(html.slice(start, end), ctx);
const { validateStyleOptions, repairStyleOptions, isArchivedOuterwearDescription } = ctx;

const codes = (options, c) => validateStyleOptions(options, c).map(v => v.code);
const rainCtx = { weather: 'Cold/Rain', extraNotes: '', outerwearIds: [] };

// Screenshot Look 1 (2026-12-13): floral maxi dress + lace top under it +
// invented trench + studded slingbacks in rain.
const look1 = { pieces: [
  { category: 'Dress', name: 'Red floral print sleeveless maxi dress, fluid and floor-skimming', wardrobeId: 'dress1' },
  { category: 'Top', name: 'Black synthetic V-neck top with sheer lace sleeves, worn under the dress so the lace cuffs show at the wrists', wardrobeId: 'top1' },
  { category: 'Outerwear', name: 'Classic double-breasted trench in cool taupe', note: 'The archive has no coat or trench pieces', wardrobeId: null },
  { category: 'Shoes', name: 'Black leather studded pointed-toe slingback heels. The heel lifts the maxi hem off wet ground.', wardrobeId: 'shoe1' },
]};
// Screenshot Look 2: same dress as pinafore over striped top + invented wool
// coat + burgundy ballet flats in rain.
const look2 = { pieces: [
  { category: 'Dress', name: 'Red floral print sleeveless maxi dress, worn as a pinafore-style layer over a striped long-sleeve', wardrobeId: 'dress1' },
  { category: 'Top', name: 'Black and white striped cotton long-sleeve top, layered under the dress', wardrobeId: 'top2' },
  { category: 'Outerwear', name: 'Oversized long wool coat in deep chocolate brown', note: 'Not in the archive', wardrobeId: null },
  { category: 'Shoes', name: 'Burgundy leather elasticated ballet flats. Leather handles rain.', wardrobeId: 'shoe2' },
]};

test('screenshot look 1 is flagged', () => {
  const c = codes([look1], rainCtx);
  assert.ok(c.includes('dress-with-top-bottom'), c.join(','));
  assert.ok(c.includes('rain-shoes'), c.join(','));
  assert.ok(c.includes('implausible-detail'), c.join(','));
  assert.ok(c.includes('statement-pileup'), c.join(','));
});

test('screenshot look 2 is flagged', () => {
  const c = codes([look2], rainCtx);
  assert.ok(c.includes('dress-with-top-bottom'), c.join(','));
  assert.ok(c.includes('pattern-clash'), c.join(','));
  assert.ok(c.includes('rain-shoes'), c.join(','));
});

test('not-in-archive outerwear is allowed while archive is incomplete', () => {
  assert.ok(!codes([look1], rainCtx).includes('invented-outerwear'));
  assert.ok(!codes([look2], rainCtx).includes('invented-outerwear'));
});

test('loose blouse under stone-embellished dress is flagged', () => {
  const look = { pieces: [
    { category: 'Dress', name: 'Stone-embellished evening dress', wardrobeId: 'd1' },
    { category: 'Top', name: 'Loose blouse worn under the dress', wardrobeId: 't1' },
    { category: 'Shoes', name: 'Black closed pumps', wardrobeId: 's1' },
  ]};
  assert.ok(codes([look], { weather: 'Mild', extraNotes: '', outerwearIds: [] }).includes('dress-with-top-bottom'));
});

test('valid cold dress + archived coat + boots passes', () => {
  const look = { pieces: [
    { category: 'Dress', name: 'Red floral print sleeveless maxi dress', wardrobeId: 'dress1' },
    { category: 'Outerwear', name: 'Taupe trench coat', wardrobeId: 'coat1' },
    { category: 'Shoes', name: 'Black leather ankle boots with grip', wardrobeId: 'boot1' },
  ], wardrobeGap: '' };
  assert.equal(codes([look], { weather: 'Cold/Rain', extraNotes: '', outerwearIds: ['coat1'] }).length, 0);
});

test('explicitly requested dress layering is allowed', () => {
  const look = { pieces: [
    { category: 'Dress', name: 'Black pinafore dress', wardrobeId: 'd1' },
    { category: 'Top', name: 'White fitted long-sleeve top layered under the dress', wardrobeId: 't1' },
    { category: 'Shoes', name: 'Black loafers', wardrobeId: 's1' },
  ]};
  assert.equal(codes([look], { weather: 'Mild', extraNotes: 'Please layer a top under my pinafore dress', outerwearIds: [] }).length, 0);
});

test('missing outerwear in cold with archived coats is flagged', () => {
  const look = { pieces: [
    { category: 'Top', name: 'Cream knit sweater', wardrobeId: 't1' },
    { category: 'Bottom', name: 'Black trousers', wardrobeId: 'b1' },
    { category: 'Shoes', name: 'Black boots', wardrobeId: 's1' },
  ]};
  assert.ok(codes([look], { weather: 'Winter', extraNotes: '', outerwearIds: ['coat1'] }).includes('missing-outerwear'));
});

test('repair strips violating pieces and labels the gap', () => {
  const [repaired] = repairStyleOptions([look1], rainCtx);
  const cats = repaired.pieces.map(p => p.category);
  assert.ok(!cats.includes('Top'), cats.join(','));
  assert.ok(cats.includes('Outerwear'), cats.join(',')); // not-in-archive coat stays
  assert.ok(!cats.includes('Shoes'), cats.join(','));
  assert.match(repaired.wardrobeGap, /Wardrobe gap/);
  assert.equal(codes([repaired], rainCtx).length, 0);
});

test('outerwear detection covers category segment and plain descriptions', () => {
  assert.equal(isArchivedOuterwearDescription('Taupe trench | Outerwear | gabardine'), true);
  assert.equal(isArchivedOuterwearDescription('Black wool coat, long'), true);
  assert.equal(isArchivedOuterwearDescription('Cream cardigan | Top | knit'), true);
  assert.equal(isArchivedOuterwearDescription('Red floral dress | Dress | maxi'), false);
  assert.equal(isArchivedOuterwearDescription('White shirt | Top | cotton'), false);
});

test('prompt carries compatibility rules and gap schema', () => {
  assert.match(html, /NEVER combine a Dress with a Top or Bottom/);
  assert.match(html, /ONE STATEMENT AT A TIME/);
  assert.match(html, /closed toe AND closed heel/);
  assert.match(html, /wardrobeGap/);
  assert.match(html, /validateStyleOptions\(currentOptions,compatCtx\)/);
});

// Isabella's PR #6 phone test (2026-12-13): Piece mode anchored on her
// red floral satin midi pencil skirt. Both looks: black tank + skirt +
// same red cardigan. "The only piece constant should have been the skirt."
const skirtAnchor = { category: 'Bottom', name: 'Red floral satin midi pencil skirt, your anchor piece, hugging the hips and falling to mid-calf', wardrobeId: 'skirt1' };
const redCardigan = { category: 'Outerwear', name: 'Red textured cropped short-sleeve cardigan worn over the black tank', wardrobeId: 'card1' };
const cloneLook1 = { pieces: [
  { category: 'Top', name: 'Black textured knit sleeveless tank, fitted and tucked into the skirt waistband', wardrobeId: 'tank1' },
  skirtAnchor,
  redCardigan,
  { category: 'Shoes', name: 'Black pointed-toe heels', wardrobeId: 'shoe1' },
]};
const cloneLook2 = { pieces: [
  { category: 'Top', name: 'Black ribbed cotton fitted tank top, tucked neatly into the pencil skirt', wardrobeId: 'tank2' },
  { ...skirtAnchor, name: 'Red floral satin midi pencil skirt, your anchor piece, with its mid-calf line elongating the leg' },
  { ...redCardigan, name: 'Red textured cropped short-sleeve cardigan worn over the tank, a soft textured layer against the glossy satin' },
  { category: 'Shoes', name: 'Black pointed-toe heels', wardrobeId: 'shoe1' },
]};
const pieceCtx = { weather: 'Mild', extraNotes: '', outerwearIds: [], anchorId: 'skirt1' };

test('Isabella clone looks around skirt anchor are flagged', () => {
  const c = codes([cloneLook1, cloneLook2], pieceCtx);
  assert.ok(c.includes('looks-too-similar'), c.join(','));
  assert.ok(c.includes('near-identical-tops'), c.join(','));
  const msg = validateStyleOptions([cloneLook1, cloneLook2], pieceCtx)
    .find(v => v.code === 'looks-too-similar').message;
  assert.match(msg, /Only the anchor piece may repeat/);
  assert.match(msg, /different top in BOTH color and type/);
});

test('diverse pair around same anchor passes', () => {
  const lookA = { pieces: [
    { category: 'Top', name: 'White cotton shirt, tucked in', wardrobeId: 'shirt1' },
    skirtAnchor,
    { category: 'Outerwear', name: 'Navy blazer', wardrobeId: 'blazer1' },
    { category: 'Shoes', name: 'Black leather loafers', wardrobeId: 'loafer1' },
  ]};
  const lookB = { pieces: [
    { category: 'Top', name: 'Green silk blouse with soft sleeves', wardrobeId: 'blouse1' },
    skirtAnchor,
    { category: 'Shoes', name: 'Burgundy ankle boots', wardrobeId: 'boot1' },
  ]};
  assert.equal(codes([lookA, lookB], pieceCtx).length, 0);
});

test('general Style Me duplicate pair is flagged (no anchor)', () => {
  const a = { pieces: [
    { category: 'Top', name: 'White cotton shirt', wardrobeId: 't1' },
    { category: 'Bottom', name: 'Black tailored trousers', wardrobeId: 'b1' },
    { category: 'Shoes', name: 'Black loafers', wardrobeId: 's1' },
  ]};
  const b = { pieces: [
    { category: 'Top', name: 'White cotton shirt', wardrobeId: 't1' },
    { category: 'Bottom', name: 'Black tailored trousers', wardrobeId: 'b1' },
    { category: 'Shoes', name: 'Brown ankle boots', wardrobeId: 's2' },
  ]};
  const c = codes([a, b], { weather: 'Mild', extraNotes: '', outerwearIds: [] });
  assert.ok(c.includes('looks-too-similar'), c.join(','));
});

test('diversity repair de-clones look 2 and labels the gap', () => {
  const repaired = repairStyleOptions([cloneLook1, cloneLook2], pieceCtx);
  // Anchor skirt stays in both; repeated cardigan/shoes and clone top go.
  assert.ok(repaired[1].pieces.some(p => p.wardrobeId === 'skirt1'));
  assert.ok(!repaired[1].pieces.some(p => p.wardrobeId === 'card1'));
  assert.ok(!repaired[1].pieces.some(p => p.wardrobeId === 'tank2'));
  assert.match(repaired[1].wardrobeGap, /duplicated Look 1/);
  assert.match(repaired[1].wardrobeGap, /genuinely different second look/);
  const c = codes(repaired, pieceCtx);
  assert.ok(!c.includes('looks-too-similar'), c.join(','));
  assert.ok(!c.includes('near-identical-tops'), c.join(','));
});

test('prompt and retry carry the look-diversity rule', () => {
  assert.match(html, /LOOK DIVERSITY \(non-negotiable\)/);
  assert.match(html, /ONLY the anchor piece may repeat/);
  assert.match(html, /two black tanks are the SAME choice/);
  assert.match(html, /anchorId:anchorPiece\?anchorPiece\.id:null/);
  // Retry prompt repeats the diversity instruction.
  assert.match(html, /LOOK DIVERSITY: the two looks must be genuinely different outfits/);
});
