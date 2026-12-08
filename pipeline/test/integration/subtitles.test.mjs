// publish.mjs subtitles on a built explainer made of generated media: an intro
// card whose voice starts late, then two narration lines whose voiceover timed
// every word, and a quiet music bed mixed under the whole video. The subtitles
// put each explainer line, and each piece of a long one, on its spoken words,
// and find the intro voice on the voice-only track: under the bed nothing is
// silent, so the final mix alone would snap the intro subtitle to the start.
// Needs ffmpeg; no network.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hasFfmpeg, tempDir, ff } from './helpers.mjs';

const LONG = 'One two three four five six seven eight nine ten, eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty.';
const XFADE = 0.75; // CARD_XFADE's default: the intro card dissolves into the explainer
const INTRO_S = 3;
const OFFSET = INTRO_S - XFADE; // explainer time 0 on the final timeline

// explainer-local word times: the first half spoken fast, the second slowly,
// so sharing the line's time out by text length would misplace the split
const words = [
  ...LONG.split(' ').slice(0, 10).map((text, i) => ({ text, start: 0.5 + i * 0.15, end: 0.62 + i * 0.15 })),
  ...LONG.split(' ').slice(10).map((text, i) => ({ text, start: 2.5 + i * 0.3, end: 2.75 + i * 0.3 })),
  { text: 'Bye', start: 6.5, end: 6.9 },
  { text: 'now.', start: 7, end: 7.5 },
];

