// Trace -> DSL. Turns an observed walk of the app into a .demo script and its
// selector sidecar.
//
//   node author.mjs ../scenarios/<name>.trace.json [-o ../scripts/<name>.demo]
//
// Traces live in scenarios/; the .flow they came from lives in input/. Both are
// authored, both belong in review. The .demo and its selector sidecar are generated into
// scripts/ and can be deleted and rebuilt from the trace at any time.
//
// WHERE A TRACE COMES FROM
//
// You describe the flow in plain English. Claude drives the real app through
// the Chrome extension, actually performing it, and writes down what it did:
// which element each step touched, the selector that element answers to, and —
// the part that matters — HOW LONG each wait really took. That file is the
// trace. This turns it into the DSL the pipeline executes.
//
// WHY THE TIMINGS ARE THE POINT
//
// Everything else here is transcription; the timings are the reason this is
// code rather than a prompt. A `.demo` written by hand has to guess how long
// the app will take, and a guess that is wrong in the slow direction is not a
// small error: narration stops, the screen keeps moving, and the video goes
// silent for the difference. tighten.mjs cannot recover it either, because a
// streaming answer is not a frozen screen — dead air it can remove has to be
// frozen AND silent.
//
// That is not hypothetical. Both scripts in this repo were written with
// `hold 7s` against generation that measured 36.6s in one run and 43s in the
// next, and both produced double-digit silences that had to be found and fixed
// afterwards. So the generator sizes the narration budget from the observed
// wait, and when narration cannot reasonably cover it, says so and emits the
// SPEEDS_MS range to fast-forward the remainder at assemble time.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseScript, selectorsSidecarPath, silentGuardsInScript } from './script.mjs';
import { loadTarget, scriptRealValues } from './target.mjs';
import { cachedLineSeconds } from './tts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Speech rate for budgeting. 15.5 came from dividing text length by the gap
// between cues, which silently included the pause AFTER each line — so it ran
// fast and the budgeter under-estimated every clip. Back-solved from three real
// overlap warnings on the mcp take, the true rate is 12.0-13.7 chars/sec.
//
// Deliberately set at the slow end: over-estimating a line only places one
// fewer line in a wait, while under-estimating makes two lines talk over each
// other, which narrate.mjs can warn about but not fix.
export const CHARS_PER_SEC = 12.5;
export const speechMs = (text) => Math.round((String(text).length / CHARS_PER_SEC) * 1000);

// A line needs a beat of air after it before the next one starts, or narrate.mjs
// warns that they overlap.
const LINE_GAP_MS = 900;

// Past this, stop adding narration and fast-forward the picture instead. Wall
// to wall talking over a 40s wait reads worse than a visible fast-forward, and
// it overlaps itself on a day the app answers quickly.
const NARRATION_CEILING_MS = 22000;

const q = (s) => `"${String(s).replace(/"/g, "'")}"`;

function fail(msg) {
  console.error(`author: ${msg}`);
  process.exit(1);
}

// ---- narration budgeting ----
// Given a wait that was observed to take `waitMs` and a pool of lines the
// author wants said over it, work out how many actually fit and what to do
// with whatever is left.
export function budget(waitMs, lines) {
  const placed = [];
  let cursor = 0;

  for (const line of lines) {
    const dur = speechMs(line);
    if (cursor + dur > Math.min(waitMs, NARRATION_CEILING_MS)) break;
    placed.push({ text: line, atMs: cursor, durMs: dur });
    cursor += dur + LINE_GAP_MS;
  }

  const coveredMs = placed.length ? placed.at(-1).atMs + placed.at(-1).durMs : 0;
  const uncoveredMs = Math.max(0, waitMs - coveredMs);

  return {
    placed,
    coveredMs,
    uncoveredMs,
    unused: lines.slice(placed.length),
    // Only worth a seam if it saves something noticeable.
    speedRange: uncoveredMs > 6000 ? [coveredMs + 1500, waitMs - 1500] : null,
  };
}

