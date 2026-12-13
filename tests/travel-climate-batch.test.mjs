import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function block(a,b){const s=html.indexOf(a),e=html.indexOf(b);assert.ok(s>=0&&e>s,a);return html.slice(s,e);}
const ctx={};vm.createContext(ctx);
vm.runInContext(block('// STYLE-COMPAT-START','// STYLE-COMPAT-END'),ctx);
vm.runInContext(block('// PARITY-START','// PARITY-END'),ctx);
vm.runInContext(block('// CLIMATE-BATCH-START','// CLIMATE-BATCH-END'),ctx);
const {climateProfileFromTemps,weatherOverrideProfile,climateAssumptionText,travelBatchSize,chunkTripDays,isTruncatedAiResponse,usedPiecesSummary,mergeTravelResults,validateParityEntries}=ctx;

test('climate profile from historical temps',()=>{
  assert.equal(climateProfileFromTemps(31,0.1),'Hot');
  assert.equal(climateProfileFromTemps(26,0.1),'Warm');
  assert.equal(climateProfileFromTemps(18,0.1),'Mild');
  assert.equal(climateProfileFromTemps(9,0.6),'Cold/Rain');
  assert.equal(climateProfileFromTemps(2,0.1),'Winter');
});
test('assumption wording labelled, not forecast; override profiles',()=>{
  const t=climateAssumptionText('Lisbon, Portugal','January','Warm',18,26);
  assert.match(t,/Assuming typical January weather in Lisbon/);
  assert.match(t,/not a forecast/); assert.match(t,/tap a weather option/);
  assert.equal(weatherOverrideProfile('Rainy'),'Cold/Rain');
  assert.equal(weatherOverrideProfile('Hot'),'Warm to Hot');
  assert.match(html,/selectTravelWeather\('Rainy',this\)/);
  assert.match(html,/archive-api\.open-meteo\.com/);
  assert.doesNotMatch(html,/Proceeding without forecast/);
});
test('warm assumption does not force outerwear; cold/rain does',()=>{
  const mk=weather=>({label:'Day 1',weather,notes:'',why:'',outfit:{top:{name:'White cotton shirt',wardrobeId:'t1'},bottom:{name:'Navy trousers',wardrobeId:'b1'},shoes:{name:'Tan sandals',wardrobeId:'s1'},outerwear:{name:'',wardrobeId:null},accessories:{name:'',wardrobeId:null}}});
  assert.ok(!validateParityEntries([mk('Warm')]).some(v=>v.code==='missing-outerwear'));
  assert.ok(validateParityEntries([mk('Cold/Rain')]).some(v=>v.code==='missing-outerwear'));
});
test('batching: evening looks batch smaller, chunks cover all days',()=>{
  assert.equal(travelBatchSize(7,'Work trip, evening dinners'),2);
  assert.equal(travelBatchSize(7,'Tourism'),3);
  assert.deepEqual(JSON.parse(JSON.stringify(chunkTripDays(7,2))),[[1,2],[3,4],[5,6],[7,7]]);
});
test('truncation detection + merge dedupes packing, keeps outfits',()=>{
  assert.equal(isTruncatedAiResponse({stop_reason:'max_tokens'},'{"a":1}'),true);
  assert.equal(isTruncatedAiResponse({},'{"a":'),true);
  assert.equal(isTruncatedAiResponse({stop_reason:'end_turn'},'{"a":1}'),false);
  const part=(day,top)=>({tripTitle:'T',outfits:[{day,outfit:{top:{name:top},bottom:{name:'Jeans'},shoes:{name:'Sandals'}}}],packingList:{tops:[top],bottoms:['Jeans'],shoes:['Sandals'],outerwear:[],accessories:[],extras:[]}});
  const m=mergeTravelResults([part('Day 1','Red top'),part('Day 2','Blue top')]);
  assert.equal(m.outfits.length,2); assert.deepEqual(JSON.parse(JSON.stringify(m.packingList.bottoms)),['Jeans']);
  assert.deepEqual(JSON.parse(JSON.stringify(usedPiecesSummary(m.outfits).tops)),['Red top','Blue top']);
  // wiring: auto-split on truncation, compact retry, inputs preserved message
  assert.match(html,/callTravelBatch\(\[range\[0\],mid\]/);
  assert.match(html,/if\(!compact\)return callTravelBatch\(range,used,true\)/);
  assert.match(html,/Your trip details are still here/);
  assert.doesNotMatch(html,/Response was cut off \(too long\)\. Try fewer days/);
});
