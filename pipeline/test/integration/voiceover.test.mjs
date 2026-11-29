// voiceover.mjs from the command line, voiced from a seeded clip cache (tones
// with made-up character times, so no network and nothing billed). Checks the track's length, level and where the
// speech sits, the timing it writes, --estimate, and explainer.mjs laying the
// track under the pictures. Needs ffmpeg.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { hasFfmpeg, tempDir, runStage, ff, FFMPEG, FFPROBE, durationS, hasAudio } from './helpers.mjs';
import { clipKey } from '../../tts.mjs';
import { parseScript, LEAD_S } from '../../voiceover.mjs';

const SCRIPT = `## one
Hello there, [#mark] friend. Second sentence here.

## two {hold=1}
{Acmemsg|Acme Message} works. [#end]
`;
const VOICE = { name: 'elevenlabs', voice: 'test-voice' };
const WORD_S = 0.4;

function loudness(file) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128', '-f', 'null', '-'], { encoding: 'utf8' });
  return Number([...r.stderr.matchAll(/I:\s*(-?[\d.]+) LUFS/g)].pop()[1]);
}
// mean level (dB) of the audio between two times
function levelDb(file, from, to) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-ss', String(from), '-t', String(to - from), '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  return Number(r.stderr.match(/mean_volume:\s*(-?[\d.]+) dB/)?.[1] ?? -91);
}

describe('voiceover.mjs', { skip: !hasFfmpeg && 'ffmpeg not found' }, () => {
  let dir;
  let cache;
  let script;
  const env = () => ({ ELEVENLABS_API_KEY: 'test-key', DEMO_TTS: 'elevenlabs', DEMO_TTS_VOICE: 'test-voice', TTS_CACHE_DIR: cache });

  before(() => {
    dir = tempDir('voiceover');
    cache = path.join(dir, 'tts');
    fs.mkdirSync(cache);
    script = path.join(dir, 'script.md');
    fs.writeFileSync(script, SCRIPT);
    // seed every sentence: a tone WORD_S per word, characters spread evenly over it
    for (const sec of parseScript(SCRIPT)) {
      for (const sen of sec.sentences) {
        const key = clipKey(VOICE, sen.spoken);
        const d = sen.count * WORD_S;
        ff(['-f', 'lavfi', '-i', `sine=f=330:d=${d}`, '-c:a', 'libmp3lame', '-q:a', '4', path.join(cache, `${key}.mp3`)]);
        const chars = [...sen.spoken];
        const step = (d - 0.1) / chars.length;
        fs.writeFileSync(path.join(cache, `${key}.align.json`), JSON.stringify({
          characters: chars,
          character_start_times_seconds: chars.map((_, i) => 0.05 + i * step),
          character_end_times_seconds: chars.map((_, i) => 0.05 + (i + 1) * step),
        }));
      }
    }
  });

  test('voices the script from the cache: a track as long as the timing, at -16 LUFS', () => {
    const out = path.join(dir, 'v');
    const r = runStage('voiceover.mjs', [script, '-o', out], env());
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /3 sentences \(0 new, 3 cached\), word times from the voice on 3, spread on 0/);
    const timing = JSON.parse(fs.readFileSync(path.join(out, 'timing.json'), 'utf8'));
    const track = path.join(out, 'narration.m4a');
    assert.ok(Math.abs(durationS(track) - timing.duration) < 0.1, `track ${durationS(track)}s, timing ${timing.duration}s`);
    assert.ok(Math.abs(loudness(track) + 16) < 1.5, `loudness ${loudness(track)}`);
    assert.equal(timing.voice, 'elevenlabs/test-voice');
  });

  test('the timing: sections, markers on their words, the hold, words in spoken form', () => {
    const t = JSON.parse(fs.readFileSync(path.join(dir, 'v', 'timing.json'), 'utf8'));
    assert.deepEqual(Object.keys(t.sections), ['one', 'two']);
    assert.ok(Math.abs(t.sections.one.start - LEAD_S) < 1e-6);
    const friend = t.words.find((w) => w.text === 'friend.');
    assert.ok(Math.abs(t.marks.mark - friend.start) < 1e-6);
    assert.ok(Math.abs(t.sections.two.end - t.marks.end - 1) < 1e-6, 'one second held after the last word');
    assert.deepEqual(t.words.slice(-3).map((w) => w.text), ['Acme', 'Message', 'works.']);
    assert.equal(t.sentences[2].shown, 'Acmemsg works.');
    // the subtitle cues, in the format publish.mjs reads
    const cues = JSON.parse(fs.readFileSync(path.join(dir, 'v', 'narration.json'), 'utf8'));
    assert.deepEqual(cues.map((c) => c.text), ['Hello there, friend.', 'Second sentence here.', 'Acmemsg works.']);
    assert.equal(cues[0].atMs, Math.round(t.sentences[0].start * 1000));
  });

  test('speech sits where the timing says, silence in the gaps', () => {
    const out = path.join(dir, 'v');
    const t = JSON.parse(fs.readFileSync(path.join(out, 'timing.json'), 'utf8'));
    const track = path.join(out, 'narration.m4a');
    const [s1, s2] = t.sentences;
    assert.ok(levelDb(track, s1.start + 0.2, s1.end - 0.2) > -40, 'the first sentence is heard');
    assert.ok(levelDb(track, 0, LEAD_S - 0.1) < -60, 'nothing before the lead');
    assert.ok(levelDb(track, s1.end + 0.05, s2.start - 0.05) < -60, 'the gap between sentences is silent');
  });

  test('--estimate writes timing without any voice', () => {
    const out = path.join(dir, 'e');
    const r = runStage('voiceover.mjs', [script, '-o', out, '--estimate'], { TTS_CACHE_DIR: path.join(dir, 'empty') });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /estimated/);
    assert.ok(!fs.existsSync(path.join(out, 'narration.m4a')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'timing.json'), 'utf8')).voice, 'estimate');
  });

  test('explainer.mjs --audio lays the track under the pictures, cues on its words', () => {
    const t = path.join(dir, 'v', 'timing.json');
    const spec = path.join(dir, 'x.explainer.json');
    fs.writeFileSync(spec, JSON.stringify({
      shots: [
        { id: 'a', sections: ['one'], nodes: [{ id: 'n', label: 'Hello', at: 'friend' }] },
        { id: 'b', sections: ['two'], nodes: [{ id: 'm', label: 'Works', at: '#end' }] },
      ],
    }));
    const out = path.join(dir, 'x.mp4');
    const r = runStage('explainer.mjs', [spec, '-o', out, '--timing', t, '--audio', path.join(dir, 'v', 'narration.m4a'), '--size', '480x270', '--fps', '10']);
    assert.equal(r.code, 0, r.out);
    assert.ok(hasAudio(out));
    const timing = JSON.parse(fs.readFileSync(t, 'utf8'));
    assert.ok(Math.abs(durationS(out) - timing.duration) < 0.15, `video ${durationS(out)}s`);
    const codec = execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', out]).toString().trim();
    assert.equal(codec, 'aac');
  });
});
