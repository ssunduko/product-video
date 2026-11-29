// Explainer authoring: a storyboard -> the generated narration script and shots,
// plus a sidecar recording what was generated from what. The same pattern as
// recordings (input/<name>.flow -> a trace -> author.mjs -> .demo + sidecar):
//
//   input/<name>.flow                      plain English, approved by the user
//          |   the explainer agent writes it out scene by scene, with the
//          v   source of every claim
//   explainers/<name>/storyboard.json      authored
//          |   node explainer-author.mjs explainers/<name>/storyboard.json
//          v
//   explainers/<name>/script.md            generated: what the voice says
//   explainers/<name>/explainer.json       generated: the shots
//   explainers/<name>/explainer.provenance.json   the sidecar: the flow and
//          storyboard (with their hashes) each output came from, the hashes of
//          the outputs, and the sources behind every section
//
//   node explainer-author.mjs <storyboard.json>     generate
//   node explainer-author.mjs --check [<storyboard.json> ...]
//          (default: every explainers/*/storyboard.json) fails when a generated
//          file was edited by hand or is stale, when the flow changed after the
//          storyboard was generated, or when an explainers/ folder has shots
//          that no storyboard generated
//
// Storyboard:
//   { "name": "x", "flow": "input/x.flow", "title": "...",
//     "look": "sketch3d", "theme": "light", "transition": 0.5, "camera": { ... },
//     "sections": [ { "id": "hook", "say": "Before ... [#register] ...", "hold": 0,
//                     "tone": "setup",          // optional: voiced with TTS_TONE_SETUP
//                     "sources": ["the doc or page that backs it"] } ],
//     "shots": [ { "id": "hook", "sections": ["hook"], ...a shot of explainer.json } ] }
//
// Every section is covered by exactly one shot, in order; every "#marker" a
// shot cues on is said in a section; the generated files are checked by the
// stages that read them (voiceover.mjs and explainer.mjs).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseScript } from './voiceover.mjs';
import { normaliseExplainer } from './explainer.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(HERE, '..');
const GENERATOR = 'pipeline/explainer-author.mjs';
export const SIDECAR = 'explainer.provenance.json';

const lf = (s) => String(s).replace(/\r\n/g, '\n');
export const sha256 = (text) => crypto.createHash('sha256').update(lf(text)).digest('hex');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

// Every "#marker" a value tree cues on (at/out of any element).
function cuedMarkers(shot) {
  const found = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    // "#marker" or "#marker+0.3"
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (k === 'at' || k === 'out') && typeof x === 'string' && x.startsWith('#') ? found.add(x.slice(1).replace(/\+\d+(?:\.\d+)?$/, '')) : walk(x);
  };
  walk(shot);
  return found;
}

