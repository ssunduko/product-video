// The shared memory store (store.mjs) and what is indexed into it
// (memory-index.mjs): stable record ids, the record rules, the file stand-in,
// what each path is, lineage, video state records and syncing only what
// changed. No server, no network.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordId, normalise, fileStore, openStore, TYPES, SEARCHABLE, keywordRank } from '../../store.mjs';
import { kindOf, walkRepo, fileRecords, videoRecords, syncRecords, indexRepo, chunkText, chunksOf } from '../../memory-index.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `pv-${p}-`));
const write = (root, rel, content) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
};

describe('store records', () => {
  test('a record id is a stable version-5 UUID of (type, key)', () => {
    const a = recordId('file', 'scripts/x.demo');
    assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(recordId('file', 'scripts/x.demo'), a);
    assert.notEqual(recordId('video', 'scripts/x.demo'), a);
    assert.notEqual(recordId('file', 'scripts/y.demo'), a);
  });

  test('normalise keeps known fields, stores data as JSON and refuses what does not belong', () => {
    const { id, properties } = normalise({ type: 'video', key: 'v1', status: 'done', data: { a: 1 }, title: undefined });
    assert.equal(id, recordId('video', 'v1'));
    assert.deepEqual(properties, { type: 'video', key: 'v1', status: 'done', data: '{"a":1}' });
    assert.throws(() => normalise({ type: 'nope', key: 'k' }), /unknown record type/);
    assert.throws(() => normalise({ type: 'file' }), /needs a key/);
    assert.throws(() => normalise({ type: 'file', key: 'k', colour: 'red' }), /unknown property "colour"/);
    // only types that are embedded carry text, so nothing else spends embedding requests
    assert.throws(() => normalise({ type: 'file', key: 'k', text: 'x' }), /carry no text/);
    assert.equal(normalise({ type: 'lesson', key: 'k', text: 'Keep it off.' }).properties.text, 'Keep it off.');
    assert.ok(Object.values(TYPES).some((t) => t.embed) && Object.values(TYPES).some((t) => !t.embed));
  });

  test('the file stand-in upserts, lists by filter, counts, removes and keeps it on disk', async () => {
    const file = path.join(tmp('store'), 'store.json');
    const s = fileStore(file);
    await s.ensure();
    await s.put([{ type: 'file', key: 'a', video: 'v1', kind: 'trace' }, { type: 'file', key: 'b', video: 'v2', kind: 'trace' }, { type: 'video', key: 'v1', status: 'done' }]);
    await s.put([{ type: 'file', key: 'a', video: 'v1', kind: 'script' }]); // same (type, key): replaced
    assert.equal(await s.count(), 3);
    assert.equal((await s.get('file', 'a')).kind, 'script');
    assert.deepEqual((await s.list({ type: 'file', video: 'v2' })).map((r) => r.key), ['b']);
    await assert.rejects(s.list({ colour: 'red' }), /cannot filter on "colour"/);
    assert.equal(await fileStore(file).count({ type: 'file' }), 2, 'reopened from disk');
    assert.equal(await s.remove([recordId('file', 'b')]), 1);
    assert.equal(await s.get('file', 'b'), null);
  });

  test('openStore: none without WEAVIATE_URL, the file stand-in for file:, and a bad URL refused', async () => {
    assert.equal(await openStore({}), null);
    assert.match((await openStore({ WEAVIATE_URL: `file:${path.join(tmp('open'), 's.json')}` })).describe, /^file /);
    await assert.rejects(openStore({ WEAVIATE_URL: 'not a host' }), /must be a cluster host/);
  });
});

