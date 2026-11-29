// explainer.mjs from the command line: a silent H.264 MP4 of the right size,
// length and frame count, that really builds up over time, renders the same
// twice, follows narration timing, writes review stills, renders the example in
// the repo, and refuses bad timing before encoding. Needs ffmpeg; no network.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { hasFfmpeg, tempDir, runStage, ROOT, FFMPEG, FFPROBE, durationS, hasAudio, pixel } from './helpers.mjs';

const probe = (file) => execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=codec_name,width,height,pix_fmt,nb_read_frames', '-of', 'csv=p=0', file]).toString().trim();
const md5 = (file) => execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-map', '0:v', '-f', 'md5', '-']).toString().trim();
// share of pixels in a frame that are not near-white background
function ink(file, atS) {
  const raw = execFileSync(FFMPEG, ['-v', 'error', '-ss', String(atS), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
  let n = 0;
  for (const v of raw) if (v < 200) n++;
  return n / raw.length;
}

const SPEC = {
  transition: 0.4,
  shots: [
    { id: 'one', duration: 1.5, sections: ['hook'], nodes: [{ id: 'a', label: 'Start', icon: 'play', at: 0.3 }] },
    {
      id: 'two',
      duration: 2.5,
      sections: ['flow'],
      layout: 'manual',
      nodes: [
        { id: 'a', label: 'Start', x: 300, y: 300, at: -1 },
        { id: 'b', label: 'Check', icon: 'search', x: 1500, y: 800, at: 0.6 },
      ],
      edges: [{ from: 'a', to: 'b', route: 'elbow', label: 'then', at: 0.8 }],
      badges: [{ on: 'b', text: 'Done', at: 1.6 }],
    },
  ],
};

// the same, with its cues on a spoken word and a marker (needs --timing)
const CUED = structuredClone(SPEC);
CUED.shots[1].edges[0].at = 'checks';
CUED.shots[1].badges[0].at = '#done';

describe('explainer.mjs', { skip: !hasFfmpeg && 'ffmpeg not found' }, () => {
  let dir;
  let spec;
  let cued;

  before(() => {
    dir = tempDir('explainer');
    spec = path.join(dir, 'demo.explainer.json');
    fs.writeFileSync(spec, JSON.stringify(SPEC));
    cued = path.join(dir, 'cued.explainer.json');
    fs.writeFileSync(cued, JSON.stringify(CUED));
  });

  test('a silent H.264 yuv420p MP4 of the size, length and frame count asked for', () => {
    const out = path.join(dir, 'demo.mp4');
    const r = runStage('explainer.mjs', [spec, '-o', out, '--size', '640x360', '--fps', '10']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /shot one 0\.00-1\.50s/);
    assert.match(r.out, /shot two 1\.50-4\.00s/);
    assert.match(r.out, /40 frames, \d+ drawn, 4\.00s/);
    assert.equal(probe(out), 'h264,640,360,yuv420p,40');
    assert.ok(Math.abs(durationS(out) - 4) < 0.15);
    assert.equal(hasAudio(out), false);
  });

  test('builds up: later frames carry more drawing; the background is the light theme', () => {
    const out = path.join(dir, 'demo.mp4');
    assert.ok(ink(out, 0.05) < ink(out, 1.2), 'the first node arrives');
    assert.ok(ink(out, 2.0) < ink(out, 3.9), 'the arrow and the second node arrive');
    const [r, g, b] = pixel(out, 3.9, 4, 4);
    assert.ok(r > 235 && g > 235 && b > 235, `background ${r},${g},${b}`);
  });

  test('renders the same pictures twice', () => {
    const again = path.join(dir, 'again.mp4');
    assert.equal(runStage('explainer.mjs', [spec, '-o', again, '--size', '640x360', '--fps', '10']).code, 0);
    assert.equal(md5(again), md5(path.join(dir, 'demo.mp4')));
  });

  test('follows narration timing: shots span their sections, cues land on words and markers', () => {
    const timing = path.join(dir, 'timing.json');
    fs.writeFileSync(timing, JSON.stringify({
      sections: { hook: { start: 0.2, end: 2 }, flow: { start: 2.5, end: 5 } },
      marks: { done: 4.2 },
      words: [{ text: 'It', start: 2.5, end: 2.7 }, { text: 'checks', start: 3, end: 3.4 }],
      duration: 5.5,
    }));
    const out = path.join(dir, 'timed.mp4');
    const r = runStage('explainer.mjs', [cued, '-o', out, '--size', '640x360', '--fps', '10', '--timing', timing]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /shot two 2\.50-5\.50s/);
    assert.ok(Math.abs(durationS(out) - 5.5) < 0.15);
    // the arrow starts on "checks" (3.0s), the badge on [#done] (4.2s)
    assert.ok(ink(out, 2.95) < ink(out, 3.8));
    assert.ok(ink(out, 4.1) < ink(out, 4.8));
  });

  test('--frame writes one still at the size asked for', () => {
    const png = path.join(dir, 'still.png');
    const r = runStage('explainer.mjs', [spec, '--frame', '3.9', '-o', png, '--size', '640x360']);
    assert.equal(r.code, 0, r.out);
    const size = execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', png]).toString().trim();
    assert.equal(size, '640,360');
  });

  test('the example in the repo renders', () => {
    const out = path.join(dir, 'example.mp4');
    const r = runStage('explainer.mjs', [path.join(ROOT, 'explainers', 'example-review', 'explainer.json'), '-o', out, '--size', '480x270', '--fps', '5']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /shot flow/);
  });

  test('a cue the narration does not have stops it before encoding, and says why', () => {
    const timing = path.join(dir, 'short.json');
    fs.writeFileSync(timing, JSON.stringify({ sections: { hook: { start: 0, end: 1 }, flow: { start: 1, end: 2 } }, marks: {}, words: [] }));
    const out = path.join(dir, 'bad.mp4');
    const r = runStage('explainer.mjs', [cued, '-o', out, '--timing', timing]);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /shot "two" edge a>b "at" "checks" is not spoken in this shot \(no word timing/);
    assert.equal(fs.existsSync(out), false);
  });

  test('the camera moves in during a shot and ends wide: the same last frame as with no camera', () => {
    // one long shot: a box arrives, the camera frames it, then pulls back
    const shot = { id: 'cam', duration: 8, layout: 'manual', nodes: [{ id: 'a', label: 'Start', icon: 'play', x: 400, y: 300, at: 0.5 }, { id: 'b', label: 'Far', x: 1600, y: 850, at: -1 }] };
    const on = path.join(dir, 'cam-on.json');
    const off = path.join(dir, 'cam-off.json');
    fs.writeFileSync(on, JSON.stringify({ shots: [shot] }));
    fs.writeFileSync(off, JSON.stringify({ camera: false, shots: [shot] }));
    const frame = (spec, t) => {
      const png = path.join(dir, `${path.basename(spec, '.json')}-${t}.png`);
      assert.equal(runStage('explainer.mjs', [spec, '--frame', String(t), '-o', png, '--size', '640x360']).code, 0);
      return fs.readFileSync(png);
    };
    assert.ok(!frame(on, 4).equals(frame(off, 4)), 'mid-shot the view is closer');
    assert.ok(frame(on, 8).equals(frame(off, 8)), 'the last frame shows the whole picture');
    assert.ok(frame(off, 1.5).equals(frame(off, 4)), 'with camera: false nothing moves once it has arrived');
  });

  test('--check writes the layout report; a FAIL stops before anything is encoded', () => {
    const report = path.join(dir, 'layout.json');
    const ok = runStage('explainer.mjs', [spec, '-o', path.join(dir, 'checked.mp4'), '--check', report, '--size', '480x270', '--fps', '5']);
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /layout PASS/);
    assert.equal(JSON.parse(fs.readFileSync(report, 'utf8')).verdict, 'PASS');
    const bad = path.join(dir, 'overlap.json');
    fs.writeFileSync(bad, JSON.stringify({ shots: [{ id: 's', duration: 2, layout: 'manual', nodes: [{ id: 'a', label: 'A', x: 400, y: 500 }, { id: 'b', label: 'B', x: 440, y: 520 }] }] }));
    const out = path.join(dir, 'overlap.mp4');
    const r = runStage('explainer.mjs', [bad, '-o', out, '--check', path.join(dir, 'bad-layout.json')]);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /FAIL s: node "a" and node "b" overlap/);
    assert.equal(fs.existsSync(out), false);
  });

  test('--stills writes each shot half way and at its end, and a sheet', () => {
    const stills = path.join(dir, 'stills');
    const r = runStage('explainer.mjs', [spec, '-o', path.join(dir, 'with-stills.mp4'), '--stills', stills, '--size', '480x270', '--fps', '5']);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(fs.readdirSync(stills).sort(), ['one-end.png', 'one-mid.png', 'sheet.png', 'two-end.png', 'two-mid.png']);
    const size = execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path.join(stills, 'sheet.png')]).toString().trim();
    assert.equal(size, '1280,' + 2 * (360 + 28));
  });
});
