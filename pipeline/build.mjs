// Build a whole video from its manifest: record and render every part, gate
// each on qa.mjs, join them, gate the result.
//
//   node build.mjs ../videos/<name>.json [--only <part>] [--no-record] [--no-gate]
//                                         [--join-only] [--resume]
//
//   --only <part>   rebuild just that part (others are reused from their folders)
//   --no-record     re-render from the frames already recorded (no Chrome)
//   --no-gate       keep going when qa.mjs fails (the failures are still reported)
//   --join-only     skip the parts, just re-join and re-check
//   --resume        skip every step that already finished with the same inputs
//                   and whose files are as it left them (after an interrupted or
//                   failed build); the rest run as usual
//
// Every build keeps a journal, out/<name>/run.json (runlog.mjs), and holds
// out/<name>/run.lock while it runs, so two builds of one video cannot overlap.
// After each step the journal is mirrored to the shared memory store
// (memory.mjs run sync), so anyone can see what is running or was interrupted.
// Settings read from .env are not part of a step's inputs: after changing one,
// build without --resume.
//
// Manifest (videos/<name>.json):
//   {
//     "name": "my-video",
//     "output": "out/my-video.mp4",          // relative to the repo root
//     "env": { "ZOOM_DEPTH": "2", "AUTO_SPEED": "10" },   // for every stage
//     "crossfadeS": 0.75,                    // between parts
//     "leadS": 0.6, "tailS": 1.6,            // silence kept around a join
//     "music": { "style": "tech" },          // optional bed under the joined video (music.mjs)
//     "parts": [
//       { "name": "admin", "script": "scripts/x-admin.demo",
//         "before": "what must be true before this take (printed)",
//         "inserts": [ ... ] },                // optional stills after a card (inserts.mjs)
//       { "name": "how", "explainer": "explainers/x",   // an explainer part: no recording
//         "intro": "Headline | Subhead",                // optional cards, as in a script
//         "outro": "Thanks for watching | ... | help@example.com" },
//       ...
//     ]
//   }
//
// An explainer part checks that explainers/x/script.md and explainer.json are
// what its storyboard.json generates (explainer-author.mjs --check), voices
// explainers/x/script.md (voiceover.mjs), renders
// explainers/x/explainer.json on that timing with the layout gate and review
// stills (explainer.mjs), adds its cards (cards.mjs) and is gated by qa.mjs like
// any other part, then joins with the rest.
//
// Parts record in the listed order, each into out/<name>/<part>/ (DEMO_OUT), so
// no take overwrites another's stage files. A part's target, profile, intro and
// outro come from its script as usual. Joins are trimmed by measurement, not by
// hand: a part keeps `tailS` of silence after its last word and the next keeps
// `leadS` before its first.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_OUT } from './paths.mjs';
import { staleSources, recordVideo, qaCounts } from './memory.mjs';
import { INSERTED } from './inserts.mjs';
import { openJournal, waitForMemory } from './runlog.mjs';
import { scriptProblems } from './author.mjs';
import { preflightCheckErrors } from './target.mjs';
import { parseScript, guardsAfterFirstLine } from './script.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE =
  process.env.FFPROBE ||
  (process.env.FFMPEG
    ? path.join(path.dirname(process.env.FFMPEG), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
    : 'ffprobe');

// ---- args ----
const argv = process.argv.slice(2);
// --out <dir>: an out-of-tree build. Everything it writes goes under <dir> (the
// build folder <dir>/<name>/, the output <dir>/<output file name>, the music bed),
// and it records nothing in memory/ or the shared store: what a test, or a
// trial build that must not count, needs. Inputs are read as usual.
const opt = { record: true, gate: true, joinOnly: false, only: null, resume: false, out: null };
let building = false; // set once parts start: from then on fail() records the video's state
let manifestArg = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--only') opt.only = argv[++i];
  else if (a === '--no-record') opt.record = false;
  else if (a === '--no-gate') opt.gate = false;
  else if (a === '--join-only') opt.joinOnly = true;
  else if (a === '--resume') opt.resume = true;
  else if (a === '--out') opt.out = path.resolve(argv[++i] ?? '');
  else if (!manifestArg) manifestArg = a;
  else fail(`unexpected argument ${a}`);
}
if (!manifestArg) fail('usage: node build.mjs ../videos/<name>.json [--only <part>] [--no-record] [--no-gate] [--join-only] [--resume] [--out <dir>]');

