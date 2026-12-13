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
const ctx = {};
vm.createContext(ctx);
vm.runInContext(block('// STYLE-COMPAT-START', '// STYLE-COMPAT-END'), ctx);
vm.runInContext(block('// STYLE-INSPO-START', '// STYLE-INSPO-END'), ctx);
vm.runInContext(block('// PARITY-START', '// PARITY-END'), ctx);
const { PARITY_RULES_BLOCK, validateParityEntries, repairParityEntries, parityRetryInstruction } = ctx;
const codes = entries => validateParityEntries(entries).map(v => v.code);

const coldDay = (top, bottom, extra = {}) => ({
  label: extra.label || 'Day 1', weather: 'Cold with frequent rain', notes: '',
  why: extra.why || '', stylistNote: '',
  outfit: {
    top, bottom,
    shoes: { name: 'Black leather ankle boots with grip', wardrobeId: 'boot1' },
    outerwear: { name: 'Navy wool coat', wardrobeId: null },
    accessories: { name: '', wardrobeId: null },
  },
});

test('parity rules carry weather, compatibility, archive truth, capsule-not-clones, why', () => {
  assert.match(PARITY_RULES_BLOCK, /closed toe AND closed heel/);
  assert.match(PARITY_RULES_BLOCK, /no slingbacks, sandals, open heels or ballet flats in rain\/cold/i);
  assert.match(PARITY_RULES_BLOCK, /maxi hem must clear wet ground/);
  assert.match(PARITY_RULES_BLOCK, /Dress is a complete outfit/);
  assert.match(PARITY_RULES_BLOCK, /pinafore\/jumper dress/);
  assert.match(PARITY_RULES_BLOCK, /ONE STATEMENT AT A TIME/);
  assert.match(PARITY_RULES_BLOCK, /never invent construction details/);
  assert.match(PARITY_RULES_BLOCK, /never fabricate an ID/);
  assert.match(PARITY_RULES_BLOCK, /NOT IN ARCHIVE/);
  assert.match(PARITY_RULES_BLOCK, /CAPSULE, NOT CLONES/);
  assert.match(PARITY_RULES_BLOCK, /TYPICAL CLIMATE/); assert.match(PARITY_RULES_BLOCK, /never present an assumption as a forecast/);
  assert.match(PARITY_RULES_BLOCK, /Based on your saved inspiration INSPO-n/);
});