// ---- emit ----
export function demoFromTrace(trace) {
  if (!trace || !Array.isArray(trace.beats)) fail('trace needs a `beats` array');

  // name -> { intent, spec, evidence }, defined once and referenced by name
  const table = trace.selectors ?? {};
  for (const [name, entry] of Object.entries(table)) {
    if (name.startsWith('//')) continue;
    if (!entry?.intent) fail(`selector "${name}" in the trace's \`selectors\` table needs an intent`);
  }

  const notes = [];
  const selectors = new Map(); // name -> intent
  const resolutions = {}; // intent -> {spec, evidence}
  const speedRanges = [];
  let clock = 0; // ms into the take, for SPEEDS_MS ranges
  // the flow's own time (a `say` takes none of it) and the line still speaking
  let act = 0;
  let speaking = null;

  const out = [];
  const head = [];

  head.push(`# ${trace.description ?? trace.name ?? 'Generated demo'}`);
  head.push('#');
  head.push('# Generated by pipeline/author.mjs from an observed walk of the app.');
  head.push('# Holds and narration are sized from what the app ACTUALLY did, not');
  head.push('# from a guess — see the measured comments against each wait.');
  if (trace.observedAt) head.push(`# Observed: ${trace.observedAt}`);
  head.push('#');
  head.push('# Do not edit: change the trace and re-run the author. `node author.mjs');
  head.push('# --check` (pre-commit and CI) fails while this file and its trace disagree.');

  // Hazards the walk found that the DSL cannot express yet. Better in the file
  // than in a chat log nobody re-reads.
  for (const w of trace.warnings ?? []) {
    head.push('#');
    for (const line of String(w).split('\n')) head.push(`# ${line}`);
  }

  const body = [];


  // ---- beats ----
  const beatLines = [];

  for (const beat of trace.beats) {
    beatLines.push('');
    beatLines.push(`beat ${beat.title}`);
    // a section card announcing the beat, shown by cards.mjs before its first line
    if (beat.card) beatLines.push(`  card ${q(beat.card)}`);

    const ref = (step) => {
      // A step may name a selector defined once in the trace's top-level
      // `selectors` table instead of repeating intent/spec/evidence; fields on
      // the step itself win.
      const entry = step.name ? table[step.name] : null;
      const s = entry ? { ...entry, ...step } : step;
      if (!s.intent) {
        if (step.name) fail(`step "${step.op}" in beat "${beat.title}" names selector "${step.name}", which has no intent - add it to the trace's \`selectors\` table`);
        return null;
      }
      const name = s.name ?? `sel${selectors.size + 1}`;
      if (!selectors.has(name)) selectors.set(name, s.intent);
      if (s.spec) resolutions[s.intent] = { spec: s.spec, evidence: s.evidence ?? 'observed live' };
      return `@${name}`;
    };

    const emitOne = (step) => {
      switch (step.op) {
        case 'say':
          beatLines.push(`  say ${q(step.text)}`);
          clock += speechMs(step.text);
          break;

        case 'hold':
          beatLines.push(`  hold ${(step.ms / 1000).toFixed(step.ms % 1000 ? 1 : 0)}s`);
          clock += step.ms;
          break;

        case 'wait':
          beatLines.push(
            `  wait ${ref(step)} within ${Math.max(10, Math.ceil((step.observedMs ?? 5000) * 3 / 1000))}s`,
          );
          clock += step.observedMs ?? 0;
          break;

        case 'type':
          // A secret is named, never written: the value comes from the target at
          // record time, so the trace and the .demo stay safe to commit.
          // `cps` on the step sets the typing pace (a long request typed fast
          // instead of 20s of silence at the human pace)
          {
            const pace = step.cps != null ? ` at ${step.cps} chars/s` : '';
            if (step.secret) {
              beatLines.push(`  type secret ${step.secret} into ${ref(step)}${pace}`);
              clock += 1500;
            } else if (step.atCaret) {
              // types where the previous click left the caret (a new line in a
              // long editor): no field, so nothing is clicked or cleared
              if (step.name || step.spec) fail(`a type step with "atCaret" in beat "${beat.title}" types at the caret; drop its selector and click the place first`);
              beatLines.push(`  type ${q(step.text)}${pace}`);
              clock += Math.round((String(step.text).length * 1000) / (step.cps ?? 7));
            } else {
              beatLines.push(`  type ${q(step.text)} into ${ref(step)}${pace}`);
              clock += step.cps != null
                ? Math.round((String(step.text).length * 1000) / step.cps)
                : Math.max(1000, String(step.text).length * 30);
            }
          }
          break;

        case 'open':
          beatLines.push(`  open ${step.url}`);
          clock += step.observedMs ?? 3000;
          break;

        case 'scroll':
          beatLines.push(`  scroll ${step.direction ?? 'down'} ${step.px ?? 300}`);
          clock += 600;
          break;

        case 'press':
          beatLines.push(`  press ${step.key}`);
          break;

        case 'click':
        case 'hover':
        case 'park':
        case 'zoom':
          beatLines.push(`  ${step.op} ${ref(step)}`);
          clock += 800;
          break;

        // The interesting one: a wait whose real duration we measured.
        case 'waitGone': {
          const waitMs = step.observedMs ?? 0;
          const b = budget(waitMs, step.narration ?? []);
          const waitStart = clock;

          // `say` does not block, so the hold after one line is what decides
          // when the next fires: hold = next line's start minus this one's.
          b.placed.forEach((line, i) => {
            beatLines.push(`  say ${q(line.text)}`);
            const next = b.placed[i + 1];
            if (next) beatLines.push(`  hold ${Math.round((next.atMs - line.atMs) / 1000)}s`);
          });

          // Say which it is. A number a reader trusts as measured, when it was
          // guessed, is worse than no number — it is the guess that produced
          // the silences this whole stage exists to prevent.
          beatLines.push(
            step.measured === false
              ? `  # ESTIMATED ${(waitMs / 1000).toFixed(1)}s here (not measured); ` +
                `${(b.coveredMs / 1000).toFixed(1)}s of it is narrated`
              : `  # measured ${(waitMs / 1000).toFixed(1)}s here; ` +
                `${(b.coveredMs / 1000).toFixed(1)}s of it is narrated`,
          );
          beatLines.push(
            `  wait ${ref(step)} gone within ${Math.max(60, Math.ceil((waitMs * 3) / 1000))}s`,
          );

          if (b.speedRange) {
            const [a, z] = b.speedRange;
            speedRanges.push([Math.round(waitStart + a), Math.round(waitStart + z)]);
            beatLines.push(
              `  # ${(b.uncoveredMs / 1000).toFixed(1)}s of this wait has no narration over it.`,
            );
            beatLines.push('  # Fast-forward it at assemble time (see the SPEEDS_MS note in the header).');
            notes.push(
              `${beat.title}: ${(waitMs / 1000).toFixed(1)}s wait, ` +
                `${(b.uncoveredMs / 1000).toFixed(1)}s uncovered -> SPEEDS_MS candidate`,
            );
          }

          for (const line of b.unused) {
            notes.push(`unused line (did not fit the ${(waitMs / 1000).toFixed(1)}s wait): "${line}"`);
          }

          clock += waitMs;

          if (step.result) {
            beatLines.push(`  say ${q(step.result)}`);
            clock += speechMs(step.result);
          }
          break;
        }

        // A guard for UI that only shows up sometimes — a consent bar, a
        // notification banner. Keep the timeout short: `appears` waits the
        // full window when the thing is absent, and absent is the normal case,
        // so a long one adds that pause to every guarded step of the take.
        case 'ifAppears': {
          const secs = step.timeoutS ?? 2;
          beatLines.push(`  if ${ref(step)} appears within ${secs}s`);
          const from = beatLines.length;
          for (const child of step.then ?? []) emitOne(child);
          for (let k = from; k < beatLines.length; k++) beatLines[k] = `  ${beatLines[k]}`;
          beatLines.push('  end');
          // Costs the guard window on every pass where the thing is absent.
          clock += secs * 1000;
          break;
        }

        default:
          fail(`unknown step op "${step.op}" in beat "${beat.title}"`);
      }
    };

    for (const step of beat.steps ?? []) {
      // A `say` does not block, so the flow goes on while the voice speaks. A
      // page `open` before the line has ended puts the end of the line over a
      // white loading page, and a section card cut there must wait for it: the
      // take-5 review of a newsletter video (a 13.2s hold under a ~15s welcome).
      // Overlapping lines are narrate.mjs's job: it measures the real audio.
      if (step.op === 'open' && speaking && act < speaking.until - 250) {
        notes.push(
          `beat "${beat.title}": open ${step.url} starts ` +
          `~${((speaking.until - act) / 1000).toFixed(1)}s before "${speaking.text.slice(0, 40)}…" ends ` +
          `(~${(speechMs(speaking.text) / 1000).toFixed(1)}s at ${CHARS_PER_SEC} chars/s): lengthen the hold before it`,
        );
      }
      const before = clock;
      emitOne(step);
      if (step.op === 'say') speaking = { text: step.text, until: act + speechMs(step.text) };
      else act += clock - before;
    }
  }

  // ---- header ----
  if (speedRanges.length) {
    head.push('#');
    head.push('# GENERATION IS SLOWER THAN NARRATION CAN COVER. After recording, fast-');
    head.push('# forward these spans rather than cutting them — the answer appearing on');
    head.push('# screen is the payoff, so a cut lands the viewer on a finished table');
    head.push('# they never saw arrive. tighten.mjs cannot do it (not a frozen screen):');
    head.push('#');
    head.push(
      `#   $env:SPEEDS_MS='${JSON.stringify(speedRanges.map(([a, z]) => [a, z, 4]))}'; ` +
        `$env:OUT_NAME='cut.mp4'; node assemble.mjs`,
    );
    head.push('#');
    head.push('# Those offsets are predicted from the observed walk. Check them against');
    head.push("# assemble.mjs's gap report on the real take before committing to them.");
  }

  out.push(head.join('\n'));
  out.push('');
  if (trace.name) out.push(`name: ${trace.name}`);
  if (trace.description) out.push(`description: ${trace.description}`);
  if (trace.target) out.push(`target: ${trace.target}`);
  if (trace.app && !trace.target) out.push(`app: ${trace.app}`);
  if (trace.viewport) out.push(`viewport: ${trace.viewport}`);
  if (trace.startUrl) out.push(`start: ${trace.startUrl}`);
  if (trace.intro) out.push(`intro: ${trace.intro}`);
  if (trace.outro) out.push(`outro: ${trace.outro}`);
  if (trace.introAvatar) out.push(`intro-avatar: ${trace.introAvatar}`);
  if (trace.outroAvatar) out.push(`outro-avatar: ${trace.outroAvatar}`);

  out.push('');
  out.push('# Stated as intent; resolved against the live DOM into the sidecar beside');
  out.push('# this file. Re-resolve after a redesign — this script does not change.');
  out.push('selectors:');
  const width = Math.max(...[...selectors.keys()].map((k) => k.length), 4);
  for (const [name, intent] of selectors) {
    out.push(`  ${name.padEnd(width)} = ask ${q(intent)}`);
  }

  out.push(...beatLines);

  // Every script must end on a hold or the final zoom has nowhere to settle.
  const lastReal = [...beatLines].reverse().find((l) => l.trim() && !l.trim().startsWith('#'));
  if (!lastReal || !/^\s*hold /.test(lastReal)) {
    out.push('');
    out.push('# The take needs a beat at the end for the last line to finish and the');
    out.push('# final zoom to settle.');
    out.push('beat Settle');
    out.push('  hold 4s');
  }

  // Provenance has to come from the trace, not be stamped on unconditionally.
  // A sidecar that claims "observed live" over a hand-authored trace is the one
  // lie that makes every other entry untrustworthy.
  const sidecar = {
    resolvedAgainst: trace.app ?? trace.target ?? 'unknown',
    resolvedAt: trace.observedAt ?? 'unrecorded — set observedAt in the trace',
    resolvedBy: trace.resolvedBy ?? 'hand-authored trace (not resolved live)',
    note:
      trace.provenance ??
      'Generated with the .demo by pipeline/author.mjs from one trace, so the two agree by construction. ' +
        'Whether the specs were observed live depends on how that trace was produced — see resolvedBy.',
    selectors: resolutions,
  };

  return { demo: `${out.join('\n')}\n`, sidecar, notes, speedRanges };
}

