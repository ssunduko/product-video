// assemble.mjs: a narration cue carries `leadAtMs`, the start of the first page
// `open` between the previous line and this one, on the same warped clock as
// `atMs`. cards.mjs places section cards there. Needs ffmpeg.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hasFfmpeg, tempDir, runStage, ff, pixel, isRed } from './helpers.mjs';

describe('assemble.mjs', { skip: !hasFfmpeg && 'ffmpeg not found' }, () => {
  test('a line gets the page open that came before it as leadAtMs', () => {
    const dir = tempDir('assemble');
    try {
      const framesDir = path.join(dir, 'frames');
      fs.mkdirSync(framesDir);
      const img = path.join(framesDir, '00000.jpg');
      ff(['-f', 'lavfi', '-i', 'color=c=gray:s=320x180', '-frames:v', '1', img]);

      // 12 frames over 11s, starting at t0
      const t0 = 1_000_000;
      const frames = Array.from({ length: 12 }, (_, i) => {
        const file = path.join(framesDir, `${String(i).padStart(5, '0')}.jpg`);
        if (i) fs.copyFileSync(img, file);
        return { ts: t0 + i, file };
      });
      fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify(frames));

      const ms = (s) => (t0 + s) * 1000;
      fs.writeFileSync(path.join(dir, 'actions.json'), JSON.stringify({
        name: 'assemble-test',
        viewport: { width: 320, height: 180 },
        samples: [{ t: ms(0.5), x: 10, y: 10, type: 'move', cursorType: 'arrow' }],
        narration: [
          { t: ms(1), text: 'Line one.' },
          { t: ms(7), text: 'Line two.' },
        ],
        waits: [
          { start: ms(4), end: ms(5), kind: 'open', spec: '/next' },
          { start: ms(5), end: ms(6), kind: 'wait', spec: '#ready' },
        ],
        targets: [],
      }));

      const r = runStage('assemble.mjs', [], { DEMO_OUT: dir, AUTO_SPEED: '', SPEEDS_MS: '', CUTS_MS: '' });
      assert.equal(r.code, 0, r.out);
      const cues = JSON.parse(fs.readFileSync(path.join(dir, 'raw.mp4.narration.json'), 'utf8'));
      assert.deepEqual(cues.map((c) => c.leadAtMs), [undefined, 4000]);
      assert.equal(cues[1].leadEndMs, 5000, 'when the open finished: the take resumes there after a card');
      assert.equal(cues[1].atMs, 7000);
      const opens = JSON.parse(fs.readFileSync(path.join(dir, 'raw.mp4.opens.json'), 'utf8'));
      assert.deepEqual(opens, [{ atMs: 4000, endMs: 5000 }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a popup check that waited in silence is sped up by AUTO_SPEED and written to guards.json', () => {
    const dir = tempDir('assemble-guard');
    try {
      const framesDir = path.join(dir, 'frames');
      fs.mkdirSync(framesDir);
      const img = path.join(framesDir, '00000.jpg');
      ff(['-f', 'lavfi', '-i', 'color=c=gray:s=320x180', '-frames:v', '1', img]);
      const t0 = 1_000_000;
      const frames = Array.from({ length: 12 }, (_, i) => {
        const file = path.join(framesDir, `${String(i).padStart(5, '0')}.jpg`);
        if (i) fs.copyFileSync(img, file);
        return { ts: t0 + i, file };
      });
      fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify(frames));
      const ms = (s) => (t0 + s) * 1000;
      fs.writeFileSync(path.join(dir, 'actions.json'), JSON.stringify({
        name: 'assemble-guard',
        viewport: { width: 320, height: 180 },
        samples: [{ t: ms(0.5), x: 10, y: 10, type: 'move', cursorType: 'arrow' }],
        narration: [{ t: ms(0.5), text: 'Hi.' }, { t: ms(10), text: 'Bye.' }],
        // a popup check that looked for 6s and never saw the popup
        waits: [{ start: ms(2), end: ms(8), kind: 'guard', spec: '#pop', timeoutMs: 6000, fired: false }],
        targets: [],
      }));
      const r = runStage('assemble.mjs', [], { DEMO_OUT: dir, AUTO_SPEED: '4', SPEEDS_MS: '', CUTS_MS: '' });
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /auto-speed x4: 2\.\d-7\.\ds/, 'the silent part of the check is fast-forwarded');
      const [g] = JSON.parse(fs.readFileSync(path.join(dir, 'raw.mp4.guards.json'), 'utf8'));
      assert.equal(g.atMs, 2000);
      assert.equal(g.waitedMs, 6000);
      assert.equal(g.fired, false);
      assert.ok(g.endMs - g.atMs < 3000, `on the take it lasts ${g.endMs - g.atMs}ms, sped up from 6000`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a click frame in a sped-up stretch stays up 600ms, starting earlier, not ending later', () => {
    const dir = tempDir('assemble-clickmin');
    try {
      const framesDir = path.join(dir, 'frames');
      fs.mkdirSync(framesDir);
      const img = path.join(framesDir, '00000.jpg');
      ff(['-f', 'lavfi', '-i', 'color=c=gray:s=320x180', '-frames:v', '1', img]);
      const t0 = 1_000_000;
      const frames = Array.from({ length: 14 }, (_, i) => {
        const file = path.join(framesDir, `${String(i).padStart(5, '0')}.jpg`);
        if (i) fs.copyFileSync(img, file);
        return { ts: t0 + i, file };
      });
      fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify(frames));
      const ms = (s) => (t0 + s) * 1000;
      const box = { x: 10, y: 10, w: 50, h: 20 };
      fs.writeFileSync(path.join(dir, 'actions.json'), JSON.stringify({
        name: 'assemble-clickmin',
        viewport: { width: 320, height: 180 },
        samples: [
          { t: ms(0.5), x: 10, y: 10, type: 'move', cursorType: 'arrow' },
          { t: ms(5.5), x: 10, y: 10, type: 'mouseup', cursorType: 'pointer' },
          { t: ms(5.8), x: 10, y: 10, type: 'mouseup', cursorType: 'pointer' },
        ],
        narration: [{ t: ms(0.5), text: 'Hi.' }],
        waits: [],
        targets: [
          // 500ms at 5x: 100ms on the take
          { kind: 'click', start: ms(5), end: ms(5.5), ...box },
          // straight after it: may not start before that frame has faded
          { kind: 'click', start: ms(5.6), end: ms(5.8), ...box },
        ],
      }));
      const r = runStage('assemble.mjs', [], { DEMO_OUT: dir, AUTO_SPEED: '', SPEEDS_MS: '[[2000,9000,5]]', CUTS_MS: '' });
      assert.equal(r.code, 0, r.out);
      const [a, b] = JSON.parse(fs.readFileSync(path.join(dir, 'raw.mp4.highlights.json'), 'utf8'));
      assert.equal(a.endMs, 2700, 'still ends at the release');
      assert.equal(a.endMs - a.startMs, 600);
      assert.equal(b.startMs, 2720, 'the next click keeps its start: the frame before it has not faded yet');

      // HIGHLIGHT_SKIP_MS (capture clock) leaves out the second one only
      const r2 = runStage('assemble.mjs', [], {
        DEMO_OUT: dir, AUTO_SPEED: '', SPEEDS_MS: '[[2000,9000,5]]', CUTS_MS: '', HIGHLIGHT_SKIP_MS: '[[5550,5700]]',
      });
      assert.equal(r2.code, 0, r2.out);
      const left = JSON.parse(fs.readFileSync(path.join(dir, 'raw.mp4.highlights.json'), 'utf8'));
      assert.deepEqual(left.map((h) => h.endMs), [2700]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('after a cut at the start, the picture stays on the overlays\' clock', () => {
    const dir = tempDir('assemble-leadcut');
    try {
      const framesDir = path.join(dir, 'frames');
      fs.mkdirSync(framesDir);
      const black = path.join(dir, 'black.jpg');
      const white = path.join(dir, 'white.jpg');
      ff(['-f', 'lavfi', '-i', 'color=c=black:s=320x180', '-frames:v', '1', black]);
      ff(['-f', 'lavfi', '-i', 'color=c=white:s=320x180', '-frames:v', '1', white]);
      // one frame a second; the page turns white at 4s
      const t0 = 1_000_000;
      const frames = Array.from({ length: 14 }, (_, i) => {
        const file = path.join(framesDir, `${String(i).padStart(5, '0')}.jpg`);
        fs.copyFileSync(i < 4 ? black : white, file);
        return { ts: t0 + i, file };
      });
      fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify(frames));
      const ms = (s) => (t0 + s) * 1000;
      fs.writeFileSync(path.join(dir, 'actions.json'), JSON.stringify({
        name: 'assemble-leadcut',
        viewport: { width: 320, height: 180 },
        // the click that turns the page white, at 4s
        samples: [{ t: ms(4), x: 10, y: 10, type: 'click', cursorType: 'pointer' }],
        narration: [{ t: ms(3), text: 'Hi.' }],
        waits: [],
        targets: [],
      }));
      // cut 0-2.5s: the first kept frame (3s) sits 0.5s into the take's clock
      const r = runStage('assemble.mjs', [], { DEMO_OUT: dir, AUTO_SPEED: '', SPEEDS_MS: '', CUTS_MS: '[[0,2500]]' });
      assert.equal(r.code, 0, r.out);
      const cursor = JSON.parse(fs.readFileSync(path.join(dir, 'raw.mp4.cursor.json'), 'utf8'));
      const click = cursor.find((c) => c.interactionType === 'click');
      assert.equal(click.timeMs, 1500, 'the click lands 1.5s into the take');
      const at = (s) => pixel(path.join(dir, 'raw.mp4'), s, 160, 90)[0];
      assert.ok(at(1.3) < 60, `still black just before the click, not white early (got ${at(1.3)})`);
      assert.ok(at(1.7) > 200, `white just after the click (got ${at(1.7)})`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // The screencast sends a frame only when the page changes: here the page turns
  // white inside the cut and then stays still for 5s.
  function stillPageTake(dir) {
    const framesDir = path.join(dir, 'frames');
    fs.mkdirSync(framesDir);
    const black = path.join(dir, 'black.jpg');
    const white = path.join(dir, 'white.jpg');
    ff(['-f', 'lavfi', '-i', 'color=c=black:s=320x180', '-frames:v', '1', black]);
    ff(['-f', 'lavfi', '-i', 'color=c=white:s=320x180', '-frames:v', '1', white]);
    const t0 = 1_000_000;
    const secs = [0, 0.5, 1, 1.5, 2, 3, 8, 8.5, 9, 9.5, 10, 10.5, 11];
    const frames = secs.map((s, i) => {
      const file = path.join(framesDir, `${String(i).padStart(5, '0')}.jpg`);
      fs.copyFileSync(s < 3 ? black : white, file);
      return { ts: t0 + s, file };
    });
    fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify(frames));
    const ms = (s) => (t0 + s) * 1000;
    fs.writeFileSync(path.join(dir, 'actions.json'), JSON.stringify({
      name: 'assemble-seam',
      viewport: { width: 320, height: 180 },
      samples: [{ t: ms(0.5), x: 10, y: 10, type: 'move', cursorType: 'arrow' }],
      narration: [{ t: ms(1), text: 'Hi.' }],
      waits: [],
      targets: [],
    }));
  }

  test('a cut resumes on the newest frame inside it, not the frame before it', () => {
    const dir = tempDir('assemble-seam');
    try {
      stillPageTake(dir);
      // cut 2.5-4s: the white frame at 3s is inside it, the next frame is at 8s
      const r = runStage('assemble.mjs', [], { DEMO_OUT: dir, AUTO_SPEED: '', SPEEDS_MS: '', CUTS_MS: '[[2500,4000]]' });
      assert.equal(r.code, 0, r.out);
      const at = (s) => pixel(path.join(dir, 'raw.mp4'), s, 160, 90)[0];
      assert.ok(at(2.2) < 60, `black before the seam (got ${at(2.2)})`);
      assert.ok(at(3.0) > 200, `white right after the seam, not black until the page next changes (got ${at(3.0)})`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('FRAME_PATCHES paints only the frames whose box matches its reference', () => {
    const dir = tempDir('assemble-patch');
    try {
      stillPageTake(dir);
      const spec = path.join(dir, 'patches.json');
      fs.writeFileSync(spec, JSON.stringify({
        patches: [{ refMs: 8000, box: [140, 80, 40, 20], draw: [{ rect: [140, 80, 40, 20], fill: '#ff0000' }] }],
      }));
      const r = runStage('assemble.mjs', [], { DEMO_OUT: dir, AUTO_SPEED: '', SPEEDS_MS: '', CUTS_MS: '', FRAME_PATCHES: spec });
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /frame patches: #0 8 frame\(s\) painted/);
      const raw = path.join(dir, 'raw.mp4');
      // 1920x1080 output: the box is at 4/3 x 6 of the 320x180 frame
      assert.ok(isRed(pixel(raw, 9, 960, 540)), 'painted where the page is white, as in the reference');
      assert.ok(pixel(raw, 1, 960, 540)[0] < 60, 'left alone where the page is black');
      assert.ok(pixel(raw, 9, 200, 200)[0] > 200, 'nothing painted outside the patch');
      assert.ok(fs.readdirSync(path.join(dir, 'patched')).length > 0, 'patched copies beside the take');
      assert.ok(fs.readFileSync(path.join(dir, 'frames.json'), 'utf8').includes('00006.jpg'), 'frames.json untouched');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