describe('what is indexed', () => {
  test('kindOf names each kind of file and its video', () => {
    const cases = {
      'input/demo.flow': ['flow', 'demo'],
      'scenarios/demo.trace.json': ['trace', 'demo'],
      'scripts/demo.demo': ['script', 'demo'],
      'scripts/demo.selectors.json': ['selectors', 'demo'],
      'explainers/ex/storyboard.json': ['storyboard', 'ex'],
      'explainers/ex/script.md': ['explainer-script', 'ex'],
      'explainers/ex/explainer.json': ['explainer-spec', 'ex'],
      'explainers/ex/explainer.provenance.json': ['provenance', 'ex'],
      'videos/demo.json': ['manifest', 'demo'],
      'memory/features/app/demo.state.json': ['video-state', 'demo'],
      'memory/features/app/README.md': ['app-rules', null],
      'memory/features/app/data/features.json': ['catalog', null],
      'memory/features/app/page.md': ['feature-page', null],
      'memory/rules.md': ['project-memory', null],
      'out/demo.mp4': ['output', 'demo'],
      'out/demo.srt': ['subtitles', 'demo'],
      'out/demo/part1/raw.mp4.narration.json': ['narration', 'demo'],
      'out/demo/part1/cut.mp4.timemap.json': ['timemap', 'demo'],
      'out/demo/build.json': ['build-record', 'demo'],
      'out/demo/explainer/voice/timing.json': ['timing', 'demo'],
      'out/demo/review2/findings.txt': ['findings', 'demo'],
      'out/demo/other.json': ['sidecar', 'demo'],
    };
    for (const [rel, [kind, video]] of Object.entries(cases)) assert.deepEqual(kindOf(rel), { kind, video }, rel);
    for (const rel of ['input/_template.flow', 'out/tts/abc.mp3', 'out/tts/abc.align.json', 'out/retired/x/a.json', 'out/demo/frame.jpg', 'pipeline/store.mjs', 'README.md']) {
      assert.equal(kindOf(rel), null, rel);
    }
  });

  test('file records carry kind, video, app, privacy, hash and what each was generated from', () => {
    const root = tmp('repo');
    write(root, 'scenarios/tour.trace.json', JSON.stringify({ name: 'tour-trace' }));
    write(root, 'scripts/tour-trace.demo', '# Tour\n#\n# Generated by pipeline/author.mjs from an observed walk of the app.\n');
    write(root, 'scripts/tour-trace.selectors.json', '{}');
    write(root, 'scripts/hand.demo', '# hand-written\n');
    write(root, 'videos/tour.json', JSON.stringify({ name: 'tour', parts: [{ script: 'scripts/tour-trace.demo' }] }));
    write(root, 'input/ex.flow', 'flow');
    write(root, 'explainers/ex/storyboard.json', '{}');
    write(root, 'explainers/ex/script.md', '## a');
    write(root, 'explainers/ex/explainer.provenance.json', JSON.stringify({ flow: { path: 'input/ex.flow' }, storyboard: { path: 'explainers/ex/storyboard.json' }, outputs: { 'script.md': 'x' } }));
    write(root, 'out/tour/build.json', '{}');
    write(root, 'out/tts/cache.mp3', 'x');
    assert.deepEqual(walkRepo(root), ['explainers/ex/explainer.provenance.json', 'explainers/ex/script.md', 'explainers/ex/storyboard.json', 'input/ex.flow', 'out/tour/build.json', 'scenarios/tour.trace.json', 'scripts/hand.demo', 'scripts/tour-trace.demo', 'scripts/tour-trace.selectors.json', 'videos/tour.json']);
    const recs = Object.fromEntries(fileRecords(root, { ignored: new Set(['videos/tour.json']), appOf: (rel, v) => (v === 'tour' ? 'demoapp' : 'project') }).map((r) => [r.path, r]));
    assert.deepEqual(recs['scripts/tour-trace.demo'].generatedFrom, ['scenarios/tour.trace.json']);
    assert.deepEqual(recs['scripts/tour-trace.selectors.json'].generatedFrom, ['scenarios/tour.trace.json']);
    assert.equal(recs['scripts/hand.demo'].generatedFrom, undefined, 'a hand-written script has no source');
    assert.equal(recs['scripts/tour-trace.demo'].video, 'tour', 'the manifest that uses it names its video');
    assert.equal(recs['scenarios/tour.trace.json'].video, 'tour', 'and its trace follows');
    assert.equal(recs['scripts/tour-trace.demo'].app, 'demoapp');
    assert.deepEqual(recs['explainers/ex/script.md'].generatedFrom, ['explainers/ex/storyboard.json']);
    assert.deepEqual(recs['explainers/ex/storyboard.json'].generatedFrom, ['input/ex.flow']);
    assert.deepEqual(recs['explainers/ex/explainer.provenance.json'].generatedFrom, ['input/ex.flow', 'explainers/ex/storyboard.json']);
    assert.deepEqual(recs['out/tour/build.json'].generatedFrom, ['videos/tour.json']);
    assert.equal(recs['videos/tour.json'].private, true);
    assert.equal(recs['input/ex.flow'].private, false);
    assert.match(recs['input/ex.flow'].sha, /^[0-9a-f]{64}$/);
    assert.equal(recs['input/ex.flow'].size, 4);
  });

  test('a video state becomes the video and its last build, review, acceptance and publication', () => {
    const state = {
      name: 'tour', app: 'demoapp', manifest: 'videos/tour.json', status: 'published', updatedAt: '2026-11-03T00:00:00Z',
      build: { at: '2026-11-01T00:00:00Z', outcome: 'built' },
      review: { at: '2026-11-02T00:00:00Z', verdict: 'PASS', findings: [] },
      published: { at: '2026-11-03T00:00:00Z', destination: 'drive', url: 'https://example.com/v' },
      history: [{ at: '2026-11-01T00:00:00Z', event: 'build built' }],
    };
    const recs = videoRecords(state, { title: 'Tour', isPrivate: true });
    assert.deepEqual(recs.map((r) => `${r.type}:${r.key}:${r.status}`), [
      'video:tour:published', 'build:tour@2026-11-01T00:00:00Z:built', 'review:tour@2026-11-02T00:00:00Z:PASS', 'publication:tour@2026-11-03T00:00:00Z:drive',
    ]);
    assert.ok(recs.every((r) => r.private === true && r.app === 'demoapp' && r.video === 'tour'));
    assert.equal(recs[0].title, 'Tour');
    // the video, and only the video, carries one searchable line
    assert.equal(recs[0].text, 'Video "Tour" (tour, app demoapp) is published; last build built on 2026-11-01; visual review PASS on 2026-11-02; published to Google Drive on 2026-11-03.');
    assert.ok(recs.slice(1).every((r) => r.text === undefined));
    assert.ok(SEARCHABLE.includes('video') && TYPES.video.embed);
    for (const r of recs) normalise(r); // every one is a valid record
    // the tickets the link was posted on join the line, each once
    const posted = { ...state, published: { ...state.published, jira: [{ ticket: 'DEMO-1', comment: '1' }, { ticket: 'DEMO-2', comment: '2' }, { ticket: 'DEMO-1', comment: '3' }] } };
    assert.equal(videoRecords(posted, { title: 'Tour' })[0].text, 'Video "Tour" (tour, app demoapp) is published; last build built on 2026-11-01; visual review PASS on 2026-11-02; published to Google Drive on 2026-11-03; link posted on DEMO-1, DEMO-2.');
  });

  test('syncing writes only what changed and removes files that are gone', async () => {
    const s = fileStore(path.join(tmp('sync'), 's.json'));
    const a = { type: 'file', key: 'a', sha: '1' };
    const b = { type: 'file', key: 'b', sha: '1' };
    assert.deepEqual((await syncRecords(s, [a, b], { removeStale: ['file'] })).changed, 2);
    const again = await syncRecords(s, [a, { ...b, sha: '2' }], { removeStale: ['file'] });
    assert.deepEqual([again.changed, again.unchanged, again.removed], [1, 1, 0]);
    const gone = await syncRecords(s, [a], { removeStale: ['file'] });
    assert.deepEqual([gone.changed, gone.removed], [0, 1]);
    assert.equal(await s.count({ type: 'file' }), 1);
    const dry = await syncRecords(s, [{ ...a, sha: '9' }], { dryRun: true });
    assert.equal(dry.changed, 1);
    assert.equal((await s.get('file', 'a')).sha, '1', 'a dry run writes nothing');
  });

  test('indexRepo indexes files and video states, then finds nothing to do', async () => {
    const root = tmp('index');
    write(root, 'videos/tour.json', JSON.stringify({ name: 'tour' }));
    write(root, 'memory/features/demoapp/tour.state.json', JSON.stringify({ name: 'tour', app: 'demoapp', status: 'done', build: { at: '2026-11-01T00:00:00Z', outcome: 'built' } }));
    const s = fileStore(path.join(tmp('index-store'), 's.json'));
    const first = await indexRepo(s, root);
    assert.deepEqual([first.files.changed, first.videos.changed], [2, 2]);
    const second = await indexRepo(s, root);
    assert.deepEqual([second.files.changed, second.videos.changed], [0, 0]);
    assert.equal((await s.get('video', 'tour')).status, 'done');
  });
});

