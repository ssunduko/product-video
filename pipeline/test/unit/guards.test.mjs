// The checks that refuse a script, a commit or a CI run before they go wrong:
// real values in a script and an unready recording profile (target.mjs),
// talking before a page has loaded, popups closed after a part's first line and
// typing speed (script.mjs), pauses that do not fit their line (author.mjs),
// card voice levels (tts.mjs), room to render (runlog.mjs), the private-name
// scan (docs/private-scan.mjs) and ffmpeg under CI (test/integration/ffmpeg-ci.mjs).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { realValuesIn, scriptRealValues, maskValue, preflightProblem, preflightCheckErrors, preflightCheckWarnings } from '../../target.mjs';
import { talksBeforeLoad, guardsAfterFirstLine, silentGuardsInScript, silentGuardsInTake, SILENT_GUARD_MS, parseScript, compileScript } from '../../script.mjs';
import { pauseHazards, LONG_GAP_MS, OVERLAP_TOLERANCE_MS, demoFromTrace } from '../../author.mjs';
import { cardVoiceFilter, CARD_LUFS, SPEECH_NORM } from '../../tts.mjs';
import { waitForMemory } from '../../runlog.mjs';
import { mapTime, unmapTime, parseClock, clock, traceBack, lineOnset } from '../../timemap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addedLines, scanLines, mask } from '../../../docs/private-scan.mjs';
import { requireFfmpegUnderCi, requireChromeUnderCi } from '../integration/ffmpeg-ci.mjs';

const PAIRS = [
  { from: 'Pat Lane', to: 'Maya Brooks' },
  { from: 'PL', to: 'MB', whole: true },
  { pattern: 'meet\\.google\\.com/\\S+', to: 'meet.google.com/abc-defg-hij' },
];

describe('realValuesIn', () => {
  test('finds a from value, a whole value only as a quoted string, and a pattern match', () => {
    assert.deepEqual(realValuesIn('open the chat with Pat Lane', PAIRS).map((h) => h.index), [0]);
    assert.deepEqual(realValuesIn('row = "PL"', PAIRS).map((h) => h.index), [1]);
    assert.deepEqual(realValuesIn('the PLAN page, PL in prose', PAIRS), []);
    const [m] = realValuesIn('join at meet.google.com/xyz-abcd-efg now', PAIRS);
    assert.equal(m.index, 2);
    assert.equal(m.value, 'meet.google.com/xyz-abcd-efg');
  });

  test('the invented values pass', () => {
    assert.deepEqual(realValuesIn('chat with "Maya Brooks" ("MB")', PAIRS), []);
  });

  test('reports what the take shows instead', () => {
    assert.equal(realValuesIn('Pat Lane', PAIRS)[0].to, 'Maya Brooks');
  });
});

describe('scriptRealValues', () => {
  test('skips comment lines and trailing comments, and checks the selectors file', () => {
    const script = '# was Pat Lane\nrow = ask "the Maya Brooks row" # not Pat Lane\nsay "Pat Lane"\n';
    const hits = scriptRealValues(script, '{"the row":"[title=\\"Pat Lane\\"]"}', PAIRS);
    assert.deepEqual(hits.map((h) => h.where), ['line 3', 'selectors file']);
  });

  test('maskValue keeps only the first character and the length', () => {
    assert.equal(maskValue('Pat Lane'), 'P·······');
    assert.equal(mask('Pat Lane'), 'P·······');
  });
});