const manifestPath = path.resolve(manifestArg);
const M = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
for (const k of ['name', 'parts']) if (!M[k]) fail(`manifest needs "${k}"`);
if (!M.parts.length) fail('manifest has no parts');
if (opt.only && !M.parts.some((p) => p.name === opt.only)) fail(`no part named "${opt.only}"`);

const BUILD = path.join(opt.out ?? DEFAULT_OUT, M.name);
const OUTPUT = opt.out
  ? path.join(opt.out, path.basename(M.output ?? `${M.name}.mp4`))
  : path.resolve(ROOT, M.output ?? `out/${M.name}.mp4`);
const XF = M.crossfadeS ?? 0.75;
const LEAD = M.leadS ?? 0.6;
const TAIL = M.tailS ?? 1.6;

let journal = null; // the run journal, once the build holds its lock

function fail(msg, outcome = 'failed') {
  console.error(`build: ${msg}`);
  if (building) recordState({ outcome, message: msg });
  if (journal) {
    journal.end(outcome);
    mirrorRun();
    if (building) console.error(`build: the finished steps are kept; rerun with --resume to continue from the first that did not finish`);
  }
  process.exit(1);
}

// the journal -> the shared memory store (quiet when none is configured)
function mirrorRun() {
  if (opt.out) return; // an out-of-tree build is not shared
  spawnSync(process.execPath, ['memory.mjs', 'run', 'sync', M.name], { cwd: HERE, stdio: 'inherit', timeout: 60000 });
}

// one step through the journal: skipped on --resume when it already finished
// with the same inputs and its files are intact; otherwise run and recorded.
// watch = where its files land; after = the step whose outputs it builds on
// `before` runs only when the step really runs (not when --resume skips it)
function step(key, label, args, env, { watch, after = null, files = [], before = null }) {
  const inputsHash = journal.inputsOf({ args, env, files: [...files, ...args.filter((a) => path.isAbsolute(a))], after });
  if (opt.resume && journal.canSkip(key, inputsHash)) {
    console.log(`\n--- ${label}: finished in an earlier run with the same inputs, skipped`);
    journal.skip(key);
    return 0;
  }
  before?.();
  journal.start(key, { label, inputsHash, watch });
  const code = run(label, args, env);
  journal.finish(key, { ok: code === 0, error: code === 0 ? undefined : `exit code ${code}` });
  mirrorRun();
  return code;
}

// ---- video state: every way a build ends is recorded in memory/ and the shared store ----
// (memory/features/<app>/<name>.state.json; the video page's status is generated from it)
function partCounts() {
  return M.parts.map((p) => ({ part: p.name, ...(qaCounts(path.join(BUILD, p.name, 'qa', 'qa.json')) ?? { qa: 'not run' }) }));
}
function recordState(event) {
  if (opt.out) return; // an out-of-tree build records no video state
  try {
    const scope = opt.only ? `part ${opt.only}${opt.record ? '' : ', no record'}` : opt.joinOnly ? 'join only' : opt.record ? undefined : 'no record';
    recordVideo(M.name, { type: 'build', scope, parts: partCounts(), ...event });
    spawnSync(process.execPath, ['memory.mjs', 'video', 'sync', M.name], { cwd: HERE, stdio: 'inherit', timeout: 120000 });
  } catch (e) {
    console.warn(`memory: video state not recorded: ${e.message}`);
  }
}

function run(label, args, env) {
  console.log(`\n--- ${label}: node ${args.join(' ')}`);
  const r = spawnSync(process.execPath, args, { cwd: HERE, stdio: 'inherit', env: { ...process.env, ...env } });
  return r.status ?? 1;
}

const probeS = (f) => Number(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());

