// The guards, run as their CLIs: the driver refusing a script that names a real
// value (before Chrome starts), build.mjs refusing a script out of step with its
// trace (in a throwaway copy of the pipeline), qa.mjs rerunning without touching
// files it did not write, and the private-name scan on a throwaway git repo.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PIPELINE, ROOT, tempDir, runStage, makeClip, hasFfmpeg } from './helpers.mjs';

describe('driver refuses a script that names a real value', () => {
  test('exits before Chrome, naming the line and the value masked', () => {
    const dir = tempDir('realvalue');
    const target = path.join(dir, 'unit-target.json');
    fs.writeFileSync(target, JSON.stringify({ app: 'http://localhost:9', replaceText: [{ from: 'Pat Lane', to: 'Maya Brooks' }] }));
    const script = path.join(dir, 'real.demo');
    fs.writeFileSync(script, [
      'name: real', 'intro: T | t', '',
      'selectors:', '  row = css [title="Pat Lane"]', '',
      'beat One', '  # a comment naming Pat Lane is fine', '  hover @row', '  hold 1s', '',
    ].join('\n'));
    const r = runStage('driver.mjs', [script, '--target', target], { DEMO_OUT: path.join(dir, 'out') });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /names 1 real value/);
    assert.match(r.out, /line 5: "P·······" \(replaceText\[0\]\); use the value the take shows, "Maya Brooks"/);
    assert.doesNotMatch(r.out, /Pat Lane/, 'the real value is never printed');
    assert.doesNotMatch(r.out, /launching|chrome/i);
  });
});

describe('build.mjs refuses a script out of step with its trace', () => {
  // a throwaway copy: the pipeline's own files, its node_modules linked, and the
  // committed example trace with its script
  const copy = () => {
    const root = tempDir('stale');
    const pipe = path.join(root, 'pipeline');
    fs.mkdirSync(pipe);
    for (const f of fs.readdirSync(PIPELINE)) if (/\.(mjs|json)$/.test(f)) fs.copyFileSync(path.join(PIPELINE, f), path.join(pipe, f));
    fs.symlinkSync(path.join(PIPELINE, 'node_modules'), path.join(pipe, 'node_modules'), 'junction');
    for (const d of ['scenarios', 'scripts', 'videos']) fs.mkdirSync(path.join(root, d));
    fs.copyFileSync(path.join(ROOT, 'scenarios', 'grammar-tour.trace.json'), path.join(root, 'scenarios', 'grammar-tour.trace.json'));
    for (const f of ['grammar-tour-trace.demo', 'grammar-tour-trace.selectors.json']) {
      if (fs.existsSync(path.join(ROOT, 'scripts', f))) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
    }
    const manifest = path.join(root, 'videos', 'stale.json');
    fs.writeFileSync(manifest, JSON.stringify({ name: 'stale', parts: [{ name: 'one', script: 'scripts/grammar-tour-trace.demo' }] }));
    return { root, pipe, manifest };
  };
  const build = ({ pipe, manifest, root }) => {
    const r = spawnSync(process.execPath, ['build.mjs', manifest, '--no-gate'], {
      cwd: pipe, encoding: 'utf8', timeout: 120000, env: { ...process.env, DEMO_OUT: path.join(root, 'out') },
    });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };

  test('a trace edited after its script was generated stops the build before recording', () => {
    const c = copy();
    const tracePath = path.join(c.root, 'scenarios', 'grammar-tour.trace.json');
    const trace = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
    trace.intro = 'A New Intro | Edited after the script';
    fs.writeFileSync(tracePath, JSON.stringify(trace, null, 2));
    const r = build(c);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /1 script\(s\) out of step with their trace/);
    assert.match(r.out, /scripts\/grammar-tour-trace\.demo is out of step with scenarios\/grammar-tour\.trace\.json/);
    assert.doesNotMatch(r.out, /part 1\/1/, 'no part started');
  });

  test('a script in step with its trace gets past the check', () => {
    const r = build(copy());
    assert.doesNotMatch(r.out, /out of step/);
    assert.match(r.out, /part 1\/1: one/);
  });
});

describe('qa.mjs reruns without touching what it did not write', { skip: !hasFfmpeg && 'ffmpeg not installed' }, () => {
  test('its own report and stills are replaced; a review report beside them survives', () => {
    const dir = tempDir('qa-own');
    const video = makeClip(path.join(dir, 'final.mp4'), { color: 'blue', size: '640x360', seconds: 3 });
    const frames = path.join(dir, 'frames');
    fs.mkdirSync(frames);
    fs.writeFileSync(path.join(frames, 'review.json'), '{"verdict":"PASS"}');
    fs.writeFileSync(path.join(frames, 'notes.md'), 'kept');
    fs.writeFileSync(path.join(frames, 'line-99.jpg'), 'stale still');
    fs.writeFileSync(path.join(frames, 'frozen-07.jpg'), 'stale still');
    runStage('qa.mjs', ['--video', video, '--frames', frames], { DEMO_OUT: path.join(dir, 'out') });
    const left = fs.readdirSync(frames);
    assert.ok(left.includes('review.json') && left.includes('notes.md'), left.join(', '));
    assert.equal(fs.readFileSync(path.join(frames, 'review.json'), 'utf8'), '{"verdict":"PASS"}');
    assert.ok(!left.includes('line-99.jpg') && !left.includes('frozen-07.jpg'), 'its own stale stills are gone');
    assert.ok(left.includes('qa.json'), 'its report is written');
  });
});

describe('private-name scan', () => {
  const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  const repo = () => {
    const dir = tempDir('privscan');
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.email', 'dev@example.com');
    git(dir, 'config', 'user.name', 'dev');
    fs.mkdirSync(path.join(dir, 'targets'));
    fs.writeFileSync(path.join(dir, '.gitignore'), 'targets/acmeapp.json\n');
    fs.writeFileSync(path.join(dir, 'targets', 'acmeapp.json'), JSON.stringify({
      app: 'https://app.acmeapp.example', replaceText: [{ from: 'Jordan Pike', to: 'Maya Brooks' }],
    }));
    return dir;
  };
  const scan = (dir) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'docs', 'private-scan.mjs'), '--root', dir], { encoding: 'utf8', env: { ...process.env, MEMORY_USER: '' } });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };

  test('a staged line naming a gitignored target or its real value fails, masked', () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'README.md'), 'Filmed on AcmeApp with Jordan Pike.\n');
    git(dir, 'add', 'README.md');
    const r = scan(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /README\.md:1 {2}private target "a······"/);
    assert.match(r.out, /README\.md:1 {2}real value "J··········"/);
    assert.doesNotMatch(r.out, /Jordan Pike|acmeapp/i);
  });

  test('generic text passes, and unstaged changes are not scanned', () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'README.md'), 'Filmed on the private app with Maya Brooks, (805) 555-0147.\n');
    git(dir, 'add', 'README.md');
    fs.writeFileSync(path.join(dir, 'NOTES.md'), 'Jordan Pike\n');
    const r = scan(dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /private scan passed/);
  });
});