describe('talksBeforeLoad', () => {
  // a script with one beat whose lines are `body` (each indented under the beat)
  const script = (...body) =>
    ['name: t', 'intro: T | t', '', 'selectors:', '  btn = css #b', '  ready = css #r', '', 'beat One', ...body.map((l) => `  ${l}`), ''].join('\n');
  const steps = (...body) => parseScript(script(...body), { file: 't.demo' }).steps;

  test('a section that opens a page and talks with no wait is flagged with its lines', () => {
    const early = talksBeforeLoad(steps('card "A | b"', 'open /x', 'say "Now."'));
    assert.deepEqual(early, [{ card: 9, nav: 10, say: 11 }]);
  });

  test('a click before the first say is flagged too', () => {
    assert.equal(talksBeforeLoad(steps('card "A | b"', 'click @btn', 'say "Now."')).length, 1);
  });

  test('a wait (or wait ... gone) between makes it fine', () => {
    assert.deepEqual(talksBeforeLoad(steps('card "A | b"', 'open /x', 'wait @ready within 5s', 'say "Now."')), []);
    assert.deepEqual(talksBeforeLoad(steps('card "A | b"', 'click @btn', 'wait @ready gone within 5s', 'say "Now."')), []);
  });

  test("only the section's first say counts, and steps outside a section never do", () => {
    assert.deepEqual(talksBeforeLoad(steps('open /x', 'say "Hi."', 'card "A | b"', 'say "First."', 'click @btn', 'say "Later."')), []);
  });

  test('compileScript refuses such a script before a take starts', () => {
    assert.throws(
      () => compileScript(script('card "A | b"', 'open /x', 'say "Now."'), { file: 't.demo', resolved: {} }),
      /start talking before their page has loaded/,
    );
  });
});

describe('private scan', () => {
  // built from pieces, so this file itself passes the scan it tests
  const EMAIL = ['ops', 'corp.io'].join('@');
  const PHONE = ['(415)', '555-2671'].join(' ');
  const diff = [
    'diff --git a/README.md b/README.md',
    '+++ b/README.md',
    '@@ -10,0 +11,3 @@',
    '+the Acme Corp account',
    `+mail ${EMAIL} or help@example.com`,
    `+call ${PHONE}, not (805) 555-0147`,
  ].join('\n');

  test('addedLines numbers the added lines of a staged diff', () => {
    assert.deepEqual(addedLines(diff).map((l) => [l.file, l.line]), [['README.md', 11], ['README.md', 12], ['README.md', 13]]);
  });

  test('flags private terms (any case), outside emails and real-looking numbers', () => {
    const hits = scanLines(addedLines(diff), [{ kind: 'private app', value: 'acme corp' }]);
    assert.deepEqual(hits.map((h) => [h.line, h.kind]), [[11, 'private app'], [12, 'email'], [13, 'phone number']]);
    assert.equal(hits[1].value, EMAIL);
  });

  test('example emails and 555-01xx numbers pass', () => {
    assert.deepEqual(scanLines([{ file: 'a', line: 1, text: 'help@example.com (805) 555-0147' }], []), []);
  });

  test('a number is a phone only when written as one; ten bare digits are not', () => {
    const dashed = ['415', '555', '2671'].join('-');
    assert.deepEqual(scanLines([{ file: 'a', line: 1, text: `call ${dashed}` }], []).map((h) => h.kind), ['phone number']);
    assert.deepEqual(scanLines([{ file: 'a', line: 1, text: 'z-index:2147483647; id 4155552671' }], []), []);
  });
});

describe('ffmpeg under CI', () => {
  test('missing ffmpeg fails under CI, skips locally', () => {
    assert.throws(() => requireFfmpegUnderCi({ CI: 'true' }, false), /on a CI runner/);
    assert.doesNotThrow(() => requireFfmpegUnderCi({}, false));
    assert.doesNotThrow(() => requireFfmpegUnderCi({ CI: 'false' }, false));
    assert.doesNotThrow(() => requireFfmpegUnderCi({ CI: 'true' }, true));
  });

  test('missing Chrome fails under CI, skips locally', () => {
    assert.throws(() => requireChromeUnderCi({ CI: 'true' }, false), /Chrome not found on a CI runner/);
    assert.doesNotThrow(() => requireChromeUnderCi({}, false));
    assert.doesNotThrow(() => requireChromeUnderCi({ CI: 'true' }, true));
  });
});

