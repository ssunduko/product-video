// The self-learning loop (lessons.mjs): the lessons file round-trips through the
// store (its frame kept, its bullets as lessons), new lessons land in their
// section, evidence comes from video states and run journals, and each lesson's
// record decides whether it becomes a rule or needs revising. No network.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseLessonsFile, renderLessonsFile, lessonsFromFile, bulletLines, fileLessonKey, titleOf,
  evidenceFromState, evidenceFromJournal, applyOutcome, nextFor, dataOf, PROMOTE_AFTER, REVISE_AFTER,
} from '../../lessons.mjs';
import { normalise } from '../../store.mjs';

const MD = `# Pipeline in practice

What the stages do.

## Timeline

- **Where a line lands.** The body starts about 4.3s in,
  after the intro card.
- **Waits are fast.** Silent waits play 10x.

## Explainers

Learned making the first explainer.
- **Show the look first.** The reference videos set the look.

Text after the bullets stays.
`;

const asLessons = (md) => lessonsFromFile(md, { at: '2026-11-29' }).map((l) => ({ ...l, section: l.data.section, order: l.data.order }));

describe('lessons', () => {
  test('the file round-trips: frame kept, every bullet a lesson', () => {
    const frame = parseLessonsFile(MD);
    assert.deepEqual(frame.sections.map((s) => [s.heading, s.bullets.length]), [['Timeline', 2], ['Explainers', 1]]);
    assert.equal(renderLessonsFile(frame, asLessons(MD)), MD);
    const ls = lessonsFromFile(MD, { at: 'x' });
    assert.deepEqual(ls.map((l) => [l.kind, titleOf(l.text), l.status, l.private]), [
      ['Timeline', 'Where a line lands.', 'published', false],
      ['Timeline', 'Waits are fast.', 'published', false],
      ['Explainers', 'Show the look first.', 'published', false],
    ]);
    assert.equal(ls[0].text, '**Where a line lands.** The body starts about 4.3s in,\nafter the intro card.');
    for (const l of ls) normalise(l);
  });

  test('the committed lessons file round-trips but for stray blank lines between bullets', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const md = fs.readFileSync(path.join(here, '../../../memory/pipeline-lessons.md'), 'utf8').replace(/\r\n/g, '\n');
    const out = renderLessonsFile(parseLessonsFile(md), asLessons(md));
    assert.equal(out, md.replace(/\n\n(?=- )/g, (m, i) => (/\n- [^\n]*(\n  [^\n]*)*$/.test(md.slice(0, i)) ? '\n' : m)));
  });

  test('a lesson keeps its key when its text changes but its title does not', () => {
    assert.equal(fileLessonKey('Timeline', '**Waits are fast.** Silent waits play 10x.'), fileLessonKey('Timeline', '**Waits are fast.** Now 12x.'));
    assert.notEqual(fileLessonKey('Timeline', '**Waits are fast.** x'), fileLessonKey('Explainers', '**Waits are fast.** x'));
  });

  test('a new lesson is wrapped into its section, or a new section at the end', () => {
    const frame = parseLessonsFile(MD);
    const out = renderLessonsFile(frame, [
      ...asLessons(MD),
      { section: 'Timeline', text: `Check every sentence join before a full review: ${'a long reason '.repeat(6)}`, at: '2026-11-30' },
      { section: 'Voice', text: 'Keep TTS_CONTEXT off.', at: '2026-11-30' },
    ]);
    assert.match(out, /- \*\*Waits are fast\.\*\* Silent waits play 10x\.\n- Check every sentence join before a full review: a long reason/);
    assert.ok(out.split('\n').every((l) => l.length <= 80));
    assert.match(out, /Text after the bullets stays\.\n\n## Voice\n\n- Keep TTS_CONTEXT off\.\n$/);
    assert.deepEqual(bulletLines('one two three', 8), ['- one', '  two', '  three']);
  });

  test('evidence from a video state: failed build, failed gate, failed review, acceptance', () => {
    const state = {
      name: 'tour', app: 'demoapp',
      build: { at: '2026-11-01T00:00:00Z', outcome: 'qa-fail', message: 'the joined video failed the quality gate' },
      review: { at: '2026-11-02T00:00:00Z', verdict: 'FAIL', findings: ['FAIL [loudness] clicks at 9 joins', 'WARN [frame] edge', 'PASS [line] ok'] },
      accepted: { at: '2026-11-03T00:00:00Z', reason: 'good enough', findings: ['a', 'b'] },
    };
    const ev = evidenceFromState(state);
    assert.deepEqual(ev.map((e) => e.kind), ['qa-fail', 'review-fail', 'accepted']);
    assert.match(ev[1].text, /tour: the visual review failed on 2026-11-02: FAIL \[loudness\] clicks at 9 joins$/);
    assert.match(ev[2].text, /accepted with 2 open finding\(s\) on 2026-11-03: good enough/);
    assert.ok(ev.every((e) => e.private === true && e.status === 'open' && e.app === 'demoapp'));
    assert.deepEqual(evidenceFromState({ name: 'ok', build: { at: 'x', outcome: 'built' }, review: { at: 'y', verdict: 'PASS' } }), []);
    for (const e of ev) normalise(e);
  });

  test('evidence from a run journal: failed and interrupted steps', () => {
    const j = { video: 'tour', steps: {
      'how/voiceover': { label: 'how voiceover', status: 'failed', error: 'exit code 1', runId: 'r1', attempt: 2, startedAt: 'a' },
      'how/explainer': { label: 'how explainer', status: 'interrupted', runId: 'r2', startedAt: 'b' },
      'how/provenance': { status: 'done', runId: 'r1' },
    } };
    const ev = evidenceFromJournal(j, { app: 'demoapp' });
    assert.deepEqual(ev.map((e) => [e.kind, e.key]), [['step-failed', 'tour@r1/how/voiceover'], ['step-interrupted', 'tour@r2/how/explainer']]);
    assert.match(ev[0].text, /the how voiceover step failed \(exit code 1\) \(attempt 2\)/);
  });

  test('a lesson that keeps holding is ready to become a rule; one that keeps breaking needs revising', () => {
    let l = { type: 'lesson', key: 'k', status: 'published', text: 'x', data: '{}' };
    for (let i = 0; i < PROMOTE_AFTER - 1; i++) l = applyOutcome(l, 'held', { session: `s${i}`, at: 't' });
    assert.equal(nextFor(l), null);
    l = applyOutcome(l, 'held', { session: 'last', at: 't' });
    assert.equal(nextFor(l), 'promote');
    assert.deepEqual(dataOf(l).lastOutcome, { outcome: 'held', session: 'last', at: 't' });
    for (let i = 0; i < REVISE_AFTER; i++) l = applyOutcome(l, 'broken', { session: 'b', at: 't' });
    assert.equal(nextFor(l), 'revise', 'breaking outweighs holding');
    assert.equal(nextFor({ ...l, status: 'retired' }), null, 'only published lessons');
    normalise(l);
  });
});

test('render writes a lesson once even when the store holds it under two keys', () => {
  const frame = parseLessonsFile('# Lessons\n\n## Loading\n\n- **Wait on the new state.** Old text.\n');
  const md = renderLessonsFile(frame, [
    { section: 'Loading', order: 0, text: '**Wait on the new state.** Old text.' },
    { section: 'Loading', text: '**Wait on the new state.** Old text.' },
    { section: 'Loading', text: '**Something else.** More.' },
  ]);
  assert.equal(md.match(/Wait on the new state/g).length, 1);
  assert.match(md, /Something else/);
});