// speech spans of a file, from silencedetect
function speech(file) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'silencedetect=n=-40dB:d=0.4', '-f', 'null', '-'], { encoding: 'utf8' });
  const total = probeS(file);
  const quiet = [];
  let s = null;
  for (const line of (r.stderr ?? '').split('\n')) {
    const a = /silence_start: (-?[\d.]+)/.exec(line);
    if (a) s = Math.max(0, Number(a[1]));
    const b = /silence_end: ([\d.]+)/.exec(line);
    if (b) { quiet.push([s ?? 0, Number(b[1])]); s = null; }
  }
  if (s != null) quiet.push([s, total]);
  const firstQuiet = quiet[0];
  const lastQuiet = quiet[quiet.length - 1];
  const first = firstQuiet && firstQuiet[0] <= 0.05 ? firstQuiet[1] : 0;
  const last = lastQuiet && lastQuiet[1] >= total - 0.05 ? lastQuiet[0] : total;
  return { first, last, total };
}

// ---- memory: warn when an app's online feature source has not been synced lately ----
for (const s of staleSources()) {
  console.warn(`memory: ${s.app} features ${s.lastSyncAt ? `last synced ${s.lastSyncAt}` : 'never synced'} - run the memory agent to pick up changes`);
}

// ---- the scripts this build records must match their traces ----
// A trace edited after its script was generated (new intro or outro, a changed
// step) would otherwise render the old script: cards read the script, not the
// trace. Checked here, before anything is recorded or rendered.
if (!opt.joinOnly) {
  const own = M.parts.filter((p) => p.script && (!opt.only || opt.only === p.name)).map((p) => p.script);
  const { problems } = own.length ? scriptProblems({ only: own }) : { problems: [] };
  if (problems.length) {
    fail(`${problems.length} script(s) out of step with their trace:\n${problems.map((p) => `  - ${p}`).join('\n')}\n` +
      'Regenerate: cd pipeline && node author.mjs ../scenarios/<name>.trace.json');
  }
}

// ---- a part's account checks must be well formed before anything runs ----
for (const part of M.parts) {
  const errs = preflightCheckErrors(part.preflight);
  if (errs.length) fail(`part "${part.name}": ${errs.join('; ')}`);
}

// ---- popups the join would show ----
// The join starts every part after the first just before its first spoken
// line, so a popup it closes after that line has started is in the joined
// video. Warned before anything records (the popup may not appear in every
// take), so the guard can move before the line first.
for (const [i, part] of M.parts.entries()) {
  if (i === 0 || !part.script) continue;
  try {
    const { steps } = parseScript(fs.readFileSync(path.resolve(ROOT, part.script), 'utf8'), { file: part.script });
    for (const g of guardsAfterFirstLine(steps)) {
      console.warn(`build: warning: part "${part.name}" closes a popup (the guard on line ${g.guard} of ${part.script}) after its first line (line ${g.say}) starts, and the join keeps that part from just before the line: if the popup appeared, its close is in the video. Move the guard before the line.`);
    }
  } catch {
    // an unreadable script failed its own step already
  }
}

// ---- the run journal: one build of a video at a time; an earlier build that
// was cut off is marked interrupted ----
journal = openJournal(BUILD, { video: M.name, options: { ...opt } });
try {
  const { interrupted } = journal.lock();
  if (interrupted.length) {
    console.warn(`build: the last build of ${M.name} was interrupted during ${interrupted.join(', ')}` +
      (opt.resume ? '; resuming from the first step that did not finish' : '; rerun with --resume to skip the steps that finished'));
  }
} catch (e) {
  const msg = e.message;
  journal = null; // not ours: leave the other build's journal and lock alone
  fail(msg);
}
process.on('SIGINT', () => {
  console.error('\nbuild: interrupted; rerun with --resume to continue from the step that did not finish');
  journal.interrupt();
  mirrorRun();
  process.exit(130);
});
process.on('exit', () => journal?.release());