describe('preflightProblem', () => {
  const start = 'https://app.example.com/inbox';

  test('ready: signed in, or at a sign-in screen the target can handle', () => {
    assert.equal(preflightProblem({ startUrl: start, landedUrl: start, sawApp: true, readySpec: '#ready' }), null);
    assert.equal(preflightProblem({ startUrl: start, landedUrl: start, canSignIn: true, sawLogin: true }), null);
    assert.equal(preflightProblem({ startUrl: start, landedUrl: start }), null, 'nothing to check against');
  });

  test('a start page that does not open is a sign-on bounce', () => {
    assert.match(preflightProblem({ gotoError: 'net::ERR_ABORTED at https://app.example.com', startUrl: start, landedUrl: 'about:blank' }), /did not open \(net::ERR_ABORTED.*single sign-on/);
  });

  test('landing on another site is signed out; a regional host of the same domain is not', () => {
    assert.match(preflightProblem({ startUrl: start, landedUrl: 'https://login.other-idp.test/authorize', sawApp: true }), /another site \(login\.other-idp\.test\).*signed out/);
    assert.equal(preflightProblem({ startUrl: start, landedUrl: 'https://app-eu.example.com/inbox', sawApp: true, readySpec: '#ready' }), null);
  });

  test('the first screen never appearing is signed out', () => {
    assert.match(preflightProblem({ startUrl: start, landedUrl: start, readySpec: '#ready' }), /\(#ready\) never appeared/);
    assert.match(preflightProblem({ startUrl: start, landedUrl: start, canSignIn: true }), /neither the sign-in screen nor the signed-in app/);
  });
});

// a script with one beat whose lines are `body` (one step per line)
const oneBeat = (...body) =>
  ['name: t', 'intro: T | t', '', 'selectors:', '  btn = css #b', '  field = css #f', '  pop = css #p', '', 'beat One', ...body.map((l) => `  ${l}`), ''].join('\n');
const stepsOf = (...body) => parseScript(oneBeat(...body), { file: 't.demo' }).steps;

describe('pauseHazards', () => {
  const len = (ms) => () => ms;

  test('a hold shorter than the measured line is an overlap; within the tolerance it is not', () => {
    const steps = stepsOf('say "One."', 'hold 2s', 'say "Two."');
    assert.deepEqual(pauseHazards(steps, len(2500)), [{ line: 10, next: 12, gapMs: -500, kind: 'overlap' }]);
    assert.deepEqual(pauseHazards(steps, len(2000 + OVERLAP_TOLERANCE_MS)), []);
  });

  test('quick steps count toward the pause; a long silence is a gap', () => {
    assert.deepEqual(pauseHazards(stepsOf('say "One."', 'hold 1s', 'click @btn', 'say "Two."'), len(1700)), []);
    const [gap] = pauseHazards(stepsOf('say "One."', 'hold 6s', 'say "Two."'), len(1000));
    assert.equal(gap.kind, 'gap');
    assert.equal(gap.gapMs, 5000);
    assert.ok(gap.gapMs > LONG_GAP_MS);
  });

  test('a wait, page load or guard between makes the pause unknowable, and an unmeasured line is skipped', () => {
    assert.deepEqual(pauseHazards(stepsOf('say "One."', 'wait @btn within 5s', 'say "Two."'), len(9000)), []);
    assert.deepEqual(pauseHazards(stepsOf('say "One."', 'open /x', 'say "Two."'), len(9000)), []);
    assert.deepEqual(pauseHazards(stepsOf('say "One."', 'hold 1s', 'say "Two."'), () => null), []);
  });
});

describe('guardsAfterFirstLine', () => {
  const guard = ['if @pop appears within 2s', '  click @pop', 'end'];

  test('a popup closed after the first line has started is flagged', () => {
    assert.deepEqual(guardsAfterFirstLine(stepsOf('wait @btn within 5s', 'say "Hi."', ...guard, 'click @btn')), [{ say: 11, guard: 12 }]);
  });

  test('a guard before the first line, or later in the flow, is fine', () => {
    assert.deepEqual(guardsAfterFirstLine(stepsOf(...guard, 'say "Hi."', 'click @btn')), []);
    assert.deepEqual(guardsAfterFirstLine(stepsOf('say "Hi."', 'click @btn', ...guard)), []);
  });

  test('a guard that only waits (no click) is not a popup close', () => {
    assert.deepEqual(guardsAfterFirstLine(stepsOf('say "Hi."', 'if @pop appears within 2s', '  hold 1s', 'end')), []);
  });
});

describe('typing speed', () => {
  test('`at <n> chars/s` on either type form sets the pace, and compiles into the call', () => {
    const steps = stepsOf('type "hello there" into @field at 25 chars/s', 'type secret pass into @field at 40 chars/s', 'type "slow" into @field');
    const types = steps.filter((s) => s.op === 'type');
    assert.deepEqual(types.map((s) => s.cps ?? null), [25, 40, null]);
    const { source } = compileScript(oneBeat('type "hello there" into @field at 25 chars/s'), { file: 't.demo', resolved: {} });
    assert.ok(source.includes("await d.type(SEL.field, 'hello there', { cps: 25 });"), source);
  });

  test('a pace outside 1-100 chars/s is refused', () => {
    assert.throws(() => stepsOf('type "x" into @field at 500 chars/s'), /at <1-100> chars\/s/);
  });

  test('a trace step\'s cps reaches the script', () => {
    const trace = { name: 'cps', intro: 'A | b', selectors: { field: { intent: 'the field', spec: 'css #f' } },
      beats: [{ title: 'One', steps: [{ op: 'type', name: 'field', text: 'a long request', cps: 30 }] }] };
    assert.match(demoFromTrace(trace).demo, /type "a long request" into @field at 30 chars\/s/);
  });
});

describe('typing at the caret', () => {
  // A new line inside a long editor: `type ... into` would click the field's
  // middle and select all of it first, replacing every other line.
  test('`type "text"` with no field types where the caret is, and compiles to typeHere', () => {
    const [step] = stepsOf('type "a new line" at 20 chars/s').filter((s) => s.op === 'type');
    assert.deepEqual({ text: step.text, sel: step.sel, cps: step.cps }, { text: 'a new line', sel: null, cps: 20 });
    const { source } = compileScript(oneBeat('type "a new line"'), { file: 't.demo', resolved: {} });
    assert.ok(source.includes("await d.typeHere('a new line');"), source);
    assert.ok(!source.includes('d.type('), 'never the click-and-clear type');
  });

  test('a trace step with atCaret emits it after the click that places the caret', () => {
    const steps = (s) => ({ name: 'caret', intro: 'A | b', selectors: { line: { intent: 'a line', spec: 'css #l' } }, beats: [{ title: 'One', steps: s }] });
    const demo = demoFromTrace(steps([{ op: 'click', name: 'line' }, { op: 'type', atCaret: true, text: 'next rule', cps: 18 }])).demo;
    assert.match(demo, /click @line\n {2}type "next rule" at 18 chars\/s/);
  });
});

describe('cardVoiceFilter', () => {
  test('a measured clip gets a static gain to CARD_LUFS behind a limiter, capped', () => {
    const [filter, gain] = cardVoiceFilter(-20, '');
    assert.equal(gain, CARD_LUFS + 20);
    assert.ok(filter.startsWith(`${SPEECH_NORM},volume=4.00dB,alimiter=`), filter);
    assert.equal(cardVoiceFilter(-60, '')[1], 12, 'never more than 12 dB');
  });

  test('an unmeasurable clip falls back to loudnorm; NARRATION_FILTER wins', () => {
    assert.deepEqual(cardVoiceFilter(null, ''), [`${SPEECH_NORM},loudnorm=I=${CARD_LUFS}:TP=-1.5:LRA=11`, null]);
    assert.deepEqual(cardVoiceFilter(-20, 'anull'), ['anull', null]);
  });
});

describe('waitForMemory', () => {
  const quiet = { sleep: () => {}, log: () => {} };

  test('enough free memory goes straight on', () => {
    assert.deepEqual(waitForMemory({ ...quiet, freeMb: () => 8000 }), { ok: true, freeMb: 8000, waitedS: 0 });
  });

  test('short memory waits until it frees up', () => {
    const seq = [1000, 1500, 4000];
    assert.deepEqual(waitForMemory({ ...quiet, freeMb: () => seq.shift(), everyS: 5 }), { ok: true, freeMb: 4000, waitedS: 10 });
  });

  test('memory that never frees up warns and goes on', () => {
    const logs = [];
    const r = waitForMemory({ sleep: () => {}, log: (m) => logs.push(m), freeMb: () => 1600, waitS: 15, everyS: 5 });
    assert.deepEqual(r, { ok: false, freeMb: 1600, waitedS: 15 });
    assert.match(logs.at(-1), /still only 1600 MB free after 15s; going on.*--resume/);
  });
});

describe('silent popup checks', () => {
  const guard = (secs) => [`if @pop appears within ${secs}s`, '  click @pop', 'end'];

  test('a long check with no line over it is flagged; one under a long enough line is not', () => {
    const [g] = silentGuardsInScript(stepsOf('wait @btn within 5s', ...guard(10)), () => 3000);
    assert.deepEqual(g, { guard: 11, timeoutMs: 10000, silentMs: 10000 });
    assert.deepEqual(silentGuardsInScript(stepsOf('say "A long line."', ...guard(10)), () => 9000), []);
  });

  test('the line covers only what is left of it when the check starts', () => {
    const [g] = silentGuardsInScript(stepsOf('say "Line."', 'hold 2s', ...guard(6)), () => 3000);
    assert.equal(g.silentMs, 5000); // 1s of the line left over a 6s wait
  });

  test('a short check is below the threshold', () => {
    assert.deepEqual(silentGuardsInScript(stepsOf(...guard(2)), () => null), []);
    assert.ok(SILENT_GUARD_MS > 2000);
  });

  test('in a take: a check that waited its whole timeout, unnarrated, is flagged; a fired or narrated one is not', () => {
    const g = { atMs: 1000, endMs: 6000, waitedMs: 5000, timeoutMs: 5000, fired: false, spec: '#pop' };
    assert.deepEqual(silentGuardsInTake([g], []).map((x) => x.silentMs), [5000]);
    assert.deepEqual(silentGuardsInTake([{ ...g, fired: true }], []), []);
    assert.deepEqual(silentGuardsInTake([{ ...g, waitedMs: 1200 }], []), [], 'the popup showed early');
    assert.deepEqual(silentGuardsInTake([g], [{ atMs: 500, durS: 5 }]), [], 'a line plays over it');
    assert.deepEqual(silentGuardsInTake([{ ...g, endMs: 2500 }], []), [], 'sped up to under the threshold');
  });
});

describe('preflight account checks', () => {
  const ok = [{ open: '/settings', absent: '#agentOn', warn: 'an AI agent is on' }, { open: '/t', present: '.empty', withinS: 5, warn: 'the thread is not empty' }];

  test('a well-formed list passes; each mistake is named', () => {
    assert.deepEqual(preflightCheckErrors(ok), []);
    assert.deepEqual(preflightCheckErrors(undefined), []);
    assert.match(preflightCheckErrors({}).join(), /must be a list/);
    const errs = preflightCheckErrors([{ absent: '#x', present: '#y', withinS: 99 }]).join('; ');
    assert.match(errs, /needs "open"/);
    assert.match(errs, /one of "absent" or "present"/);
    assert.match(errs, /needs "warn"/);
    assert.match(errs, /"withinS" must be 1-60/);
  });

  test('absent warns when seen, present when not seen', () => {
    assert.deepEqual(preflightCheckWarnings(ok, [false, true]), []);
    assert.deepEqual(preflightCheckWarnings(ok, [true, false]), ['an AI agent is on', 'the thread is not empty']);
  });
});

describe('timemap: back from a finished video', () => {
  const map = { segments: [{ from: 0, to: 10, speed: 1, outStart: 0 }, { from: 10, to: 22, speed: 3, outStart: 10 }, { from: 22, to: 30, speed: 1, outStart: 14 }] };

  test('unmapTime inverts mapTime, through a sped-up stretch', () => {
    for (const t of [0, 5, 13, 21, 25]) assert.ok(Math.abs(unmapTime(map, mapTime(map, t)) - t) < 1e-9, `t=${t}`);
    assert.equal(unmapTime(map, 12), 16); // 2s into the 3x stretch is 6s of source
  });

  test('a time with no source behind it (a card, past the end) is null; no segments is unchanged', () => {
    const carded = { segments: [{ from: 0, to: 20, speed: 1, outStart: 5.25 }] };
    assert.equal(unmapTime(carded, 2), null);
    assert.equal(unmapTime(carded, 40), null);
    assert.equal(unmapTime({ segments: [] }, 7), 7);
  });

  test('parseClock reads seconds and m:ss.s', () => {
    assert.equal(parseClock('65.5'), 65.5);
    assert.equal(parseClock('1:05.5'), 65.5);
    assert.throws(() => parseClock('a minute'), /not a time/);
    assert.equal(clock(65.5), '1:05.50');
  });

  test('traceBack follows the maps from the carded video to the capture clock', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-'));
    const w = (f, o) => fs.writeFileSync(path.join(dir, f), JSON.stringify(o));
    w('final-narrated-tight-carded.mp4.timemap.json', { source: 'final-narrated-tight.mp4', segments: [{ from: 0, to: 30, speed: 1, outStart: 5 }] });
    w('final-narrated-tight.mp4.timemap.json', { source: 'final-narrated.mp4', segments: [{ from: 0, to: 10, speed: 1, outStart: 0 }, { from: 10, to: 40, speed: 2, outStart: 10 }] });
    w('raw.mp4.timemap.json', { source: 'capture', segments: [{ from: 0, to: 60, speed: 1, outStart: 0 }] });
    const r = traceBack(path.join(dir, 'final-narrated-tight-carded-inserted.mp4'), 20);
    // carded 20s -> tightened 15s -> narrated (take) 20s -> capture 20000ms
    assert.deepEqual(r.steps.map((s) => [s.video, s.s]), [
      ['final-narrated-tight-carded-inserted.mp4', 20], ['final-narrated-tight-carded.mp4', 20],
      ['final-narrated-tight.mp4', 15], ['final-narrated.mp4', 20], ['raw.mp4', 20],
    ]);
    assert.equal(r.captureMs, 20000);
    assert.equal(traceBack(path.join(dir, 'final-narrated-tight-carded.mp4'), 2).inside, 'the intro card');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('lineOnset', () => {
  test('a line after a pause starts where the pause ends', () => {
    assert.deepEqual(lineOnset(3, { onsets: [1, 3.02] }), { t: 3.02, how: 'after a pause' });
  });

  test('after a short pause, a short silence counts; with none, the line before\'s end does', () => {
    const prev = { atS: 1, onset: 1, durS: 2 }; // ends at 3.0
    assert.deepEqual(lineOnset(3.1, { onsets: [1], fineOnsets: [3.1], prev }), { t: 3.1, how: 'after a short pause' });
    assert.deepEqual(lineOnset(3, { onsets: [1], fineOnsets: [], prev }), { t: 3, how: 'at the end of the line before' });
  });

  test('a long gap with no pause found is not inferred: the line is missing', () => {
    assert.equal(lineOnset(5, { onsets: [1], fineOnsets: [], prev: { atS: 1, onset: 1, durS: 2 } }), null);
    assert.equal(lineOnset(5, { onsets: [] }), null);
  });
});