// ---- CLI ----
const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

const ROOT = path.join(HERE, '..');
const readTrace = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
// A trace's script lives at scripts/<trace name>.demo, its sidecar beside it.
const scriptPathFor = (trace, file) =>
  path.join(ROOT, 'scripts', `${trace.name ?? path.basename(file).replace(/\.[^.]+$/, '')}.demo`);
const sidecarPathFor = (demoPath) => demoPath.replace(/\.[^.\\/]+$/, '') + '.selectors.json';
const sidecarText = (sidecar) => `${JSON.stringify(sidecar, null, 2)}\n`;

// --check: re-author every scenarios/*.trace.json in memory and compare with
// the committed script and sidecar, the same way docs/check.mjs guards the
// diagrams. Fails on a stale or missing script, and on a script that says it
// was generated but has no trace behind it. Line endings are ignored.
// What is out of step: every generated script and sidecar against the trace it
// comes from, and scripts that say they were generated but have no trace.
// `only` (repo-relative script paths) limits it to those scripts: build.mjs
// checks the scripts its parts use before it renders them.
export function scriptProblems({ only = null } = {}) {
  const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
  const same = (file, text) =>
    fs.existsSync(file) && fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') === text;
  const wanted = only ? new Set(only.map((p) => String(p).split(path.sep).join('/'))) : null;
  const problems = [];
  const owned = new Set();

  const traces = fs.readdirSync(path.join(ROOT, 'scenarios')).filter((f) => f.endsWith('.trace.json')).sort();
  for (const f of traces) {
    const file = path.join(ROOT, 'scenarios', f);
    const trace = readTrace(file);
    const demoPath = scriptPathFor(trace, file);
    owned.add(path.basename(demoPath));
    if (wanted && !wanted.has(rel(demoPath))) continue;
    const { demo, sidecar } = demoFromTrace(trace);
    const sidePath = sidecarPathFor(demoPath);
    for (const [p, text] of [[demoPath, demo], [sidePath, sidecarText(sidecar)]]) {
      if (!fs.existsSync(p)) problems.push(`${rel(p)} is missing — generate it from scenarios/${f}`);
      else if (!same(p, text)) problems.push(`${rel(p)} is out of step with scenarios/${f}`);
    }
  }

  for (const f of fs.readdirSync(path.join(ROOT, 'scripts')).filter((x) => x.endsWith('.demo'))) {
    if (owned.has(f) || (wanted && !wanted.has(`scripts/${f}`))) continue;
    const text = fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8');
    if (text.includes('Generated by pipeline/author.mjs')) {
      problems.push(`scripts/${f} says it was generated, but no scenarios/*.trace.json is named ${f.replace(/\.demo$/, '')}`);
    }
  }
  return { problems, traces: traces.length };
}