// The generated files, as text, from a storyboard object. Throws on a
// storyboard that cannot make a working explainer.
export function generate(sb, { storyboardPath = 'storyboard.json', flowText = null } = {}) {
  if (!sb || typeof sb !== 'object') throw new Error('explainer-author: the storyboard must be an object');
  for (const k of ['name', 'flow', 'sections', 'shots']) if (!sb[k]) throw new Error(`explainer-author: the storyboard needs "${k}"`);
  const ids = new Set();
  sb.sections.forEach((s, i) => {
    if (!s.id || !/^[\w-]+$/.test(s.id)) throw new Error(`explainer-author: section ${i + 1} needs an id of letters, digits, - or _`);
    if (ids.has(s.id)) throw new Error(`explainer-author: two sections are called "${s.id}"`);
    ids.add(s.id);
    if (!s.say && !(s.hold > 0)) throw new Error(`explainer-author: section "${s.id}" says nothing and holds nothing`);
    if (!Array.isArray(s.sources) || !s.sources.length) throw new Error(`explainer-author: section "${s.id}" names no sources; every claim comes from one`);
    if (s.tone != null && !/^[a-z][\w-]*$/.test(s.tone)) throw new Error(`explainer-author: section "${s.id}" tone must be a lowercase name (setup, highlight)`);
  });
  // shots cover the sections, each once, in order
  const covered = sb.shots.flatMap((sh) => {
    if (!Array.isArray(sh.sections) || !sh.sections.length) throw new Error(`explainer-author: shot "${sh.id}" covers no sections`);
    return sh.sections;
  });
  for (const id of covered) if (!ids.has(id)) throw new Error(`explainer-author: a shot covers "${id}", which is not a section`);
  const order = sb.sections.map((s) => s.id);
  if (covered.join() !== order.join()) throw new Error(`explainer-author: the shots must cover every section once, in order (sections: ${order.join(', ')}; shots cover: ${covered.join(', ')})`);

  // the script
  const lines = [
    `# ${sb.title ?? sb.name}`,
    '',
    `> Generated by ${GENERATOR} from ${storyboardPath}. Do not edit:`,
    '> change the storyboard and regenerate.',
    '',
  ];
  for (const s of sb.sections) {
    const opts = [s.hold ? `hold=${s.hold}` : '', s.tone ? `tone=${s.tone}` : ''].filter(Boolean);
    lines.push(`## ${s.id}${opts.length ? ` {${opts.join(' ')}}` : ''}`);
    if (s.say) lines.push(s.say);
    lines.push('');
  }
  const script = lines.join('\n');
  const parsed = parseScript(script);
  const said = new Set(parsed.flatMap((s) => s.markers.map((m) => m.name)));
  for (const sh of sb.shots) {
    for (const m of cuedMarkers(sh)) if (!said.has(m)) throw new Error(`explainer-author: shot "${sh.id}" cues on #${m}, which no section says (markers: ${[...said].map((x) => `#${x}`).join(', ')})`);
  }

  // the shots
  const explainer = {
    '//': `Generated by ${GENERATOR} from ${storyboardPath}. Do not edit: change the storyboard and regenerate.`,
    ...(sb.look ? { look: sb.look } : {}),
    ...(sb.theme ? { theme: sb.theme } : {}),
    ...(sb.transition != null ? { transition: sb.transition } : {}),
    ...(sb.camera != null ? { camera: sb.camera } : {}),
    shots: sb.shots,
  };
  normaliseExplainer(explainer); // the shots must make a valid explainer
  const explainerText = `${JSON.stringify(explainer, null, 2)}\n`;

  const sidecar = {
    '//': `Generated by ${GENERATOR}. What was generated from what; --check compares it.`,
    generatedBy: GENERATOR,
    flow: { path: sb.flow, sha256: flowText == null ? null : sha256(flowText) },
    storyboard: { path: storyboardPath, sha256: sha256(JSON.stringify(sb)) },
    outputs: { 'script.md': sha256(script), 'explainer.json': sha256(explainerText) },
    sections: sb.sections.map((s) => ({ id: s.id, shot: sb.shots.find((sh) => sh.sections.includes(s.id)).id, sources: s.sources })),
  };
  return { script, explainer: explainerText, sidecar: `${JSON.stringify(sidecar, null, 2)}\n` };
}

function readStoryboard(file) {
  const abs = path.resolve(file);
  const sb = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const flowAbs = path.resolve(ROOT, sb.flow ?? '');
  if (!sb.flow || !fs.existsSync(flowAbs)) throw new Error(`explainer-author: ${rel(abs)}: its flow ${sb.flow ?? '(none)'} is not a file; a storyboard is written from an approved flow`);
  const out = generate(sb, { storyboardPath: rel(abs), flowText: fs.readFileSync(flowAbs, 'utf8') });
  return { abs, dir: path.dirname(abs), sb, out };
}

export function writeGenerated(file) {
  const { dir, out } = readStoryboard(file);
  fs.writeFileSync(path.join(dir, 'script.md'), out.script);
  fs.writeFileSync(path.join(dir, 'explainer.json'), out.explainer);
  fs.writeFileSync(path.join(dir, SIDECAR), out.sidecar);
  return [path.join(dir, 'script.md'), path.join(dir, 'explainer.json'), path.join(dir, SIDECAR)];
}

// Problems with what is on disk against what the storyboard generates today.
export function checkGenerated(file) {
  const problems = [];
  let r;
  try {
    r = readStoryboard(file);
  } catch (e) {
    return [e.message];
  }
  const { dir, out } = r;
  const onDisk = (name) => (fs.existsSync(path.join(dir, name)) ? lf(fs.readFileSync(path.join(dir, name), 'utf8')) : null);
  const name = rel(dir);
  const recorded = onDisk(SIDECAR) ? JSON.parse(onDisk(SIDECAR)) : null;
  const want = JSON.parse(out.sidecar);
  if (!recorded) problems.push(`${name}: no ${SIDECAR}; run node pipeline/explainer-author.mjs ${rel(r.abs)}`);
  else if (recorded.flow?.sha256 !== want.flow.sha256) {
    problems.push(`${name}: ${want.flow.path} changed after the storyboard was generated; update the storyboard from the flow and regenerate`);
  }
  for (const [f, text] of [['script.md', out.script], ['explainer.json', out.explainer]]) {
    const have = onDisk(f);
    if (have == null) problems.push(`${name}/${f}: missing; regenerate`);
    else if (have !== text) {
      const edited = recorded?.outputs?.[f] && recorded.outputs[f] !== sha256(have);
      problems.push(`${name}/${f}: ${edited ? 'edited by hand' : 'stale'} — change the storyboard and regenerate, never the generated file`);
    }
  }
  if (recorded && problems.length === 0 && onDisk(SIDECAR) !== out.sidecar) problems.push(`${name}/${SIDECAR}: stale; regenerate`);
  return problems;
}

function allStoryboards() {
  const base = path.join(ROOT, 'explainers');
  if (!fs.existsSync(base)) return { boards: [], orphans: [] };
  const dirs = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(base, d.name));
  return {
    boards: dirs.filter((d) => fs.existsSync(path.join(d, 'storyboard.json'))).map((d) => path.join(d, 'storyboard.json')),
    orphans: dirs.filter((d) => !fs.existsSync(path.join(d, 'storyboard.json')) && fs.existsSync(path.join(d, 'explainer.json'))),
  };
}

function main(argv) {
  if (argv[0] === '--check') {
    let files = argv.slice(1);
    const problems = [];
    if (!files.length) {
      const { boards, orphans } = allStoryboards();
      files = boards;
      for (const o of orphans) problems.push(`${rel(o)}: explainer.json with no storyboard.json; explainers are generated from a storyboard`);
    }
    for (const f of files) problems.push(...checkGenerated(f));
    for (const p of problems) console.error(`explainer-author: ${p}`);
    console.log(`explainer-author: ${files.length} storyboard(s) checked, ${problems.length ? `${problems.length} problem(s)` : 'all generated files match'}`);
    return problems.length ? 1 : 0;
  }
  if (argv.length !== 1) throw new Error('usage: node explainer-author.mjs <storyboard.json> | --check [<storyboard.json> ...]');
  for (const f of writeGenerated(argv[0])) console.log(`explainer-author: ${rel(f)}`);
  return 0;
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
