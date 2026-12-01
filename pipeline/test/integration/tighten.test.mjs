// tighten.mjs: the tail left after the last thing that happens. The default is
// 2.5s; TIGHTEN_TAIL_S sets it from a manifest's env (build.mjs passes no flags),
// and a --tail flag still wins. Dry runs on a synthetic clip: 3s of moving
// picture with a tone, then 9s frozen and silent.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PIPELINE, tempDir, hasFfmpeg, ff } from './helpers.mjs';

describe('tighten.mjs tail', { skip: !hasFfmpeg && 'ffmpeg not found' }, () => {
  const kept = (env, args = []) => {
    const dir = tempDir('tighten');
    try {
      const clip = path.join(dir, 'clip.mp4');
      ff([
        '-f', 'lavfi', '-i', 'testsrc=d=3:s=320x240:r=25',
        '-f', 'lavfi', '-i', 'color=c=gray:d=9:s=320x240:r=25',
        '-f', 'lavfi', '-i', 'sine=f=300:d=3',
        '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=9',
        '-filter_complex', '[0:v][2:a][1:v][3:a]concat=n=2:v=1:a=1[v][a]',
        '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip,
      ]);
      const r = spawnSync(process.execPath, ['tighten.mjs', clip, '--dry-run', ...args], {
        cwd: PIPELINE, encoding: 'utf8', env: { ...process.env, DEMO_OUT: dir, TIGHTEN_TAIL_S: '', TIGHTEN_XFADE_S: '', ...env },
      });
      assert.equal(r.status, 0, r.stderr + r.stdout);
      const m = /-> ~([\d.]+)s/.exec(r.stdout);
      assert.ok(m, r.stdout);
      return Number(m[1]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('TIGHTEN_TAIL_S keeps a longer tail than the default, and --tail still wins', () => {
    const base = kept({});
    const longer = kept({ TIGHTEN_TAIL_S: '5' });
    assert.ok(Math.abs(longer - base - 2.5) < 0.3, `default ${base}s, TIGHTEN_TAIL_S=5 ${longer}s`);
    assert.ok(Math.abs(kept({ TIGHTEN_TAIL_S: '5' }, ['--tail', '2.5']) - base) < 0.3);
  });
});