test('travel/plan prompts wire profile, inspirations, parity rules, why schema', () => {
  const travel = html.slice(html.indexOf('async function planTravel'), html.indexOf('function renderTravelResult'));
  assert.match(travel, /STYLE_PROFILE_BLOCK\+inspoOutfitContext/);
  assert.match(travel, /PARITY_RULES_BLOCK/);
  assert.match(travel, /INSPIRATION_MATCH_RULE/);
  assert.match(travel, /buildInspirationOutfitContext\(regularInspo\)/);
  assert.match(travel, /"why":"Based on your saved inspiration INSPO-n/);
  assert.match(travel, /validateParityEntries\(travelEntries\(result\)\)/);
  assert.match(travel, /parityRetryInstruction\(travelViolations\)/);
  assert.match(travel, /repairParityEntries\(travelEntries\(result\)\)/);
  const plan = html.slice(html.indexOf('async function composePlanAhead'), html.indexOf('function renderPlanResult'));
  assert.match(plan, /STYLE_PROFILE_BLOCK\+inspoOutfitContext/);
  assert.match(plan, /PARITY_RULES_BLOCK/);
  assert.match(plan, /INSPIRATION_MATCH_RULE/);
  assert.match(plan, /"why":"Based on your saved inspiration INSPO-n/);
  assert.match(plan, /validateParityEntries\(planEntries\(result\)\)/);
  assert.match(plan, /parityRetryInstruction\(planViolations\)/);
  assert.match(plan, /repairParityEntries\(planEntries\(result\)\)/);
  // Why lines render in both results.
  assert.match(html, /if\(day\.why\)html\+='<div class="travel-stylist-note">Why: '/);
  assert.match(html, /if\(ev\.why\)html\+='<div class="travel-stylist-note">Why: '/);
});

test('validator flags dress+bottom, pattern clash, rain shoes, missing outerwear', () => {
  const dressDay = coldDay(
    { name: 'Red floral satin midi dress', wardrobeId: 'd1' },
    { name: 'Black striped trousers', wardrobeId: 'b1' });
  assert.ok(codes([dressDay]).includes('dress-with-top-bottom'));
  assert.ok(codes([dressDay]).includes('pattern-clash'));
  const rainShoes = coldDay(
    { name: 'White cotton shirt', wardrobeId: 't1' },
    { name: 'Navy tailored trousers', wardrobeId: 'b2' });
  rainShoes.outfit.shoes = { name: 'Burgundy ballet flats', wardrobeId: 's1' };
  assert.ok(codes([rainShoes]).includes('rain-shoes'));
  const noCoat = coldDay(
    { name: 'White cotton shirt', wardrobeId: 't1' },
    { name: 'Navy tailored trousers', wardrobeId: 'b2' });
  noCoat.outfit.outerwear = { name: '', wardrobeId: null };
  assert.ok(codes([noCoat]).includes('missing-outerwear'));
});

test('capsule repeats pass; identical outfit and repeated top flag', () => {
  const day1 = coldDay({ name: 'White cotton shirt', wardrobeId: 't1' },
    { name: 'Navy tailored trousers', wardrobeId: 'b1' }, { label: 'Day 1' });
  const day2 = coldDay({ name: 'Burgundy knit sweater', wardrobeId: 't2' },
    { name: 'Navy tailored trousers', wardrobeId: 'b1' }, { label: 'Day 2' });
  // Same bottom/boots/coat across days = good capsule packing.
  assert.equal(codes([day1, day2]).length, 0);
  const clone = coldDay({ name: 'White cotton shirt', wardrobeId: 't1' },
    { name: 'Navy tailored trousers', wardrobeId: 'b1' }, { label: 'Day 2' });
  assert.ok(codes([day1, clone]).includes('clone-outfit'));
  const capsuleClone = coldDay({ name: 'White cotton shirt', wardrobeId: 't1' },
    { name: 'Navy tailored trousers', wardrobeId: 'b1' },
    { label: 'Day 2', why: 'Capsule repeat: same outfit re-worn for the flight home, packing light.' });
  assert.ok(!codes([day1, capsuleClone]).includes('clone-outfit'));
  const sameTop = coldDay({ name: 'White cotton shirt', wardrobeId: 't1' },
    { name: 'Black wide-leg trousers', wardrobeId: 'b9' }, { label: 'Day 2' });
  assert.ok(codes([day1, sameTop]).includes('repeated-top'));
});

test('repair strips dress bottom and rain shoes, labels clone gap', () => {
  const bad = coldDay(
    { name: 'Red floral satin midi dress', wardrobeId: 'd1' },
    { name: 'Black trousers', wardrobeId: 'b1' });
  bad.outfit.shoes = { name: 'Black slingback heels', wardrobeId: 's1' };
  const [fixed] = repairParityEntries([bad]);
  assert.equal(fixed.outfit.top.name, 'Red floral satin midi dress');
  assert.equal(fixed.outfit.bottom.name, '');
  assert.equal(fixed.outfit.shoes.name, '');
  assert.match(fixed.wardrobeGap, /closed-toe, closed-heel/);
  const day1 = coldDay({ name: 'White cotton shirt', wardrobeId: 't1' },
    { name: 'Navy tailored trousers', wardrobeId: 'b1' }, { label: 'Day 1' });
  const clone = coldDay({ name: 'White cotton shirt', wardrobeId: 't1' },
    { name: 'Navy tailored trousers', wardrobeId: 'b1' }, { label: 'Day 2' });
  const repaired = repairParityEntries([day1, clone]);
  assert.match(repaired[1].wardrobeGap, /repeats the identical outfit/);
});

test('retry instruction restates parity protections', () => {
  const msg = parityRetryInstruction([{ message: 'Day 2 repeats the identical full outfit' }]);
  assert.match(msg, /identical full outfit/);
  assert.match(msg, /dress never gets a Top\/Bottom/);
  assert.match(msg, /closed toe AND closed heel/);
  assert.match(msg, /capsule rationale in why/);
  assert.match(msg, /INSPO-n/);
});
