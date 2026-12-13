// Focused simulation tests for the Claude-patched Style Me / microphone code
// in index.html. No real Anthropic, Supabase, or SpeechRecognition calls:
// the mic functions are extracted from index.html and run in a vm with a
// fake DOM, fake SpeechRecognition, and manually-driven timers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function makeEnv() {
  const elements = {};
  const el = (id) => (elements[id] ||= {
    id, value: '', textContent: '',
    classList: { add() {}, remove() {} },
  });
  const instances = [];
  class FakeRec {
    constructor() { this.started = false; instances.push(this); }
    start() { this.started = true; }
    stop() {}
    abort() { this.aborted = true; }
  }
  let timers = [];
  let nextId = 1;
  let now = 0;
  const ctx = {
    console,
    document: { getElementById: el },
    window: { SpeechRecognition: FakeRec },
    setTimeout: (fn, ms) => { const id = nextId++; timers.push({ id, fn, at: now + ms }); return id; },
    clearTimeout: (id) => { timers = timers.filter((t) => t.id !== id); },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  // Extract the mic state + functions (killAllMics through stopMicForFeedback).
  const start = html.indexOf('var voiceRecognition=null');
  const end = html.indexOf('// ── VOICE MODE');
  assert.ok(start > 0 && end > start, 'mic code block found');
  // Globals declared later in index.html (hoisted in the browser).
  const prelude = 'var travelVoiceRec=null;var searchMicRecognition=null;var searchMicActive=false;\n';
  vm.runInContext(prelude + html.slice(start, end), ctx);
  const runTimers = (advanceMs) => {
    // Advance the virtual clock, firing due timers in time order.
    const target = now + advanceMs;
    for (;;) {
      const due = timers.filter((t) => t.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      timers = timers.filter((t) => t.id !== due.id);
      due.fn();
    }
    now = target;
  };
  return { ctx, elements, instances, runTimers, pending: () => timers.length };
}

const interim = (text) => ({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: text } }] });
const final = (text) => ({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] });

test('Tell me more mic: interim words survive a pause/restart, single listener', () => {
  const { ctx, elements, instances, runTimers } = makeEnv();
  ctx.toggleMicForTextarea('ta', 'btn', 'status');
  runTimers(400); // initial start delay
  assert.equal(instances.length, 1);
  const rec1 = instances[0];
  rec1.onstart();
  rec1.onresult(interim('I want a red'));
  assert.equal(elements.ta.value, 'I want a red');
  rec1.onend(); // session ends without a final result (the old bug)
  assert.equal(elements.ta.value, 'I want a red', 'interim committed, not lost');
  runTimers(400); // scheduled restart
  assert.equal(instances.length, 2, 'exactly one new listener');
  const rec2 = instances[1];
  rec2.onstart();
  rec2.onresult(final('dress please'));
  assert.equal(elements.ta.value, 'I want a red dress please');
  // Stale events from the dead session must be ignored.
  rec1.onresult(final('STALE'));
  rec1.onend();
  runTimers(1000);
  assert.equal(elements.ta.value, 'I want a red dress please');
  assert.equal(instances.length, 2, 'stale onend did not spawn another listener');
  ctx.stopMicForTextarea();
  runTimers(5000);
  assert.equal(instances.length, 2, 'no restart after stop');
});

test('feedback mic: watchdog restarts a session that never starts', () => {
  const { ctx, instances, runTimers } = makeEnv();
  ctx.toggleMicForFeedback('fb', 'fbtn', 'fstatus');
  runTimers(400);
  assert.equal(instances.length, 1);
  // Never call onstart/onresult: watchdog (3000ms) + restart delay (300ms).
  runTimers(3000);
  runTimers(300);
  assert.equal(instances.length, 2, 'watchdog restarted the dead session');
  assert.equal(instances[0].aborted, true, 'old listener aborted before restart');
  ctx.stopMicForFeedback();
});

test('Style Me prompt: weather rules, outerwear list, thinking, Why, feedback caps', () => {
  assert.match(html, /WEATHER RULES \(non-negotiable\)/);
  assert.match(html, /EVERY look MUST include an Outerwear piece/);
  assert.match(html, /AVAILABLE OUTERWEAR/);
  assert.match(html, /isColdWx=\/cold\|rain\|winter\/i/);
  assert.match(html, /Include a light layer/); // Mild
  assert.match(html, /"thinking":\{"weather"/);
  assert.match(html, /<strong>Why:<\/strong>/);
  assert.match(html, /STANDING INSTRUCTIONS/);
  assert.match(html, /noted\.slice\(0,30\)/); // 30 feedback notes
  assert.match(html, /\.slice\(0,40\)\.join/); // 40 tips
});

test('outerwear safety-net check detects missing coat', () => {
  const line = html.split('\n').find((l) => l.includes('var lookHasOuterwear=function'));
  assert.ok(line, 'lookHasOuterwear present');
  const lookHasOuterwear = eval('(' + line.trim().replace('var lookHasOuterwear=', '').replace(/;$/, '') + ')');
  assert.equal(lookHasOuterwear({ pieces: [{ category: 'Dress', name: 'red dress' }] }), false);
  assert.equal(lookHasOuterwear({ pieces: [{ category: 'Outerwear', name: 'none' }] }), false);
  assert.equal(lookHasOuterwear({ pieces: [{ category: 'Outerwear', name: 'camel coat' }] }), true);
  assert.match(html, /No outerwear in look\(s\)/); // retry path
});

test('PR1 share import and model preserved', () => {
  assert.match(html, /\/shared-queue/);
  assert.match(html, /consumeSharedAndLoadNext/);
  const models = [...html.matchAll(/claude-sonnet-[0-9-]+/g)].map((x) => x[0]);
  assert.ok(models.length >= 15 && models.every((m) => m === 'claude-sonnet-5-5'));
});
