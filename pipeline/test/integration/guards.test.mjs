// The guards, run as their CLIs: the driver refusing a script that names a real
// value (before Chrome starts), build.mjs refusing a script out of step with its
// trace (in a throwaway copy of the pipeline), qa.mjs rerunning without touching
// files it did not write, and the private-name scan on a throwaway git repo.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PIPELINE, ROOT, tempDir, runStage, makeClip, hasFfmpeg, ff } from './helpers.mjs';
import { clipKey, spokenForm } from '../../tts.mjs';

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

  test('a script in step with its trace gets past the check, to the preflight', () => {
    const r = build(copy());
    assert.doesNotMatch(r.out, /out of step/);
    assert.match(r.out, /--- one preflight: node driver\.mjs .*grammar-tour-trace\.demo --preflight/);
  });

  test('a part whose profile is not ready stops the build before anything records', () => {
    // the copy has no target for the script, so its preflight fails
    const r = build(copy());
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /part "one": the recording profile is not ready \(above\)\. Nothing was recorded/);
    assert.doesNotMatch(r.out, /part 1\/1|one record:/, 'no part started');
  });

  test('a later part that closes a popup after its first line is warned about before anything records', () => {
    const c = copy();
    fs.writeFileSync(path.join(c.root, 'scripts', 'second.demo'), [
      'name: second', '', 'selectors:', '  pop = css #pop', '  ready = css #ready', '',
      'beat One', '  wait @ready within 5s', '  say "Welcome back."', '  if @pop appears within 2s', '    click @pop', '  end', '  hold 1s', '',
    ].join('\n'));
    fs.writeFileSync(c.manifest, JSON.stringify({ name: 'stale', parts: [
      { name: 'one', script: 'scripts/grammar-tour-trace.demo' },
      { name: 'two', script: 'scripts/second.demo' },
    ] }));
    const r = spawnSync(process.execPath, ['build.mjs', c.manifest, '--no-gate', '--no-record'], {
      cwd: c.pipe, encoding: 'utf8', timeout: 120000, env: { ...process.env, DEMO_OUT: path.join(c.root, 'out') },
    });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    assert.match(out, /warning: part "two" closes a popup \(the guard on line 10 of scripts\/second\.demo\) after its first line \(line 9\)/);
    assert.doesNotMatch(out, /part "one" closes a popup/, 'the first part starts at its beginning');
    // part one fails (nothing was recorded for it to assemble) and part two
    // never starts, yet the warning about part two is there: it came first
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(out, /part 2\/2/);
  });

  test('a part\'s account checks must be well formed, and reach the preflight', () => {
    const c = copy();
    const write = (preflight) => fs.writeFileSync(c.manifest, JSON.stringify({ name: 'stale', parts: [{ name: 'one', script: 'scripts/grammar-tour-trace.demo', preflight }] }));
    write([{ open: '/settings', warn: 'no selector' }]);
    let r = build(c);
    assert.equal(r.code, 1);
    assert.match(r.out, /part "one": preflight\[0\] needs one of "absent" or "present"/);
    assert.doesNotMatch(r.out, /--- one preflight/, 'refused before anything ran');
    write([{ open: '/settings', absent: '#agentOn', warn: 'an AI agent is on' }]);
    r = build(c);
    assert.match(r.out, /--- one preflight: node driver\.mjs .* --preflight --checks \[\{"open":"\/settings","absent":"#agentOn","warn":"an AI agent is on"\}\]/);
  });

  test('--no-record skips the preflight', () => {
    const c = copy();
    const r = spawnSync(process.execPath, ['build.mjs', c.manifest, '--no-gate', '--no-record'], {
      cwd: c.pipe, encoding: 'utf8', timeout: 120000, env: { ...process.env, DEMO_OUT: path.join(c.root, 'out') },
    });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    assert.doesNotMatch(out, /preflight/);
    assert.match(out, /part 1\/1: one/);
  });
});

describe('author.mjs --check sizes pauses against the measured lines', { skip: !hasFfmpeg && 'ffmpeg not installed' }, () => {
  test('a line longer than the time before the next warns; one that fits does not', () => {
    const dir = tempDir('pauses');
    const cache = path.join(dir, 'tts');
    fs.mkdirSync(cache);
    const voice = { name: 'elevenlabs', voice: 'test-voice' };
    const seed = (text, seconds) => ff(['-f', 'lavfi', '-i', `sine=f=300:d=${seconds}`, '-c:a', 'libmp3lame', '-q:a', '4',
      path.join(cache, `${clipKey(voice, spokenForm(text))}.mp3`)]);
    // the committed example: 5.8s of holds and a hover between these two lines
    seed('This is the sample app: one heading and one line of text.', 7);
    seed('A hover points at something without zooming in.', 2); // 4.4s before the next: fits
    const r = runStage('author.mjs', ['--check'], { ELEVENLABS_API_KEY: 'test-key', DEMO_TTS: 'elevenlabs', DEMO_TTS_VOICE: 'test-voice', TTS_CACHE_DIR: cache });
    assert.equal(r.code, 0, r.out); // a warning, not a failure
    assert.match(r.out, /scripts\/grammar-tour-trace\.demo: the say on line 40 starts 1\.\d\ds before the line 34 one ends/);
    assert.doesNotMatch(r.out, /line 43 starts|line 40 one ends/);
    fs.rmSync(dir, { recursive: true, force: true });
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

describe('qa.mjs names a popup check that waited in silence', { skip: !hasFfmpeg && 'ffmpeg not installed' }, () => {
  test('a check that waited its whole timeout with nothing said is a guard warning; a fired one is not', () => {
    const dir = tempDir('qa-guard');
    const video = makeClip(path.join(dir, 'final.mp4'), { color: 'blue', size: '640x360', seconds: 8 });
    const cues = path.join(dir, 'raw.mp4.narration.json');
    fs.writeFileSync(cues, JSON.stringify([{ atMs: 200, text: 'Hi.' }]));
    fs.writeFileSync(path.join(dir, 'raw.mp4.guards.json'), JSON.stringify([
      { atMs: 1000, endMs: 6000, waitedMs: 5000, timeoutMs: 5000, fired: false, spec: '#survey' },
      { atMs: 6500, endMs: 7500, waitedMs: 1000, timeoutMs: 5000, fired: true, spec: '#cookies' },
    ]));
    runStage('qa.mjs', ['--video', video, '--cues', cues, '--frames', path.join(dir, 'qa'), '--no-frames'], { DEMO_OUT: path.join(dir, 'out') });
    const report = JSON.parse(fs.readFileSync(path.join(dir, 'qa', 'qa.json'), 'utf8'));
    const guards = report.findings.filter((f) => f.check === 'guard');
    assert.equal(guards.length, 1, JSON.stringify(report.findings.map((f) => f.check)));
    assert.equal(guards[0].level, 'WARN');
    assert.equal(guards[0].atS, 1);
    assert.match(guards[0].message, /popup check for #survey waited its whole 5s.*5\.0s of it with nothing said/);
    fs.rmSync(dir, { recursive: true, force: true });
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
