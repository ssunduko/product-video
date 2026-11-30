// The run journal (runlog.mjs): file signatures, what a step wrote, the lock
// (a live holder refuses, a stale one marks the cut-off run interrupted), the
// input chain, when a step may be skipped on resume, and the records mirrored
// to the shared memory store. No ffmpeg, no network.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { signature, changedSince, alive, openJournal, runRecords } from '../../runlog.mjs';
import { normalise } from '../../store.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `pv-${p}-`));
// a pid that is certainly not running: a finished child's
const deadPid = () => spawnSync(process.execPath, ['-e', '0']).pid;

describe('runlog', () => {
  test('signature: content hash, null when missing, stable', () => {
    const d = tmp('sig');
    const f = path.join(d, 'a.txt');
    assert.equal(signature(f), null);
    fs.writeFileSync(f, 'one');
    const s = signature(f);
    assert.match(s, /^[0-9a-f]{64}$/);
    assert.equal(signature(f), s);
    fs.writeFileSync(f, 'two');
    assert.notEqual(signature(f), s);
    assert.equal(signature(d), null, 'a folder has none');
  });

  test('changedSince: folders recursively, listed files, prefixed files; never the journal', () => {
    const d = tmp('changed');
    fs.mkdirSync(path.join(d, 'sub'));
    for (const f of ['a.mp4', 'b.log', 'sub/c.json', 'run.json', 'run.lock']) fs.writeFileSync(path.join(d, f), 'x');
    const old = Date.now() / 1000 - 3600;
    fs.utimesSync(path.join(d, 'b.log'), old, old);
    const since = Date.now() - 60000;
    const rel = (list) => list.map((p) => path.relative(d, p).split(path.sep).join('/'));
    assert.deepEqual(rel(changedSince([d], since)), ['a.mp4', 'sub/c.json']);
    assert.deepEqual(rel(changedSince([{ files: [path.join(d, 'a.mp4'), path.join(d, 'gone.mp4')] }], since)), ['a.mp4']);
    assert.deepEqual(rel(changedSince([{ dir: d, prefix: 'a' }], since)), ['a.mp4']);
  });

  test('alive: this process is, a finished one is not', () => {
    assert.equal(alive(process.pid), true);
    assert.equal(alive(deadPid()), false);
    assert.equal(alive(undefined), false);
  });

  test('the lock: a live holder refuses; a stale one marks its run and step interrupted', () => {
    const d = tmp('lock');
    const a = openJournal(d, { video: 'v' });
    a.lock();
    a.start('p/one', { label: 'one', inputsHash: 'h', watch: [] });
    // another live process holds it: refused
    fs.writeFileSync(path.join(d, 'run.lock'), JSON.stringify({ pid: process.ppid || process.pid, startedAt: 'x' }));
    assert.throws(() => openJournal(d, { video: 'v', pid: 999999 }).lock(), /another build of v is running/);
    // its process is gone: stale, and the cut-off run is marked
    fs.writeFileSync(path.join(d, 'run.lock'), JSON.stringify({ pid: deadPid(), startedAt: 'x' }));
    const b = openJournal(d, { video: 'v', pid: process.pid });
    const { interrupted } = b.lock();
    assert.deepEqual(interrupted, ['p/one']);
    assert.equal(b.data.steps['p/one'].status, 'interrupted');
    assert.equal(b.data.runs[0].status, 'interrupted');
    assert.equal(b.data.runs[1].status, 'running');
    b.end('built');
    assert.equal(fs.existsSync(path.join(d, 'run.lock')), false, 'released');
    assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'run.json'), 'utf8')).runs[1].status, 'built');
  });

  test('a finished step is skipped only with the same inputs and its files intact', () => {
    const d = tmp('skip');
    const work = path.join(d, 'part');
    fs.mkdirSync(work);
    const j = openJournal(d, { video: 'v' });
    j.lock();
    const h1 = j.inputsOf({ args: ['one'], env: { A: '1' } });
    assert.equal(j.canSkip('p/one', h1), false, 'never ran');
    j.start('p/one', { label: 'one', inputsHash: h1, watch: [work] });
    fs.writeFileSync(path.join(work, 'one.txt'), 'first');
    j.finish('p/one', { ok: true });
    assert.deepEqual(j.data.steps['p/one'].outputs.map((o) => path.basename(o.path)), ['one.txt']);
    assert.equal(j.canSkip('p/one', h1), true);
    assert.equal(j.canSkip('p/one', j.inputsOf({ args: ['one'], env: { A: '2' } })), false, 'other env');
    // the next step builds on its outputs
    const h2 = j.inputsOf({ args: ['two'], after: 'p/one' });
    j.start('p/two', { label: 'two', inputsHash: h2, watch: [work] });
    fs.writeFileSync(path.join(work, 'two.txt'), 'second');
    j.finish('p/two', { ok: true });
    assert.equal(j.canSkip('p/two', j.inputsOf({ args: ['two'], after: 'p/one' })), true);
    // a file of its own changed by hand: it runs again
    fs.writeFileSync(path.join(work, 'one.txt'), 'edited');
    assert.equal(j.canSkip('p/one', h1), false);
    // a failed step is never skipped
    j.start('p/three', { label: 'three', inputsHash: 'h3', watch: [work] });
    j.finish('p/three', { ok: false, error: 'exit code 1' });
    assert.equal(j.canSkip('p/three', 'h3'), false);
    assert.equal(j.data.steps['p/three'].error, 'exit code 1');
  });

  test('a file a later step rewrote only has to exist for the earlier step', () => {
    const d = tmp('owner');
    const out = path.join(d, 'video.mp4');
    const j = openJournal(d, { video: 'v' });
    j.lock();
    j.start('join', { label: 'join', inputsHash: 'hj', watch: [{ files: [out] }] });
    fs.writeFileSync(out, 'joined');
    j.finish('join', { ok: true });
    j.start('music', { label: 'music', inputsHash: 'hm', watch: [{ files: [out] }] });
    fs.writeFileSync(out, 'joined with music');
    j.finish('music', { ok: true });
    assert.equal(j.canSkip('join', 'hj'), true, 'its file now belongs to music');
    assert.equal(j.canSkip('music', 'hm'), true);
    fs.rmSync(out);
    assert.equal(j.canSkip('join', 'hj'), false, 'but it must exist');
  });

  test('the files given to a step are part of its inputs', () => {
    const d = tmp('given');
    const f = path.join(d, 'script.demo');
    fs.writeFileSync(f, 'v1');
    const j = openJournal(d, { video: 'v' });
    const a = j.inputsOf({ args: ['x'], files: [f] });
    fs.writeFileSync(f, 'v2');
    assert.notEqual(j.inputsOf({ args: ['x'], files: [f] }), a);
  });

  test('runRecords: each run and each step as it last ran, valid store records', () => {
    const d = tmp('records');
    const j = openJournal(d, { video: 'v', now: () => '2026-11-29T10:00:00.000Z' });
    j.lock();
    j.start('p/one', { label: 'one', inputsHash: 'h', watch: [d] });
    fs.writeFileSync(path.join(d, 'one.txt'), 'x');
    j.finish('p/one', { ok: true });
    j.end('built');
    const recs = runRecords(j.data, { app: 'demo', isPrivate: true, root: d });
    assert.deepEqual(recs.map((r) => `${r.type}:${r.key}:${r.status}`), [
      `run:v@2026-11-29T10-00-00-000Z-${process.pid}:built`,
      `step:v@2026-11-29T10-00-00-000Z-${process.pid}/p/one:done`,
    ]);
    assert.deepEqual(recs[1].data.outputs, ['one.txt']);
    for (const r of recs) normalise(r);
  });
});