describe('search', () => {
  test('chunkText: a piece per section, titled by its headings, long ones split at paragraphs', () => {
    const md = '# Rules\n\nIntro words that matter here.\n\n## Recording\n\n### Red frames\n\nFrames surround the text and its box.\n\n## Process\n\n' +
      Array.from({ length: 6 }, (_, i) => `Paragraph ${i} ${'word '.repeat(60)}`).join('\n\n');
    const c = chunkText(md, { title: 'rules', max: 700 });
    assert.deepEqual(c.slice(0, 2).map((x) => x.title), ['Rules', 'Rules > Recording > Red frames'], 'a file\'s own heading replaces its name');
    assert.match(c[1].text, /^Rules > Recording > Red frames\n\nFrames surround/);
    const process = c.filter((x) => x.title === 'Rules > Process');
    assert.ok(process.length >= 3, 'a long section splits');
    assert.ok(process.every((x) => x.text.length <= 700 + 'Rules > Process\n\n'.length));
    assert.deepEqual(chunkText('no heading at all, just some words here', { title: 'note' }).map((x) => x.title), ['note']);
    assert.deepEqual(chunkText('# Only\n\nhi'), [], 'too short to search');
  });

  test('chunksOf: catalog features one each, a manifest\'s words, a narration as heard', () => {
    const root = tmp('chunks');
    write(root, 'memory/features/demoapp/data/features.json', JSON.stringify({ documents: [{ id: 'f-1', feature: 'Broadcasts', category: 'Messaging', subcategory: 'Bulk', description: 'Send one message to many contacts at once.' }] }));
    write(root, 'videos/tour.json', JSON.stringify({ name: 'tour', title: 'Tour of reports', description: 'Where the reports page is and what it shows.' }));
    write(root, 'explainers/ex/script.md', '## brand {tone=setup}\nFirst, your [#brand]brand: {Acme|Ack me} registers its name with the registry.\n');
    const recs = Object.fromEntries(fileRecords(root, { ignored: new Set() }).map((r) => [r.path, r]));
    const cat = chunksOf(root, recs['memory/features/demoapp/data/features.json']);
    assert.deepEqual(cat.map((c) => [c.key, c.title, c.text]), [['memory/features/demoapp/data/features.json#f-1', 'Broadcasts (Messaging / Bulk)', 'Broadcasts: Send one message to many contacts at once.']]);
    assert.equal(cat[0].app, 'demoapp');
    assert.match(chunksOf(root, recs['videos/tour.json'])[0].text, /^Tour of reports\n\nWhere the reports page is/);
    const heard = chunksOf(root, recs['explainers/ex/script.md'])[0];
    assert.equal(heard.title, 'Narration ex > brand');
    assert.match(heard.text, /First, your brand: Acme registers its name/);
    assert.equal(chunksOf(root, recs['videos/tour.json'])[0].sha, recs['videos/tour.json'].sha, 'a chunk changes with its file');
    for (const c of [...cat, heard]) normalise(c);
  });

  test('keyword ranking: the record about the words comes first; nothing for unknown words', () => {
    const recs = [
      { key: 'a', title: 'Red frames', text: 'Red frames surround the text and its box, never crossing it.' },
      { key: 'b', title: 'Zoom', text: 'The zoom centres on what the cursor hovers.' },
      { key: 'c', title: 'Music', text: 'The bed sits under the voice, never over the frames of speech.' },
    ];
    assert.deepEqual(keywordRank(recs, 'do red frames cross the box', 5).map((r) => r.key), ['a', 'c']);
    assert.deepEqual(keywordRank(recs, 'quantum', 5), []);
    assert.deepEqual(keywordRank(recs, 'the and of', 5), [], 'stop words alone find nothing');
  });

  test('the file stand-in searches only searchable types, within the filters', async () => {
    const s = fileStore(path.join(tmp('search'), 's.json'));
    await s.put([
      { type: 'chunk', key: 'p#0', app: 'a1', title: 'Red frames', text: 'Red frames surround the text.' },
      { type: 'chunk', key: 'p#1', app: 'a2', title: 'Red frames elsewhere', text: 'Red frames in another app.' },
      { type: 'lesson', key: 'l1', app: 'a1', text: 'Keep red frames off the text.' },
      { type: 'file', key: 'red-frames.md', app: 'a1', path: 'red frames' },
    ]);
    assert.deepEqual((await s.search('red frames')).map((r) => r.key).sort(), ['l1', 'p#0', 'p#1']);
    assert.deepEqual((await s.search('red frames', { where: { app: 'a1' } })).map((r) => r.key).sort(), ['l1', 'p#0']);
    assert.deepEqual((await s.search('red frames', { types: ['lesson'] })).map((r) => r.key), ['l1']);
    assert.ok(SEARCHABLE.includes('chunk') && !SEARCHABLE.includes('file'));
  });

  test('the lessons file is indexed as a file but not chunked: its lessons are searched as lesson records', async () => {
    const root = tmp('lessons-chunks');
    write(root, 'memory/pipeline-lessons.md', '# Pipeline in practice\n\n## Timeline\n\n- **A lesson long enough to be a chunk.** It says something.\n');
    write(root, 'memory/rules.md', '# Rules\n\n## Process\n\nA rule long enough to be its own chunk here.\n');
    const s = fileStore(path.join(tmp('lessons-chunks-store'), 's.json'));
    await indexRepo(s, root);
    assert.deepEqual((await s.list({ type: 'chunk' })).map((c) => c.path), ['memory/rules.md']);
    assert.ok(await s.get('file', 'memory/pipeline-lessons.md'), 'still a file record');
  });

  test('indexRepo keeps chunks in step: an edited page replaces its chunks, a removed one drops them', async () => {
    const root = tmp('chunk-sync');
    write(root, 'memory/notes.md', '# Notes\n\n## One\n\nThe first note says something useful.\n\n## Two\n\nThe second note says something else.\n');
    const s = fileStore(path.join(tmp('chunk-sync-store'), 's.json'));
    assert.equal((await indexRepo(s, root)).chunks.changed, 2);
    write(root, 'memory/notes.md', '# Notes\n\n## One\n\nThe first note, now rewritten entirely.\n');
    const r = await indexRepo(s, root);
    assert.deepEqual([r.chunks.changed, r.chunks.removed], [1, 1]);
    fs.rmSync(path.join(root, 'memory/notes.md'));
    assert.equal((await indexRepo(s, root)).chunks.removed, 1);
    assert.equal(await s.count({ type: 'chunk' }), 0);
  });
});
