// frames.mjs: which frames a cut keeps (it resumes on the newest frame inside
// it), when a patch is due, how a frame is compared with a patch's reference,
// and the spec check.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { seamFrames, patchDue, meanDiff, checkSpec } from '../../frames.mjs';

const T0 = 1000;
const at = (...secs) => secs.map((s, i) => ({ ts: T0 + s, file: `f${i}.jpg` }));

describe('seamFrames', () => {
  test('no cuts keeps every frame, on the capture clock in ms', () => {
    const out = seamFrames(at(0, 1, 2), [], T0);
    assert.deepEqual(out.map((f) => f.vt), [0, 1000, 2000]);
    assert.ok(out.every((f) => !f.seam));
  });

  test('a cut drops its frames and resumes on the newest one inside it, at the cut\'s end', () => {
    // a frame at 3s and one at 4.5s inside the cut [2.5s, 6s); the page then stays still until 10s
    const out = seamFrames(at(0, 1, 3, 4.5, 10), [[2500, 6000]], T0);
    assert.deepEqual(out.map((f) => f.vt), [0, 1000, 6000, 10000]);
    const seam = out.find((f) => f.seam);
    assert.equal(seam.file, 'f3.jpg', 'the newest frame inside the cut, not the first');
  });

  test('no seam frame when a kept frame already sits at the cut\'s end', () => {
    const out = seamFrames(at(0, 3, 6), [[2500, 6000]], T0);
    assert.deepEqual(out.map((f) => f.vt), [0, 6000]);
    assert.ok(!out.some((f) => f.seam));
  });

  test('no seam frame for a cut with no frames inside, or one ending inside another cut', () => {
    assert.deepEqual(seamFrames(at(0, 5), [[1000, 4000]], T0).map((f) => f.vt), [0, 5000]);
    const out = seamFrames(at(0, 2, 3.5, 6), [[1000, 3000], [2900, 5000]], T0);
    assert.deepEqual(out.map((f) => [f.vt, f.file]), [[0, 'f0.jpg'], [5000, 'f2.jpg'], [6000, 'f3.jpg']]);
  });

  test('a cut at the very start puts its newest frame at the cut\'s end, so the take opens on it', () => {
    const out = seamFrames(at(0, 1, 2, 3), [[0, 2500]], T0);
    assert.deepEqual(out.map((f) => [f.vt, f.file]), [[2500, 'f2.jpg'], [3000, 'f3.jpg']]);
  });
});

describe('patchDue', () => {
  test('a patch with no range is due everywhere; a range is [fromMs, toMs)', () => {
    assert.ok(patchDue({}, 0) && patchDue({}, 1e9));
    const p = { fromMs: 1000, toMs: 2000 };
    assert.deepEqual([999, 1000, 1999, 2000].map((t) => patchDue(p, t)), [false, true, true, false]);
  });
});

describe('meanDiff', () => {
  test('mean absolute RGB difference, alpha ignored', () => {
    const a = new Uint8ClampedArray([10, 20, 30, 255, 0, 0, 0, 255]);
    const b = new Uint8ClampedArray([10, 20, 30, 0, 30, 30, 30, 0]);
    assert.equal(meanDiff(a, a), 0);
    assert.equal(meanDiff(a, b), 15);
  });

  test('refuses buffers of different sizes', () => {
    assert.throws(() => meanDiff(new Uint8ClampedArray(4), new Uint8ClampedArray(8)), /differ in size/);
  });
});

describe('checkSpec', () => {
  const good = { patches: [{ refMs: 100, box: [1, 2, 3, 4], draw: [{ rect: [1, 2, 3, 4], fill: '#fff' }] }] };

  test('a good spec has no problems', () => {
    assert.deepEqual(checkSpec(good), []);
  });

  test('names each problem', () => {
    const problems = checkSpec({ patches: [{ box: [1, 2, 0, 4], draw: [{ fill: '#fff' }] }, { refMs: 1, box: [0, 0, 1, 1] }] });
    assert.ok(problems.some((p) => /patch 0: refMs/.test(p)));
    assert.ok(problems.some((p) => /patch 0: box/.test(p)));
    assert.ok(problems.some((p) => /patch 0: a draw op needs/.test(p)));
    assert.ok(problems.some((p) => /patch 1: draw/.test(p)));
    assert.deepEqual(checkSpec({}), ['no patches']);
  });
});