describe('publish.mjs subtitles', { skip: !hasFfmpeg && 'ffmpeg not found' }, () => {
  let dir;
  let file;
  let partDir;
  let writeSubtitles;
  const manifest = { parts: [{ intro: 'Test Title | What it covers' }] };
  const name = 'sub-test';
  const TOTAL = 11;

  before(async () => {
    ({ writeSubtitles } = await import('../../publish.mjs'));
    dir = tempDir('subtitles');
    file = path.join(dir, `${name}.mp4`);
    partDir = path.join(dir, name, 'explainer');
    fs.mkdirSync(path.join(partDir, 'voice'), { recursive: true });
    fs.mkdirSync(path.join(partDir, 'cards'), { recursive: true });
    // the intro card: only its length matters here
    ff(['-f', 'lavfi', '-i', `color=c=white:s=160x90:d=${INTRO_S}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(partDir, 'cards', 'intro.mp4')]);
    fs.writeFileSync(path.join(partDir, 'voice', 'narration.json'), JSON.stringify([{ atMs: 500, text: LONG }, { atMs: 6500, text: 'Bye now.' }]));
    fs.writeFileSync(path.join(partDir, 'voice', 'timing.json'), JSON.stringify({ duration: 8, sections: {}, markers: {}, words }));
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, 'build.json'), JSON.stringify({ parts: [{ part: 'explainer', file: path.join(partDir, 'explainer.mp4'), startS: 0, endS: TOTAL }] }));
    // the voice on the final timeline: the intro card's from 1.6s, then the words
    const spans = [[1.6, 2.3], ...[[0.5, 1.97], [2.5, 5.45], [6.5, 7.5]].map(([a, b]) => [a + OFFSET, b + OFFSET])];
    const voice = `0.5*sin(2*PI*300*t)*(${spans.map(([a, b]) => `between(t,${a},${b})`).join('+')})`;
    const mk = (expr, out) => ff(['-f', 'lavfi', '-i', `color=c=black:s=160x90:d=${TOTAL}`, '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=16000:d=${TOTAL}`, '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out]);
    mk(voice, path.join(dir, `${name}.nomusic.mp4`));
    // the bed: -30 dBFS all through, above the -40 dB speech threshold
    mk(`${voice}+0.03*sin(2*PI*80*t)`, file);
  });

  test('explainer lines sit on their words, a long one split on its own words', () => {
    const { cues, out } = writeSubtitles(name, manifest, file);
    assert.equal(out, path.join(dir, `${name}.srt`));
    assert.match(fs.readFileSync(out, 'utf8'), /^1\r?\n00:00:01,[0-9]{3} --> /);
    const [intro, first, second, bye] = cues;
    assert.equal(cues.length, 4);
    assert.match(intro.text, /^Test Title\. What it covers/);
    assert.ok(Math.abs(first.start - (0.5 + OFFSET)) < 0.01, `first piece at ${first.start}`);
    assert.match(second.text, /^eleven/);
    assert.ok(Math.abs(second.start - (2.5 + OFFSET)) < 0.01, `second piece on "eleven": ${second.start}`);
    assert.ok(first.end <= second.start);
    assert.ok(Math.abs(bye.start - (6.5 + OFFSET)) < 0.01, `"Bye now." at ${bye.start}`);
  });

  test('the intro subtitle starts with the intro voice, found on the voice-only track', () => {
    const { cues } = writeSubtitles(name, manifest, file);
    assert.ok(Math.abs(cues[0].start - 1.6) < 0.1, `intro at ${cues[0].start}`);
    // under the bed alone nothing is silent: the intro snaps to the start
    fs.renameSync(path.join(dir, `${name}.nomusic.mp4`), path.join(dir, 'kept.mp4'));
    try {
      assert.ok(writeSubtitles(name, manifest, file).cues[0].start < 0.5);
    } finally {
      fs.renameSync(path.join(dir, 'kept.mp4'), path.join(dir, `${name}.nomusic.mp4`));
    }
  });
});

// two parts joined by build.mjs: the second is trimmed at its start (startS)
// and crossfaded in, and its cards folder still holds an intro card from an
// earlier build that the part no longer declares. Its line must land where the
// join put it, with no intro offset.
describe('publish.mjs subtitles of a joined video', { skip: !hasFfmpeg && 'ffmpeg not found' }, () => {
  const XF = 0.75;
  const A_END = 4;
  const B_START = 1;
  const B_END = 6;
  const B_AT = A_END - XF; // where the second part starts on the joined video
  const TOTAL = B_AT + B_END - B_START;
  const name = 'joined-test';
  const manifest = { parts: [{ explainer: 'a' }, { explainer: 'b' }] };
  let dir;
  let file;
  let writeSubtitles;

  before(async () => {
    ({ writeSubtitles } = await import('../../publish.mjs'));
    dir = tempDir('subtitles-joined');
    file = path.join(dir, `${name}.mp4`);
    const part = (p, cue, ws) => {
      const d = path.join(dir, name, p);
      fs.mkdirSync(path.join(d, 'voice'), { recursive: true });
      fs.mkdirSync(path.join(d, 'cards'), { recursive: true });
      fs.writeFileSync(path.join(d, 'voice', 'narration.json'), JSON.stringify([cue]));
      fs.writeFileSync(path.join(d, 'voice', 'timing.json'), JSON.stringify({ duration: 6, sections: {}, markers: {}, words: ws }));
      return path.join(d, 'explainer.mp4');
    };
    const a = part('a', { atMs: 500, text: 'Alpha line.' }, [{ text: 'Alpha', start: 0.5, end: 0.9 }, { text: 'line.', start: 0.9, end: 1.3 }]);
    const b = part('b', { atMs: 2000, text: 'Beta line.' }, [{ text: 'Beta', start: 2, end: 2.4 }, { text: 'line.', start: 2.4, end: 2.8 }]);
    // the stale intro card: 3s, which would push the line 2.25s late if counted
    ff(['-f', 'lavfi', '-i', 'color=c=white:s=160x90:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(dir, name, 'b', 'cards', 'intro.mp4')]);
    fs.writeFileSync(path.join(dir, name, 'build.json'), JSON.stringify({
      crossfadeS: XF,
      parts: [{ part: 'a', file: a, startS: 0, endS: A_END }, { part: 'b', file: b, startS: B_START, endS: B_END }],
    }));
    const spans = [[0.5, 1.3], [B_AT + 2 - B_START, B_AT + 2.8 - B_START]];
    const voice = `0.5*sin(2*PI*300*t)*(${spans.map(([s, e]) => `between(t,${s},${e})`).join('+')})`;
    ff(['-f', 'lavfi', '-i', `color=c=black:s=160x90:d=${TOTAL}`, '-f', 'lavfi', '-i', `aevalsrc='${voice}':s=16000:d=${TOTAL}`, '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
  });

  test('the second part\'s line sits where the join put it, a leftover intro card not counted', () => {
    const { cues } = writeSubtitles(name, manifest, file);
    assert.deepEqual(cues.map((c) => c.text), ['Alpha line.', 'Beta line.']);
    assert.ok(Math.abs(cues[0].start - 0.5) < 0.01, `alpha at ${cues[0].start}`);
    const want = B_AT + 2 - B_START; // 4.25
    assert.ok(Math.abs(cues[1].start - want) < 0.01, `beta at ${cues[1].start}, want ${want}`);
    assert.ok(cues[1].end <= TOTAL + 0.01, 'nothing past the end of the video');
  });
});