// ---- preflight: every profile that will record is signed in ----
// A signed-out profile, or one bouncing through single sign-on, fails a take at
// its first wait or with net::ERR_ABORTED, often after an earlier part has
// already recorded. Every part that records is checked first (driver.mjs
// --preflight: opens its start page, no take), so the build stops before any
// recording, with how to sign the profile in. A take --resume will skip is not
// checked.
if (opt.record && !opt.joinOnly) {
  for (const part of M.parts) {
    if (!part.script || (opt.only && opt.only !== part.name)) continue;
    const dir = path.join(BUILD, part.name);
    const env = { ...(M.env ?? {}), DEMO_OUT: dir };
    const args = ['driver.mjs', path.resolve(ROOT, part.script)];
    // the record step's inputs, worked out as step() does
    if (opt.resume && journal.canSkip(`${part.name}/record`, journal.inputsOf({ args, env, files: args.filter((a) => path.isAbsolute(a)) }))) continue;
    fs.mkdirSync(dir, { recursive: true });
    // the part's account checks (an AI agent on the inbox, an auto-reply) ride along
    const accountChecks = part.preflight?.length ? ['--checks', JSON.stringify(part.preflight)] : [];
    if (run(`${part.name} preflight`, [...args, '--preflight', ...accountChecks], env) !== 0) {
      fail(`part "${part.name}": the recording profile is not ready (above). Nothing was recorded; sign it in and build again`);
    }
  }
}

// ---- parts ----
building = true;
const results = [];
for (const [i, part] of M.parts.entries()) {
  const dir = path.join(BUILD, part.name);
  const deliverable = path.join(dir, part.inserts?.length ? INSERTED : 'final-narrated-tight-carded.mp4');
  const fallback = path.join(dir, part.explainer ? 'explainer.mp4' : 'final-narrated-tight.mp4');
  const skip = opt.joinOnly || (opt.only && opt.only !== part.name);

  if (!skip && part.explainer) {
    if (part.script || part.inserts?.length) fail(`part "${part.name}": an explainer part has no script or inserts`);
    const src = path.resolve(ROOT, part.explainer);
    for (const f of ['storyboard.json', 'script.md', 'explainer.json']) if (!fs.existsSync(path.join(src, f))) fail(`part "${part.name}": no ${path.relative(ROOT, path.join(src, f))} (explainers are generated: node explainer-author.mjs <storyboard.json>)`);
    fs.mkdirSync(dir, { recursive: true });
    const env = { ...(M.env ?? {}), DEMO_OUT: dir };
    const voice = path.join(dir, 'voice');
    console.log(`\n===== part ${i + 1}/${M.parts.length}: ${part.name} (explainer ${part.explainer}) -> ${path.relative(ROOT, dir)}`);
    const cards = [...(part.intro ? ['--intro', part.intro] : []), ...(part.outro ? ['--outro', part.outro] : [])];
    const steps = [
      // the script and shots must be what the storyboard generates, from the current flow
      ['provenance', ['explainer-author.mjs', '--check', path.join(src, 'storyboard.json')]],
      ['voiceover', ['voiceover.mjs', path.join(src, 'script.md'), '-o', voice]],
      ['explainer', ['explainer.mjs', path.join(src, 'explainer.json'), '--timing', path.join(voice, 'timing.json'),
        '--audio', path.join(voice, 'narration.m4a'), '-o', path.join(dir, 'explainer.mp4'),
        // not in qa/: qa.mjs clears that folder before it writes its own stills
        '--check', path.join(dir, 'layout.json'), '--stills', path.join(dir, 'stills')]],
      ...(cards.length ? [['cards', ['cards.mjs', path.join(dir, 'explainer.mp4'), '-o', deliverable, '--no-sections', ...cards]]] : []),
    ];
    if (!cards.length && fs.existsSync(deliverable)) fs.rmSync(deliverable); // no cards now: an old carded file must not win
    let after = null;
    for (const [label, args] of steps) {
      const key = `${part.name}/${label}`;
      if (step(key, `${part.name} ${label}`, args, env, { watch: [dir], after }) !== 0) fail(`part "${part.name}": ${label} failed — fix it and rerun with --only ${part.name} (or --resume)`);
      after = key;
    }
    const file = cards.length ? deliverable : fallback;
    const qa = step(`${part.name}/qa`, `${part.name} qa`, ['qa.mjs', '--video', file, '--cues', 'none', '--frames', path.join(dir, 'qa')], env, { watch: [path.join(dir, 'qa')], after });
    if (qa !== 0 && opt.gate) {
      fail(`part "${part.name}" failed the quality gate. Report: ${path.relative(ROOT, path.join(dir, 'qa', 'qa.json'))}. ` +
        'Fix the script or the shots and rerun with --only ' + part.name, 'qa-fail');
    }
  } else if (!skip) {
    if (!part.script) fail(`part "${part.name}" has no script`);
    const script = path.resolve(ROOT, part.script);
    fs.mkdirSync(dir, { recursive: true });
    const env = { ...(M.env ?? {}), DEMO_OUT: dir };

    console.log(`\n===== part ${i + 1}/${M.parts.length}: ${part.name} (${part.script}) -> ${path.relative(ROOT, dir)}`);
    if (part.before) console.log(`before this take: ${part.before}`);

    const steps = [
      ...(opt.record ? [['record', ['driver.mjs', script]]] : []),
      ['assemble', ['assemble.mjs']],
      ['project', ['project.mjs']],
      ['compose', ['compose.mjs']],
      ['narrate', ['narrate.mjs']],
      ['tighten', ['tighten.mjs']],
      ['cards', ['cards.mjs', '--script', script]],
      ...(part.inserts?.length ? [['inserts', ['inserts.mjs', '--spec', JSON.stringify(part.inserts)]]] : []),
    ];
    // a take recorded against the live app cannot resume halfway: an unfinished
    // record step runs again from the start
    let after = null;
    for (const [label, args] of steps) {
      const key = `${part.name}/${label}`;
      // compose is the render the system kills when memory runs short
      const before = label === 'compose' ? () => waitForMemory() : null;
      // a changed patch spec changes the assembled frames: --resume must see it
      const files = label === 'assemble' && env.FRAME_PATCHES ? [path.resolve(ROOT, env.FRAME_PATCHES)] : [];
      if (step(key, `${part.name} ${label}`, args, env, { watch: [dir], after, before, files }) !== 0) fail(`part "${part.name}": ${label} failed — fix it and rerun with --only ${part.name}${label === 'record' ? '' : ' --no-record'} (or --resume)`);
      after = key;
    }
    const qa = step(`${part.name}/qa`, `${part.name} qa`, ['qa.mjs', '--frames', path.join(dir, 'qa')], env, { watch: [path.join(dir, 'qa')], after });
    if (qa !== 0 && opt.gate) {
      fail(`part "${part.name}" failed the quality gate. Report: ${path.relative(ROOT, path.join(dir, 'qa', 'qa.json'))}. ` +
        'Fix the trace, regenerate the script, and rerun with --only ' + part.name, 'qa-fail');
    }
  }

  const file = fs.existsSync(deliverable) ? deliverable : fs.existsSync(fallback) ? fallback : null;
  if (!file) fail(`part "${part.name}" has no rendered video in ${path.relative(ROOT, dir)} — build it first`);
  const qaReport = path.join(dir, 'qa', 'qa.json');
  results.push({
    part: part.name,
    file,
    qa: fs.existsSync(qaReport) ? JSON.parse(fs.readFileSync(qaReport, 'utf8')).verdict : 'not run',
    introS: i === 0 && fs.existsSync(path.join(dir, 'cards', 'intro.mp4')) ? probeS(path.join(dir, 'cards', 'intro.mp4')) : 0,
    outroS: i === M.parts.length - 1 && fs.existsSync(path.join(dir, 'cards', 'outro.mp4')) ? probeS(path.join(dir, 'cards', 'outro.mp4')) : 0,
  });
}

