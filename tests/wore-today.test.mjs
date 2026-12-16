import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('home I wore this today button and mirror flow wiring', () => {
  assert.match(html, /id="wore-today-home-btn" onclick="openWoreToday\(\)">[^<]*I wore this today/);
  assert.match(html, /id="wore-today-file" accept="image\/\*"/);
  assert.match(html, /id="wore-today-date"/);
  assert.match(html, /id="wore-today-occasion"/);
  assert.match(html, /id="wore-today-weather"/);
  assert.match(html, /onclick="saveWoreToday\(\)"/);
  // date defaults to today, editable
  assert.match(html, /dateInput\.value=todayStrLocal\(\)/);
  // save: rich analysis -> archive Full Outfit -> calendar, attach-or-log
  const save = html.slice(html.indexOf('async function saveWoreToday()'), html.indexOf('function suggestedOutfitPieces'));
  assert.match(save, /analyzePhoto\(_woreTodayPhoto,false\)/);
  assert.match(save, /insertWithPhoto\('outfits',\{[^}]*photo_type:'Full Outfit',description:analysed\}/);
  assert.match(save, /attachMirrorToSuggestedEntry\(date,thumb,summary\)/);
  assert.match(save, /logWornToCalendar\(date,occasion,summary,thumb\)/);
  assert.match(save, /archive stays pictures/);
});

test('suggested look Wear this today: Style Me, Travel, Plan log to calendar', () => {
  assert.match(html, /id="wore-this-btn"[^>]*>[^<]*Wear this today/);
  assert.match(html, /id="wear-look-date"/);
  const mark = html.slice(html.indexOf('function markLookWorn()'), html.indexOf('function getWornTopsContext'));
  assert.match(mark, /logSuggestedLookToCalendar\(wearDate/);
  assert.match(mark, /suggestedOutfitPieces\(opt\)/);
  assert.match(mark, /opt\.why/);
  assert.match(html, /onclick="markTravelDayWorn\(/);
  assert.match(html, /logSuggestedLookToCalendar\(wearDate,travelDay\.occasion/);
  assert.match(html, /onclick="markPlanEventWorn\('\+evIdx\+'\)"/);
  assert.match(html, /function markPlanEventWorn\(evIdx\)/);
  assert.match(html, /promptWearDate\(\)/);
  // calendar storage reused, pieces+why recorded, mirror attach supported
  assert.match(html, /function logSuggestedLookToCalendar/);
  assert.match(html, /source:source\|\|'suggested-look'/);
  assert.match(html, /function attachMirrorToSuggestedEntry/);
  assert.match(html, /suggested-look\+mirror/);
});

test('competitor-inspired: Today strip, repeat-awareness, reason chips', () => {
  assert.match(html, /id="today-strip"/);
  assert.match(html, /function renderTodayStrip\(\)/);
  assert.match(html, /wb_todayWeather/);
  assert.match(html, /logged this week/);
  assert.doesNotMatch(html, /streak/i);
  assert.match(html, /function getRecentWornCalendarContext\(\)/);
  assert.match(html, /REPEAT AWARENESS: do not repeat these outfits or their tops\/dresses/);
  assert.ok((html.match(/getWornTopsContext\(\)\+getRecentWornCalendarContext\(\)/g) || []).length >= 2,
    'Style Me + Plan prompts carry repeat-awareness');
  for (const r of ['Too formal', 'Too casual', 'Colour', 'Shape / silhouette', 'Material / fabric', 'Weather', 'Repeat']) {
    assert.match(html, new RegExp("saveThumbsDownReason\\('" + r + "'"));
  }
  assert.match(html, /feedback:'dislike',\s*\n?\s*reason:'Thumbs down: '\+reason/);
});