// Scripts that still hold a real value their target swaps out (a warning here:
// the driver refuses such a script before a take starts). Only where the
// target is on this machine: a private app's target is not in the repo.
export function realValueWarnings() {
  const out = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'scripts')).filter((x) => x.endsWith('.demo'))) {
    const p = path.join(ROOT, 'scripts', f);
    const text = fs.readFileSync(p, 'utf8');
    let pairs = [];
    try {
      const ref = parseScript(text, { file: f }).meta.target;
      pairs = (ref && loadTarget(ref)?.replaceText) || [];
    } catch {
      continue;
    }
    if (!pairs.length) continue;
    const side = selectorsSidecarPath(p);
    const hits = scriptRealValues(text, fs.existsSync(side) ? fs.readFileSync(side, 'utf8') : '', pairs);
    if (hits.length) out.push(`scripts/${f} names ${hits.length} real value(s) its target swaps out (${hits.map((h) => h.where).join(', ')}); the driver will refuse it until the trace uses the invented values`);
  }
  return out;
}

// Pauses that do not fit the line before them. A `say` does not block, so the
// time from one line to the next is what the steps between them take; with only
// holds and quick steps between (a wait, page load, guard, card or typing makes
// it unknowable), that time can be checked against the measured length of the
// first line. Shorter by more than OVERLAP_TOLERANCE_MS (qa.mjs lets as much
// through): the two voices overlap. More than LONG_GAP_MS longer: a
// silent stretch. `lengthMs(text)` gives a line's measured length, or null when
// it has none (that pair is not checked). Returns [{ line, next, gapMs, kind }].
export const LONG_GAP_MS = 3000;
export const OVERLAP_TOLERANCE_MS = 80;
const QUICK_MS = { hover: 800, click: 800, park: 800, zoom: 800, scroll: 600, key: 0, beat: 0 };
export function pauseHazards(steps, lengthMs) {
  const out = [];
  let prev = null;
  let elapsed = 0;
  for (const s of steps) {
    if (s.op === 'say') {
      const len = prev ? lengthMs(prev.text) : null;
      if (len != null) {
        const gapMs = Math.round(elapsed - len);
        if (gapMs < -OVERLAP_TOLERANCE_MS) out.push({ line: prev.lineNo, next: s.lineNo, gapMs, kind: 'overlap' });
        else if (gapMs > LONG_GAP_MS) out.push({ line: prev.lineNo, next: s.lineNo, gapMs, kind: 'gap' });
      }
      prev = s;
      elapsed = 0;
    } else if (s.op === 'hold') elapsed += s.ms;
    else if (s.op in QUICK_MS) elapsed += QUICK_MS[s.op];
    else prev = null;
  }
  return out;
}