// ---- join ----
// trim each part's silence at the joins, by measurement
for (const [i, r] of results.entries()) {
  const s = speech(r.file);
  r.startS = i === 0 ? 0 : Math.max(0, s.first - LEAD);
  r.endS = i === results.length - 1 ? s.total : Math.min(s.total, s.last + TAIL);
  r.lenS = r.endS - r.startS;
  if (r.lenS <= XF * 2) fail(`part "${r.part}" is too short to join after trimming (${r.lenS.toFixed(2)}s)`);
}

fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
const inputs = results.flatMap((r) => ['-ss', r.startS.toFixed(3), '-t', r.lenS.toFixed(3), '-i', r.file]);
let filter = results.map((_, i) => `[${i}:v]setpts=PTS-STARTPTS[v${i}];[${i}:a]asetpts=PTS-STARTPTS[a${i}]`).join(';');
let vLast = 'v0';
let aLast = 'a0';
let offset = 0;
for (let i = 1; i < results.length; i++) {
  offset += results[i - 1].lenS - XF;
  filter += `;[${vLast}][v${i}]xfade=transition=fade:duration=${XF}:offset=${offset.toFixed(3)}[vx${i}]`;
  filter += `;[${aLast}][a${i}]acrossfade=d=${XF}[ax${i}]`;
  vLast = `vx${i}`;
  aLast = `ax${i}`;
}
filter += `;[${vLast}]format=yuv420p[v]`;

