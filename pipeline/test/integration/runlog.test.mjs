// Resumable runs with real processes: a build of three steps, each writing a
// file through the run journal (runlog.mjs, as build.mjs uses it), is killed
// while its second step runs. A second build is refused while the first still
// holds the lock; once it is gone the cut-off step is reported, --resume skips
// the finished step and runs the rest, and a second resume runs nothing. A file
// edited by hand makes its step and every later one run again. Finally the
// journal goes to the shared memory store (memory.mjs run sync, file stand-in).
// No ffmpeg, no network.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { tempDir, PIPELINE, runStage } from './helpers.mjs';

// a stand-in for build.mjs: the same journal calls around three steps
const HARNESS = `
import fs from 'node:fs';
import path from 'node:path';
import { openJournal } from ${JSON.stringify(pathToFileURL(path.join(PIPELINE, 'runlog.mjs')).href)};
const [dir, mode] = process.argv.slice(2);
const work = path.join(dir, 'part');
fs.mkdirSync(work, { recursive: true });
const j = openJournal(dir, { video: 'demo', options: { mode } });
let lock;
try { lock = j.lock(); } catch (e) { console.log('refused: ' + e.message); process.exit(2); }
if (lock.interrupted.length) console.log('interrupted: ' + lock.interrupted.join(','));
let after = null;
for (const s of ['one', 'two', 'three']) {
  const key = 'part/' + s;
  const h = j.inputsOf({ args: [s], after, files: s === 'one' && process.env.INPUT_FILE ? [process.env.INPUT_FILE] : [] });
  if (mode === 'resume' && j.canSkip(key, h)) { console.log('skip ' + s); j.skip(key); after = key; continue; }
  j.start(key, { label: s, inputsHash: h, watch: [work] });
  console.log('run ' + s);
  fs.writeFileSync(path.join(work, s + '.txt'), process.env.SAME_OUT ? s : s + ' at ' + Date.now());
  if (s === process.env.HANG_AT) { console.log('hanging'); setInterval(() => {}, 1000); await new Promise(() => {}); }
  j.finish(key, { ok: true });
  after = key;
}
j.end('built');
console.log('built');
`;

describe('resumable runs', () => {
  let dir;
  let harness;
  before(() => {
    dir = tempDir('runlog');
    harness = path.join(dir, 'harness.mjs');
    fs.writeFileSync(harness, HARNESS);
  });

  const build = (mode = 'fresh', env = {}) => {
    const r = spawnSync(process.execPath, [harness, path.join(dir, 'build'), mode], { encoding: 'utf8', env: { ...process.env, HANG_AT: '', ...env } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  test('a build killed mid-step, a second one refused meanwhile, then resumed', async () => {
    const child = spawn(process.execPath, [harness, path.join(dir, 'build'), 'fresh'], { env: { ...process.env, HANG_AT: 'two' } });
    let out = '';
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no hang: ${out}`)), 30000);
      child.stdout.on('data', (d) => {
        out += d;
        if (out.includes('hanging')) {
          clearTimeout(t);
          resolve();
        }
      });
    });
    // while it holds the lock, another build of the same video is refused
    const second = build('resume');
    assert.equal(second.code, 2, second.out);
    assert.match(second.out, /refused: another build of demo is running/);
    child.kill('SIGKILL');
    await new Promise((r) => child.on('exit', r));

    // the lock is stale now: the cut-off step is reported, the finished one skipped
    const resumed = build('resume');
    assert.equal(resumed.code, 0, resumed.out);
    assert.match(resumed.out, /interrupted: part\/two/);
    assert.match(resumed.out, /skip one\nrun two\nrun three\nbuilt/);
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'build', 'run.json'), 'utf8'));
    assert.deepEqual(j.runs.map((r) => r.status), ['interrupted', 'built']);
    assert.equal(j.steps['part/two'].attempt, 2);
    assert.equal(fs.existsSync(path.join(dir, 'build', 'run.lock')), false);

    // nothing left to do
    assert.match(build('resume').out, /skip one\nskip two\nskip three\nbuilt/);
  });

  test('a file edited by hand runs its step again, and every step after it', () => {
    fs.writeFileSync(path.join(dir, 'build', 'part', 'two.txt'), 'edited by hand');
    const r = build('resume');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /skip one\nrun two\nrun three\nbuilt/);
    // without --resume every step runs
    assert.match(build('fresh').out, /run one\nrun two\nrun three\nbuilt/);
  });

  test('memory.mjs run sync mirrors the journal: every run and its steps', () => {
    const store = path.join(dir, 'store.json');
    const r = runStage('memory.mjs', ['run', 'sync', 'demo', '--journal', path.join(dir, 'build', 'run.json')], { WEAVIATE_URL: `file:${store}` });
    assert.equal(r.code, 0, r.out);
    const recs = Object.values(JSON.parse(fs.readFileSync(store, 'utf8')).records);
    const runs = recs.filter((x) => x.type === 'run').map((x) => x.status).sort();
    assert.deepEqual(runs, ['built', 'built', 'built', 'built', 'interrupted']);
    const steps = recs.filter((x) => x.type === 'step');
    assert.equal(steps.length, 3, 'each step as it last ran');
    assert.ok(steps.every((s) => s.video === 'demo' && s.status === 'done'));
    // without a store configured it stays quiet
    const quiet = runStage('memory.mjs', ['run', 'sync', 'demo', '--journal', path.join(dir, 'build', 'run.json')], { WEAVIATE_URL: '' });
    assert.equal(quiet.code, 0, quiet.out);
  });

  test('a changed input file (a frame patch spec) runs its step again on --resume', () => {
    const spec = path.join(dir, 'patches.json');
    fs.writeFileSync(spec, '{"patches":[1]}');
    build('fresh', { INPUT_FILE: spec });
    assert.match(build('resume', { INPUT_FILE: spec }).out, /skip one\nskip two\nskip three\nbuilt/);
    fs.writeFileSync(spec, '{"patches":[1,2]}');
    assert.match(build('resume', { INPUT_FILE: spec }).out, /run one\nrun two\nrun three\nbuilt/);
  });
  test('a change upstream reaches every later step, even past a step that wrote the same files', () => {
    // compose reads assemble's output, not only project's: a new patch spec
    // changes assemble's frames while project writes the same zoom regions
    const spec = path.join(dir, 'patches2.json');
    fs.writeFileSync(spec, '{"patches":[1]}');
    const env = { INPUT_FILE: spec, SAME_OUT: '1' };
    build('fresh', env);
    assert.match(build('resume', env).out, /skip one\nskip two\nskip three\nbuilt/);
    fs.writeFileSync(spec, '{"patches":[1,2]}');
    assert.match(build('resume', env).out, /run one\nrun two\nrun three\nbuilt/);
  });
});
