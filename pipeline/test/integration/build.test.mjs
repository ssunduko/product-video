// build.mjs end to end, out of tree (--out): every stage after recording on a
// synthetic take (assemble, project, compose, narrate, tighten, cards, qa), the
// join, the music bed under it and the joined qa, from a seeded clip cache. No
// Chrome, no network, and nothing written to the repo's out/ or memory/ or the
// shared store. Needs ffmpeg; takes about a minute.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PIPELINE, ROOT, tempDir, hasFfmpeg, ff, durationS, hasAudio } from './helpers.mjs';
import { clipKey, spokenForm } from '../../tts.mjs';

const NAME = 'pv-build-test';

describe('build.mjs, a full build out of tree', { skip: !hasFfmpeg && 'ffmpeg not found' }, () => {
  test('every stage, the join and the music bed, all under --out, nothing recorded in the repo', () => {
    const dir = tempDir('build');
    const out = path.join(dir, 'out');
    const take = path.join(out, NAME, 'one');
    const framesDir = path.join(take, 'frames');
    fs.mkdirSync(framesDir, { recursive: true });

    // 4s of capture at 4 fps: a gray page that turns blue at 2s
    const t0 = 1_000_000;
    const frames = [];
    for (let i = 0; i < 16; i++) {
      const file = path.join(framesDir, `${String(i).padStart(5, '0')}.jpg`);
      ff(['-f', 'lavfi', '-i', `color=c=${i < 8 ? 'gray' : 'steelblue'}:s=1440x810`, '-frames:v', '1', file]);
      frames.push({ ts: t0 + i * 0.25, file });
    }
    fs.writeFileSync(path.join(take, 'frames.json'), JSON.stringify(frames));
    const ms = (s) => (t0 + s) * 1000;
    fs.writeFileSync(path.join(take, 'actions.json'), JSON.stringify({
      name: NAME,
      viewport: { width: 1440, height: 810 },
      samples: [
        { t: ms(0.3), x: 700, y: 400, type: 'move', cursorType: 'arrow' },
        { t: ms(1.8), x: 720, y: 410, type: 'click', cursorType: 'pointer' },
        { t: ms(1.9), x: 720, y: 410, type: 'mouseup', cursorType: 'pointer' },
      ],
      narration: [{ t: ms(0.3), text: 'This is the page.' }, { t: ms(2.2), text: 'Now it changed.' }],
      waits: [],
      targets: [],
    }));

    // the voice: a tone per line and per card, at a speaking length
    const cache = path.join(dir, 'tts');
    fs.mkdirSync(cache);
    const voice = { name: 'elevenlabs', voice: 'test-voice' };
    for (const [text, secs] of [['This is the page.', 1.4], ['Now it changed.', 1.4], ['Mini Build. A full build in a test', 2], ['Thanks. Bye', 1]]) {
      ff(['-f', 'lavfi', '-i', `sine=f=300:d=${secs}`, '-c:a', 'libmp3lame', '-q:a', '4', path.join(cache, `${clipKey(voice, spokenForm(text))}.mp3`)]);
    }

    const script = path.join(dir, `${NAME}.demo`);
    fs.writeFileSync(script, `name: ${NAME}\nintro: Mini Build | A full build in a test\noutro: Thanks | Bye | help@example.com\n\nbeat One\n  say "This is the page."\n  hold 2s\n  say "Now it changed."\n  hold 2s\n`);
    const manifest = path.join(dir, `${NAME}.json`);
    fs.writeFileSync(manifest, JSON.stringify({ name: NAME, music: { style: 'tech' }, parts: [{ name: 'one', script }] }));

    const r = spawnSync(process.execPath, ['build.mjs', manifest, '--no-record', '--no-gate', '--out', out], {
      cwd: PIPELINE,
      encoding: 'utf8',
      timeout: 400000,
      env: {
        ...process.env,
        ELEVENLABS_API_KEY: 'test-key', DEMO_TTS: 'elevenlabs', DEMO_TTS_VOICE: 'test-voice', TTS_CACHE_DIR: cache,
        OPENAI_API_KEY: '', DEMO_AVATAR: 'off', HIGHLIGHT: '0', X264_PRESET: 'ultrafast',
        WEAVIATE_URL: '', WEAVIATE_API_KEY: '', // never the shared store, whatever .env says
      },
    });
    const log = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    assert.equal(r.status, 0, log);
    assert.match(log, /--- music: node music\.mjs/);
    assert.match(log, /^BUILT/m);

    // the deliverable, its music bed and the report, all under --out
    const video = path.join(out, `${NAME}.mp4`);
    assert.ok(fs.existsSync(video), log);
    assert.ok(hasAudio(video));
    assert.ok(durationS(video) > 8, `the video is ${durationS(video)}s: intro, the take and the outro`);
    assert.ok(fs.existsSync(path.join(out, 'music', `${NAME}.bed.wav`)), 'the music bed beside the output');
    const report = JSON.parse(fs.readFileSync(path.join(out, NAME, 'build.json'), 'utf8'));
    assert.ok(report.joinedQa, 'the joined video went through qa');

    // every step done, the music one included
    const journal = JSON.parse(fs.readFileSync(path.join(out, NAME, 'run.json'), 'utf8'));
    for (const key of ['one/assemble', 'one/compose', 'one/narrate', 'one/tighten', 'one/cards', 'one/qa', 'join', 'music']) {
      assert.equal(journal.steps[key]?.status, 'done', `${key}: ${JSON.stringify(journal.steps[key])}`);
    }

    // nothing in the repo: no build folder or output in out/, no video state in memory/
    assert.ok(!fs.existsSync(path.join(ROOT, 'out', NAME)));
    assert.ok(!fs.existsSync(path.join(ROOT, 'out', `${NAME}.mp4`)));
    assert.ok(!fs.existsSync(path.join(ROOT, 'out', 'music', `${NAME}.bed.wav`)));
    assert.doesNotMatch(log, /video state not recorded|memory\.mjs video sync|run sync/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
