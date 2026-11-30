// The self-learning loop from the command line, into the file stand-in for the
// store and a copy of the lessons file:
// - publish imports the hand-written bullets;
// - a session (a stand-in claude) proposes a lesson and an improvement;
// - a person approves the lesson as public and it lands in its section;
// - later sessions report it held or broke, and the brief and the list say so;
// - revising, promoting and retiring change what the file holds;
// - an improvement goes from approved to done with its PR.
// No network, nothing billed.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir, runStage, ROOT } from './helpers.mjs';

// a stand-in claude whose answer comes from a file the test rewrites
const FAKE = `
import fs from 'node:fs';
if (process.argv.includes('--version')) { console.log('stand-in'); process.exit(0); }
fs.readFileSync(0, 'utf8');
console.log(JSON.stringify({ is_error: false, structured_output: JSON.parse(fs.readFileSync(process.env.FAKE_ANSWER, 'utf8')) }));
`;
const EMPTY = { facts: [], handoff: { video: '', doing: '', next: '', open: [] }, lessons: [], improvements: [], outcomes: [] };

describe('lessons and improvements', () => {
  let dir;
  let env;
  let lessonsFile;
  const run = (...args) => runStage('memory.mjs', args, env);
  const answer = (a) => fs.writeFileSync(env.FAKE_ANSWER, JSON.stringify({ ...EMPTY, ...a }));
  const session = (id) => {
    const r = run('extract', '--session', id, '--transcript', path.join(dir, 's.jsonl'));
    assert.equal(r.code, 0, r.out);
    return r.out;
  };
  const readLessons = () => fs.readFileSync(lessonsFile, 'utf8').replace(/\r\n/g, '\n');
  const list = (...a) => JSON.parse(run('lessons', 'list', '--json', ...a).out);

  before(() => {
    dir = tempDir('lessons');
    lessonsFile = path.join(dir, 'pipeline-lessons.md');
    fs.copyFileSync(path.join(ROOT, 'memory', 'pipeline-lessons.md'), lessonsFile);
    fs.writeFileSync(path.join(dir, 'fake-claude.mjs'), FAKE);
    // sessions after the lessons are published; and one from before any of them
    fs.writeFileSync(path.join(dir, 's.jsonl'), JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { content: 'Rebuild it.' }, timestamp: '2099-01-01T00:00:00Z' }));
    fs.writeFileSync(path.join(dir, 'old.jsonl'), JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { content: 'Rebuild it.' }, timestamp: '2000-01-01T00:00:00Z' }));
    env = {
      WEAVIATE_URL: `file:${path.join(dir, 'store.json')}`,
      MEMORY_STORE_STATE: path.join(dir, 'state.json'),
      MEMORY_LESSONS_FILE: lessonsFile,
      MEMORY_EXTRACT_VIA: 'claude-code',
      MEMORY_CLAUDE_BIN: path.join(dir, 'fake-claude.mjs'),
      FAKE_ANSWER: path.join(dir, 'answer.json'),
    };
  });

  test('publish imports the hand-written lessons and leaves their text as it was', () => {
    const before = readLessons();
    const r = run('lessons', 'publish');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /did import (\d+) bullet\(s\)/);
    const n = Number(/did import (\d+)/.exec(r.out)[1]);
    assert.ok(n > 50);
    assert.equal(list('--status', 'published').length, n);
    const norm = (s) => s.replace(/\r\n/g, '\n').replace(/\n\n(?=- )/g, '\n');
    assert.equal(norm(readLessons()), norm(before), 'only stray blank lines between bullets go');
    assert.match(run('lessons', 'publish').out, /import 0 bullet\(s\) and 0 hand edit\(s\).*0 new and lose 0/);
  });

  let key;
  test('a session proposes; a person approves it as public and it lands in its section', () => {
    answer({
      lessons: [{ text: 'Check every sentence join before a full review.', stage: 'explainers', evidence: 'a review failed on clicks' }],
      improvements: [{ change: 'Trim each clip to its last word.', touches: 'voiceover.mjs', prevents: 'clicks', evidence: '9 of 25 joins' }],
    });
    assert.match(session('s1'), /1 proposed lesson\(s\), 1 proposed improvement\(s\)/);
    const [p] = list();
    assert.equal(p.status, 'proposed');
    assert.equal(p.data.evidence, 'a review failed on clicks');
    key = p.key;
    assert.match(run('lessons', 'list').out, /\[proposed\] explainers: Check every sentence join/);
    assert.match(run('lessons', 'approve', key.slice(0, 8), '--public').out, /published, public/);
    run('lessons', 'publish');
    const md = readLessons();
    const explainers = md.slice(md.indexOf('## Explainers'), md.indexOf('\n## ', md.indexOf('## Explainers') + 5));
    assert.match(explainers, /\n- Check every sentence join before a full review\.\n/);
  });

  test('later sessions say whether it held or broke; the list and the brief follow', () => {
    answer({ outcomes: [{ lesson: key, outcome: 'broken', evidence: 'clicks came back' }] });
    // a session from before the lesson existed cannot test it: its report is ignored
    const before = run('extract', '--session', 'old', '--transcript', path.join(dir, 'old.jsonl'));
    assert.equal(before.code, 0, before.out);
    assert.doesNotMatch(before.out, /lessons held/);
    assert.equal(list('--status', 'published').find((x) => x.key === key).data.broken, 0);
    assert.match(session('s2'), /lessons held 0, broken 1/);
    session('s3');
    const l = list('--status', 'published').find((x) => x.key === key);
    assert.deepEqual([l.data.held, l.data.broken, l.next], [0, 2, 'revise']);
    assert.match(run('brief').out, /Lessons: 1 need revising, 0 ready to become rules/);
    assert.match(run('lessons', 'list').out, /needs revising/);
    const evidence = Object.values(JSON.parse(fs.readFileSync(path.join(dir, 'store.json'), 'utf8')).records).filter((r) => r.kind === 'lesson-broken');
    assert.equal(evidence.length, 2, 'each break is evidence');
  });

  test('revising replaces it in the file; promoting prints the rule; retiring removes it', () => {
    const r = run('lessons', 'revise', key.slice(0, 8), '--text', '**Gate the joins in code.** voiceover.mjs checks every join before a review.');
    assert.match(r.out, /revised as/);
    run('lessons', 'publish');
    let md = readLessons();
    assert.ok(!md.includes('Check every sentence join before a full review.'));
    assert.match(md, /- \*\*Gate the joins in code\.\*\* voiceover\.mjs checks every join/);
    const revised = list('--status', 'published').find((x) => x.text.startsWith('**Gate the joins'));
    assert.deepEqual([revised.data.held, revised.data.broken, revised.data.supersedes], [0, 0, key]);
    const promoted = run('lessons', 'promote', revised.key.slice(0, 8));
    assert.match(promoted.out, /promoted\. Add it to memory\/rules\.md[\s\S]*### Gate the joins in code\.\nvoiceover\.mjs checks every join before a review\.\n\*Why:\* held 0 time\(s\)/);
    assert.match(readLessons(), /Gate the joins in code/, 'a promoted lesson stays in the file');
    run('lessons', 'retire', revised.key.slice(0, 8), '--reason', 'now a rule');
    run('lessons', 'publish');
    md = readLessons();
    assert.ok(!md.includes('Gate the joins in code'));
    assert.notEqual(run('lessons', 'approve', 'ffffffff').code, 0, 'an unknown key is refused');
  });

  test('an improvement goes from proposed to approved to done with its PR', () => {
    const [imp] = JSON.parse(run('improvements', 'list', '--json').out);
    assert.equal(imp.status, 'proposed');
    assert.notEqual(run('improvements', 'done', imp.key.slice(0, 8)).code, 0, 'not before it is approved');
    assert.match(run('improvements', 'approve', imp.key.slice(0, 8)).out, /approved \(make the change on its own branch and PR/);
    run('improvements', 'done', imp.key.slice(0, 8), '--pr', 'https://example.com/pr/1');
    const [done] = JSON.parse(run('improvements', 'list', '--status', 'done', '--json').out);
    assert.equal(done.data.pr, 'https://example.com/pr/1');
  });
});