console.log(`\n===== join ${results.length} part(s) -> ${path.relative(ROOT, OUTPUT)}`);
for (const r of results) console.log(`  ${r.part.padEnd(12)} ${r.startS.toFixed(2)}s .. ${r.endS.toFixed(2)}s  (qa: ${r.qa})`);
const joinArgs = ['-y', '-v', 'error', ...inputs, '-filter_complex', filter,
  '-map', '[v]', '-map', `[${aLast}]`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-r', '60',
  '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', OUTPUT];
const joinHash = journal.inputsOf({ args: joinArgs, files: results.map((r) => r.file) });
// music.mjs mixes into the output in place, so music that must run again needs
// a fresh join under it (or the old bed would be mixed twice)
const musicArgs = M.music ? ['music.mjs', '--video', OUTPUT, '--spec', JSON.stringify(M.music)] : null;
const musicKeeps = !musicArgs || journal.canSkip('music', journal.inputsOf({ args: musicArgs, env: M.env ?? {}, after: 'join' }));
if (opt.resume && musicKeeps && journal.canSkip('join', joinHash)) {
  console.log('--- join: finished in an earlier run with the same parts, skipped');
  journal.skip('join');
} else {
  journal.start('join', { label: 'join', inputsHash: joinHash, watch: [{ files: [OUTPUT] }] });
  const j = spawnSync(FFMPEG, joinArgs, { stdio: 'inherit' });
  journal.finish('join', { ok: j.status === 0, error: j.status === 0 ? undefined : `ffmpeg exit code ${j.status}` });
  mirrorRun();
  if (j.status !== 0) fail('ffmpeg join failed');
}

// ---- background music under the joined video (optional) ----
if (musicArgs) {
  const bed = path.join(path.dirname(OUTPUT), 'music', `${path.basename(OUTPUT, '.mp4')}.bed.wav`);
  if (step('music', 'music', musicArgs, M.env ?? {}, { watch: [{ files: [OUTPUT, bed] }], after: 'join' }) !== 0) fail('music failed');
}

// ---- gate the joined video ----
const joinedQa = path.join(BUILD, 'qa-joined');
const q = step('joined-qa', 'joined qa', ['qa.mjs', '--video', OUTPUT, '--cues', 'none',
  '--intro-s', String(results[0].introS), '--outro-s', String(results[results.length - 1].outroS),
  '--frames', joinedQa], {}, { watch: [joinedQa], after: musicArgs ? 'music' : 'join' });

const report = {
  name: M.name,
  output: OUTPUT,
  builtAt: new Date().toISOString(),
  // startS..endS: what was kept of each part, on its own clock; atS: where it
  // starts in the joined video (each join crossfades by crossfadeS)
  crossfadeS: XF,
  parts: results.map(({ part, file, qa, startS, endS }, i) => ({ part, file, qa, startS, endS, atS: results.slice(0, i).reduce((t, r) => t + r.lenS - XF, 0) })),
  joinedQa: q === 0 ? 'PASS' : 'FAIL',
};
fs.writeFileSync(path.join(BUILD, 'build.json'), JSON.stringify(report, null, 2) + '\n');

const durationS = probeS(OUTPUT);
recordState({
  outcome: q === 0 ? 'built' : 'qa-fail',
  output: path.relative(ROOT, OUTPUT).split(path.sep).join('/'),
  durationS,
  joinedQa: report.joinedQa,
  joined: qaCounts(path.join(joinedQa, 'qa.json')),
  message: q === 0 ? undefined : 'the joined video failed the quality gate',
});
journal.end(q === 0 ? 'built' : 'qa-fail');
mirrorRun();
console.log(`\n${report.joinedQa === 'PASS' ? 'BUILT' : 'BUILT, BUT FAILED QA'}: ${path.relative(ROOT, OUTPUT)}  (${durationS.toFixed(1)}s)`);
console.log('Next: the video-qa agent for the visual review of each part and the join.');
process.exit(q === 0 || !opt.gate ? 0 : 1);