// The pause hazards of every script, against the clips in the TTS cache. Only
// where they have been rendered (narrate.mjs), so it says nothing on a fresh
// clone or in CI.
export function pauseWarnings() {
  loadTarget(undefined); // .env: the voice the cache is keyed on
  const ms = (text) => {
    const s = cachedLineSeconds(text);
    return s == null ? null : s * 1000;
  };
  const out = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'scripts')).filter((x) => x.endsWith('.demo'))) {
    let steps;
    try {
      ({ steps } = parseScript(fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8'), { file: f }));
    } catch {
      continue;
    }
    for (const h of pauseHazards(steps, ms)) {
      out.push(h.kind === 'overlap'
        ? `scripts/${f}: the say on line ${h.next} starts ${(-h.gapMs / 1000).toFixed(2)}s before the line ${h.line} one ends (measured clip): lengthen the hold between them`
        : `scripts/${f}: ${(h.gapMs / 1000).toFixed(1)}s of silence between the line ${h.line} one and line ${h.next}: shorten the hold, or narrate it`);
    }
    // a line's length: measured where rendered, else the author's slow estimate
    for (const g of silentGuardsInScript(steps, (text) => ms(text) ?? speechMs(text))) {
      out.push(`scripts/${f}: the popup check on line ${g.guard} waits up to ${(g.timeoutMs / 1000).toFixed(0)}s, ` +
        `${(g.silentMs / 1000).toFixed(1)}s of it with nothing said, whenever the popup does not show: ` +
        'put it right after a line so the line plays over it, shorten its timeout, or let AUTO_SPEED speed it up');
    }
  }
  return out;
}

function check() {
  const { problems, traces } = scriptProblems();
  for (const w of realValueWarnings()) console.warn(`script check warning: ${w}`);
  for (const w of pauseWarnings()) console.warn(`script check warning: ${w}`);

  if (problems.length) {
    console.error(`script check FAILED (${problems.length}):`);
    for (const p of problems) console.error(`- ${p}`);
    console.error('Fix the trace, then regenerate: cd pipeline && node author.mjs ../scenarios/<name>.trace.json');
    process.exit(1);
  }
  console.log(`script check passed: ${traces} trace(s), every generated script matches its trace.`);
}

if (invokedDirectly) {
  const argv = process.argv.slice(2);
  let input = null;
  let output = null;
  let print = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o' || a === '--out') output = argv[++i];
    else if (a === '--print') print = true;
    else if (a === '--check') {
      check();
      process.exit(0);
    } else if (!input) input = a;
    else fail(`unexpected argument "${a}"`);
  }

  if (!input) {
    fail('usage: node author.mjs ../scenarios/<name>.trace.json [-o ../scripts/<name>.demo] [--print]\n' +
      '       node author.mjs --check');
  }

  const trace = readTrace(path.resolve(input));
  const { demo, sidecar, notes } = demoFromTrace(trace);

  if (print) {
    console.log(demo);
  } else {
    // -o is for scratch output; --check only knows the default path
    const demoPath = path.resolve(output ?? scriptPathFor(trace, input));
    const sidePath = sidecarPathFor(demoPath);

    fs.mkdirSync(path.dirname(demoPath), { recursive: true });
    fs.writeFileSync(demoPath, demo);
    fs.writeFileSync(sidePath, sidecarText(sidecar));

    console.log(demoPath);
    console.log(sidePath);
  }

  for (const n of notes) console.error(`  note: ${n}`);
}
