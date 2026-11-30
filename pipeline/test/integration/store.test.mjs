// The shared memory store end to end. memory.mjs index and store status from the
// command line, on this repo, into the file stand-in (WEAVIATE_URL=file:...):
// the committed examples are indexed with their kind, video and lineage, a
// second run writes nothing, a dry run writes nothing at all. Then the same
// store calls against a real Weaviate when WEAVIATE_TEST_URL names one (CI runs
// a Weaviate container; locally, start one with Docker), in a collection of its
// own that is deleted afterwards. No cloud service, no embeddings.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir, runStage } from './helpers.mjs';
import { recordId } from '../../store.mjs';

const read = (file) => Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).records);

describe('memory.mjs index (file stand-in)', () => {
  let dir;
  let file;
  before(() => {
    dir = tempDir('store');
    file = path.join(dir, 'store.json');
  });

  const run = (args) => runStage('memory.mjs', args, { WEAVIATE_URL: `file:${file}` });

  test('a dry run reports what it would write and writes nothing', () => {
    const r = run(['index', '--dry-run']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /files would write [1-9]\d*/);
    assert.deepEqual(read(file), [], 'the store was created empty');
  });

  test('index writes the committed examples with kind, video and lineage, then has nothing left to do', () => {
    const r = run(['index']);
    assert.equal(r.code, 0, r.out);
    const files = Object.fromEntries(read(file).filter((x) => x.type === 'file').map((x) => [x.path, x]));
    assert.equal(files['scenarios/grammar-tour.trace.json'].kind, 'trace');
    assert.equal(files['scripts/grammar-tour-trace.demo'].kind, 'script');
    assert.deepEqual(files['scripts/grammar-tour-trace.demo'].generatedFrom, ['scenarios/grammar-tour.trace.json']);
    assert.equal(files['scripts/grammar-tour-trace.demo'].video, 'grammar-tour', 'named by the manifest that uses it');
    assert.equal(files['videos/grammar-tour.json'].kind, 'manifest');
    assert.equal(files['videos/grammar-tour.json'].private, false);
    assert.deepEqual(files['explainers/example-review/script.md'].generatedFrom, ['explainers/example-review/storyboard.json']);
    assert.deepEqual(files['explainers/example-review/storyboard.json'].generatedFrom, ['input/example-review.flow']);
    assert.equal(files['memory/rules.md'].kind, 'project-memory');
    assert.ok(!Object.keys(files).some((p) => p.startsWith('out/tts/') || p.startsWith('pipeline/')), 'caches and code are not indexed');
    const again = run(['index']);
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /files wrote 0, unchanged \d+, removed 0; video records wrote 0/);
  });

  test('recall finds the rule about the words asked, narrowed by type and app', () => {
    const r = run(['recall', 'do red frames cross the text box', '--json', '--limit', '3']);
    assert.equal(r.code, 0, r.out);
    const hits = JSON.parse(r.out);
    assert.equal(hits[0].path, 'memory/rules.md');
    assert.match(hits[0].title, /Red frames surround the text/);
    assert.ok(hits.every((h) => h.type === 'chunk'));
    const text = run(['recall', 'red frames']);
    assert.match(text.out, /^1\. \[chunk\] .*Red frames/m);
    assert.deepEqual(JSON.parse(run(['recall', 'red frames', '--app', 'no-such-app', '--json']).out), []);
    const bad = run(['recall', 'x', '--type', 'file']);
    assert.notEqual(bad.code, 0);
    assert.match(bad.out, /searchable types are/);
  });

  test('store status counts the records by type', () => {
    const r = run(['store', 'status', '--json']);
    assert.equal(r.code, 0, r.out);
    const { counts } = JSON.parse(r.out);
    assert.equal(counts.file, read(file).filter((x) => x.type === 'file').length);
    assert.equal(counts.fact, 0);
  });

  test('without WEAVIATE_URL the commands say what to set', () => {
    const r = runStage('memory.mjs', ['index'], { WEAVIATE_URL: '' });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /WEAVIATE_URL is not set/);
  });
});

const URL_ = process.env.WEAVIATE_TEST_URL;

describe('the store on a real Weaviate', { skip: !URL_ && 'WEAVIATE_TEST_URL not set (CI runs a Weaviate container)' }, () => {
  let store;
  const env = { WEAVIATE_COLLECTION: `PipelineTest${Date.now()}`, WEAVIATE_VECTORIZER: 'none' };

  before(async () => {
    // a container can take a few seconds to be ready
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`${URL_}/v1/.well-known/ready`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 1000));
    }
    const { weaviateStore } = await import('../../store.mjs');
    store = await weaviateStore(URL_, env);
    await store.ensure();
    await store.ensure(); // a second time is a no-op
  });
  after(async () => {
    if (store) {
      await store.drop();
      await store.close();
    }
  });

  test('records are written, read, filtered, counted, replaced and removed', async () => {
    await store.put([
      { type: 'file', key: 'scripts/a.demo', path: 'scripts/a.demo', kind: 'script', video: 'v1', private: false, size: 10, generatedFrom: ['scenarios/a.trace.json'] },
      { type: 'file', key: 'scripts/b.demo', path: 'scripts/b.demo', kind: 'script', video: 'v2', private: true, size: 20 },
      { type: 'video', key: 'v1', video: 'v1', status: 'done', data: { history: [] } },
    ]);
    const a = await store.get('file', 'scripts/a.demo');
    assert.equal(a.kind, 'script');
    assert.deepEqual(a.generatedFrom, ['scenarios/a.trace.json']);
    assert.equal(a.size, 10);
    assert.deepEqual((await store.list({ type: 'file', video: 'v2' })).map((r) => r.key), ['scripts/b.demo']);
    assert.equal(await store.count({ type: 'file' }), 2);
    await store.put([{ type: 'video', key: 'v1', video: 'v1', status: 'published' }]);
    assert.equal((await store.get('video', 'v1')).status, 'published', 'the same (type, key) is replaced');
    assert.equal(await store.count(), 3);
    assert.equal(await store.remove([recordId('file', 'scripts/b.demo')]), 1);
    assert.equal(await store.get('file', 'scripts/b.demo'), null);
  });

  test('search ranks the searchable records by their words, within the filters', async () => {
    await store.put([
      { type: 'chunk', key: 'rules#0', app: 'a1', title: 'Red frames', text: 'Red frames surround the text and its box, never crossing it.' },
      { type: 'chunk', key: 'rules#1', app: 'a1', title: 'Zoom', text: 'The zoom centres on what the cursor hovers.' },
      { type: 'lesson', key: 'l1', app: 'a2', text: 'Red frames drawn too tight cut the words.' },
      { type: 'file', key: 'red.md', app: 'a1', path: 'red frames' },
    ]);
    const hits = await store.search('red frames box');
    assert.equal(hits[0].key, 'rules#0');
    assert.ok(hits.every((h) => h.type !== 'file'), 'files are not searched');
    assert.ok(hits[0].score > 0);
    assert.deepEqual((await store.search('red frames', { where: { app: 'a2' } })).map((h) => h.key), ['l1']);
    assert.deepEqual((await store.search('red frames', { types: ['chunk'] })).map((h) => h.key), ['rules#0']);
  });
});
