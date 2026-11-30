// The checks that refuse a script, a commit or a CI run before they go wrong:
// real values in a script (target.mjs), talking before a page has loaded
// (script.mjs), the private-name scan (docs/private-scan.mjs) and ffmpeg under
// CI (test/integration/ffmpeg-ci.mjs).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { realValuesIn, scriptRealValues, maskValue } from '../../target.mjs';
import { talksBeforeLoad, parseScript, compileScript } from '../../script.mjs';
import { addedLines, scanLines, mask } from '../../../docs/private-scan.mjs';
import { requireFfmpegUnderCi } from '../integration/ffmpeg-ci.mjs';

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
});

describe('ffmpeg under CI', () => {
  test('missing ffmpeg fails under CI, skips locally', () => {
    assert.throws(() => requireFfmpegUnderCi({ CI: 'true' }, false), /on a CI runner/);
    assert.doesNotThrow(() => requireFfmpegUnderCi({}, false));
    assert.doesNotThrow(() => requireFfmpegUnderCi({ CI: 'false' }, false));
    assert.doesNotThrow(() => requireFfmpegUnderCi({ CI: 'true' }, true));
  });
});
