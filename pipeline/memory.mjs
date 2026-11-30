// Project memory: each app's feature catalog, its online source, and the shared
// memory store (Weaviate, store.mjs) that everyone working on the pipeline uses.
//
// An app is a folder memory/features/<app>/. Its feature catalog,
// data/features.json, is the initial feature set (one document per feature);
// the other .md pages there are written by video work, one per filmed feature.
// config/sources.json is generic: it names no app or location. The online
// source comes from .env as FEATURE_SOURCE, for the app FEATURE_SOURCE_APP names
// (no app in a variable name), and its kind (a Google Drive folder, ...) is
// recognised from that value.
//
// Only Claude can read those sources (they are MCP tools, not APIs this
// process can call), so the memory agent (.claude/agents/memory.md) lists the
// source, hands the listing to `diff`, reads what changed, and merges the
// features it found with `upsert`. This file keeps the bookkeeping and the store:
//
//   node memory.mjs status [--json]            apps, catalog size, source, last sync, store configured?
//   node memory.mjs hook                       SessionStart hook: tell Claude to run the memory agent
//   node memory.mjs source <app>               the app's source: kind, id, and the tools to list/read it
//   node memory.mjs diff <app> <listing.json>  remote listing vs the app's data/sources.lock.json
//                                              (listing: [{id, title, modifiedTime}], as the tool returned it)
//   node memory.mjs baseline <app> <listing.json>   record files the catalog already covers (modified
//                                              on or before its `generated` date) without reading them
//   node memory.mjs upsert <app> <features.json> --source <title>
//                                              merge [{feature, category, subcategory, description, is_new}]
//                                              into the catalog; prints the ids it touched
//   node memory.mjs mark <app> <fileId> --title <t> --modified <iso> --kind feature|index|skip [--features <ids>]
//   node memory.mjs synced <app>               stamp the app's last full sync
//   node memory.mjs session video <name> [--session <id>]   from here on this session works on that
//                                              video: the store hears it, and the video's brief is shown
//   node memory.mjs session end [--session <id>] [--transcript <jsonl>] [--dry-run]
//                                              SessionEnd hook: record the end, start the extraction
//   node memory.mjs backfill [--dry-run]       queue earlier sessions Claude Code still keeps for
//                                              extraction; session starts extract them
//   node memory.mjs video state <name> [--json]  a video's status, last build, review, history
//   node memory.mjs video review <name> PASS|FAIL [--findings <file|->] [--note <t>]
//                                              record the visual review (video-qa)
//   node memory.mjs video accept <name> --reason <t> [--findings <file|->]
//                                              the user accepts the last build with its open
//                                              findings, so publish.mjs allows it. Recorded
//                                              as an acceptance, never as a PASS
//   node memory.mjs video sync <name>         the state to the store (build.mjs runs it after every build)
//   node memory.mjs index [--dry-run]         every file, sidecar and video state -> the store
//                                              (WEAVIATE_URL; only what changed is written)
//   node memory.mjs store status [--json]     the store: where it is and how many records of each type
//   node memory.mjs recall "<question>" [--app <app>] [--video <name>] [--type chunk,...] [--limit n] [--json]
//                                              search the store: pages, rules, lessons, flows, narration,
//                                              catalog features, facts, lessons (hybrid on Weaviate)
//   node memory.mjs extract --session <id> [--transcript <jsonl>] [--via api|claude-code] [--dry-run] [--print-prompt]
//                                              Claude keeps a finished session's facts, handoff and proposed
//                                              lessons in the store (the SessionEnd hook starts it in the background)
//   node memory.mjs brief [--video <name>]    what the store says is open: videos, the last handoff, facts,
//                                              lessons awaiting review (SessionStart prints it)
//   node memory.mjs lessons list [--status proposed|published|...|all] [--json]
//   node memory.mjs lessons approve <key> [--public] [--section <s>] [--text <t>] | reject <key> [--reason <r>]
//                         | revise <key> --text <t> | retire <key> [--reason <r>] | promote <key>
//   node memory.mjs lessons publish [--dry-run]   memory/pipeline-lessons.md from the published lessons
//                                              (bullets added or edited by hand are imported first)
//   node memory.mjs improvements list|approve|reject|done <key> [--pr <url>] [--reason <r>]
//   node memory.mjs run sync <name> [--journal <run.json>]
//                                              a build's run journal (out/<name>/run.json) -> the store
//                                              (build.mjs runs it after every step)
//
// Sessions: the SessionStart hook names who the session is attributed to
// (MEMORY_USER, else git's user.email; never written to the store) and adds the
// store's brief; the SessionEnd hook starts the extraction, which keeps the
// session's facts, handoff, summary and proposed lessons. The transcript itself
// stays where Claude Code keeps it.
//
// MEMORY_MAX_AGE_H (default 24): a source synced longer ago than this is stale,
// which the hook and build.mjs report.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { loadTarget } from './target.mjs';
import { openStore, TYPES, SEARCHABLE } from './store.mjs';
import { indexRepo, videoRecords, syncRecords } from './memory-index.mjs';
import { runRecords } from './runlog.mjs';
import { DEFAULT_OUT } from './paths.mjs';
import { parseLessonsFile, renderLessonsFile, lessonsFromFile, fileLessonKey, titleOf, dataOf, nextFor, evidenceFromState, evidenceFromJournal, applyOutcome } from './lessons.mjs';
import { buildPrompt, extractionMode, viaClaudeCode, viaApi, extractionRecords, findTranscript } from './extract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(HERE, '..');
const MEMORY = path.join(ROOT, 'memory');
const FEATURES = path.join(MEMORY, 'features');
const SOURCES = path.join(ROOT, 'config', 'sources.json');
// sessions this machine ended and their extraction (per machine, gitignored)
// (MEMORY_STORE_STATE moves both, for the tests)
const STORE_STATE = process.env.MEMORY_STORE_STATE ? path.resolve(process.env.MEMORY_STORE_STATE) : path.join(MEMORY, '.store-state.json');
const EXTRACT_LOG = `${STORE_STATE.replace(/\.json$/, '')}.extract.log`.replace('.store-state.extract.log', '.extract.log');
// set in the extraction's own processes: the hooks stand down there
const EXTRACTING = () => process.env.MEMORY_EXTRACTING === '1';
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const maxAgeH = () => Number(process.env.MEMORY_MAX_AGE_H || 24);

const readJson = (f, dflt) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return dflt;
  }
};
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n');

const config = () => readJson(SOURCES, { env: 'FEATURE_SOURCE', appEnv: 'FEATURE_SOURCE_APP', features: 'memory/features/<app>/data/features.json', indexOnly: [], kinds: {} });
// what was synced from an app's source: next to its catalog, so a private app's record stays private too
const lockPath = (app) => path.join(path.dirname(appInfo(app).featuresPath), 'sources.lock.json');
const lockOf = (app) => readJson(lockPath(app), { lastSyncAt: null, files: {} });
const saveLock = (app, v) => writeJson(lockPath(app), v);

export function apps() {
  return fs.existsSync(FEATURES) ? fs.readdirSync(FEATURES, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
}

// the source an app gets from .env: FEATURE_SOURCE feeds the app FEATURE_SOURCE_APP
// names (a folder under memory/features/); every other app has none. Generic
// variable names, so no app is named in one.
export function sourceFor(app, env = process.env, c = config()) {
  const envVar = c.env ?? 'FEATURE_SOURCE';
  const appVar = c.appEnv ?? `${envVar}_APP`;
  const target = String(env[appVar] ?? '').trim();
  return { envVar, appVar, location: target && target === app ? String(env[envVar] ?? '').trim() || null : null };
}

// everything known about one app: where its catalog is, and its source from .env
export function appInfo(app) {
  const c = config();
  const { envVar, location } = sourceFor(app, process.env, c);
  const featuresPath = path.join(ROOT, c.features.replace('<app>', app));
  let kind = null;
  let remoteId = null;
  for (const [k, def] of Object.entries(c.kinds ?? {})) {
    const m = location && new RegExp(def.match).exec(location);
    if (m) {
      kind = k;
      remoteId = m[1] ?? location;
    }
  }
  return { app, envVar, location, kind, remoteId, tools: kind ? c.kinds[kind] : null, featuresPath, catalog: readJson(featuresPath, null) };
}

// apps with a source whose last sync is older than MEMORY_MAX_AGE_H (or never)
export function staleSources(now = Date.now()) {
  loadTarget(undefined); // .env, for FEATURE_SOURCE when imported by build.mjs
  return apps()
    .map(appInfo)
    .filter((a) => a.location)
    .map(({ app }) => {
      const at = lockOf(app).lastSyncAt;
      return { app, lastSyncAt: at ?? null, ageH: at ? (now - Date.parse(at)) / 3.6e6 : Infinity };
    })
    .filter((s) => s.ageH > maxAgeH());
}

const ageText = (h) => (h === Infinity ? 'never synced' : `synced ${h < 1 ? 'under an hour' : `${Math.round(h)}h`} ago`);

// ---------------------------------------------------------------- source bookkeeping

function needSource(app) {
  const a = appInfo(app);
  if (!fs.existsSync(path.join(FEATURES, app))) fail(`unknown app "${app}" (no memory/features/${app}/)`);
  if (!a.location) fail(`no source for ${app}: set ${a.envVar} and ${a.envVar}_APP=${app} in .env`);
  if (!a.kind) fail(`${a.envVar} is not a kind config/sources.json knows (${Object.keys(config().kinds).join(', ')})`);
  return a;
}

function source(app) {
  const a = needSource(app);
  console.log(JSON.stringify({ app, envVar: a.envVar, kind: a.kind, id: a.remoteId, list: a.tools.list.replace('<id>', a.remoteId), read: a.tools.read, catalogGenerated: a.catalog?.generated ?? null }, null, 2));
}

function readListing(file) {
  let listing = readJson(file, null);
  if (!listing) fail(`cannot read ${file}`);
  if (!Array.isArray(listing)) listing = listing.files ?? [];
  return listing;
}

const indexOnly = (title) => (config().indexOnly ?? []).some((p) => new RegExp(p, 'i').test(title));

// on or before the catalog's generated date: the catalog already covers it
function inBaseline(a, f) {
  const gen = a.catalog?.generated;
  return Boolean(gen) && Date.parse(f.modifiedTime) < Date.parse(gen) + 864e5;
}

function diff(app, file) {
  const a = needSource(app);
  const listing = readListing(file);
  const known = lockOf(app).files;
  const out = { app, new: [], changed: [], removed: [], baseline: [], unchanged: 0 };
  const seen = new Set();
  for (const f of listing) {
    seen.add(f.id);
    const k = known[f.id];
    const entry = { id: f.id, title: f.title, modifiedTime: f.modifiedTime, kind: k?.kind && k.kind !== 'baseline' ? k.kind : indexOnly(f.title) ? 'index' : 'feature' };
    if (!k && inBaseline(a, f)) out.baseline.push({ id: f.id, title: f.title });
    else if (!k) out.new.push(entry);
    else if (k.modifiedTime !== f.modifiedTime) out.changed.push({ ...entry, features: k.features ?? [] });
    else out.unchanged++;
  }
  for (const [id, k] of Object.entries(known)) if (!seen.has(id)) out.removed.push({ id, title: k.title, features: k.features ?? [] });
  console.log(JSON.stringify(out, null, 2));
}

function record(app, id, entry) {
  const l = lockOf(app);
  l.files[id] = { ...entry, syncedAt: new Date().toISOString() };
  l.files = Object.fromEntries(Object.entries(l.files).sort(([, x], [, y]) => x.title.localeCompare(y.title)));
  saveLock(app, l);
}

function baseline(app, file) {
  const a = needSource(app);
  const known = lockOf(app).files;
  let n = 0;
  for (const f of readListing(file)) {
    if (known[f.id] || !inBaseline(a, f)) continue;
    record(app, f.id, { title: f.title, modifiedTime: f.modifiedTime, kind: 'baseline', features: [] });
    n++;
  }
  console.log(`${app}: ${n} file(s) recorded as baseline (covered by the catalog generated ${a.catalog?.generated})`);
}

function mark(app, id, o) {
  needSource(app);
  if (!o.title || !o.modified || !o.kind) fail('mark needs --title, --modified and --kind');
  const features = o.features && o.features !== true ? String(o.features).split(',').map((s) => s.trim()).filter(Boolean) : [];
  const ids = new Set((appInfo(app).catalog?.documents ?? []).map((d) => d.id));
  const unknown = features.filter((f) => !ids.has(f));
  if (unknown.length) fail(`not in the catalog: ${unknown.join(', ')}`);
  record(app, id, { title: o.title, modifiedTime: o.modified, kind: o.kind, features });
  console.log(`marked ${app}: ${o.title} (${o.kind}${features.length ? ` -> ${features.join(', ')}` : ''})`);
}

function synced(app) {
  needSource(app);
  const l = lockOf(app);
  l.lastSyncAt = new Date().toISOString();
  saveLock(app, l);
  console.log(`${app}: sync stamped ${l.lastSyncAt}`);
}

// ---------------------------------------------------------------- catalog

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function upsert(app, file, o) {
  const a = appInfo(app);
  if (!a.catalog) fail(`no catalog at ${rel(a.featuresPath)}`);
  if (!o.source || o.source === true) fail('upsert needs --source "<the file title the features came from>"');
  const incoming = readJson(file, null);
  if (!Array.isArray(incoming)) fail(`${file} must be a JSON array of {feature, category, subcategory, description, is_new}`);
  const cat = a.catalog;
  const byName = new Map(cat.documents.map((d) => [norm(d.feature), d]));
  let next = Math.max(0, ...cat.documents.map((d) => Number(/(\d+)$/.exec(d.id)?.[1] ?? 0))) + 1;
  const touched = [];
  for (const f of incoming) {
    if (!f.feature || !f.description || !f.category) fail(`every feature needs feature, category and description: ${JSON.stringify(f)}`);
    if (!cat.categories.includes(f.category)) {
      cat.categories.push(f.category);
      console.warn(`memory: new category "${f.category}"`);
    }
    let d = byName.get(norm(f.feature));
    const isNew = !d;
    if (isNew) {
      d = { id: `feature-${String(next++).padStart(3, '0')}` };
      cat.documents.push(d);
      byName.set(norm(f.feature), d);
    }
    Object.assign(d, {
      category: f.category,
      subcategory: f.subcategory ?? d.subcategory ?? '',
      feature: isNew ? f.feature : d.feature,
      description: f.description,
      is_new: f.is_new ?? d.is_new ?? isNew,
    });
    d.text = `${d.feature}: ${d.description}`;
    d.metadata = {
      category: d.category,
      subcategory: d.subcategory,
      feature_name: d.feature,
      is_new_feature: d.is_new,
      product: cat.product,
      source: o.source,
    };
    touched.push(`${d.id} ${isNew ? 'added' : 'updated'}: ${d.feature}`);
  }
  cat.total_features = cat.documents.length;
  cat.total_new_features = cat.documents.filter((d) => d.is_new).length;
  cat.updated = new Date().toISOString().slice(0, 10);
  writeJson(a.featuresPath, cat);
  for (const t of touched) console.log(t);
  console.log(`${app}: catalog now ${cat.total_features} feature(s)`);
}

// ---------------------------------------------------------------- status and hook

function status(json) {
  const stale = new Set(staleSources().map((s) => s.app));
  const rows = apps().map((app) => {
    const a = appInfo(app);
    const pages = fs.readdirSync(path.join(FEATURES, app)).filter((f) => f.endsWith('.md') && f !== 'README.md').length;
    const l = lockOf(app);
    const at = l.lastSyncAt;
    return {
      app,
      catalog: a.catalog ? `${a.catalog.documents.length} features (generated ${a.catalog.generated}${a.catalog.updated ? `, updated ${a.catalog.updated}` : ''})` : null,
      videoPages: pages,
      source: a.location ? `${a.envVar} -> ${a.kind ?? 'unknown kind'}` : null,
      remoteFiles: Object.keys(l.files).length,
      lastSyncAt: at,
      stale: stale.has(app),
      age: a.location ? ageText(at ? (Date.now() - Date.parse(at)) / 3.6e6 : Infinity) : null,
      envVar: a.envVar,
    };
  });
  const store = Boolean(process.env.WEAVIATE_URL);
  if (json) return console.log(JSON.stringify({ apps: rows, store, maxAgeH: maxAgeH() }, null, 2));
  for (const r of rows) {
    console.log(`${r.app}: ${r.catalog ?? 'no catalog'}; ${r.videoPages} video page(s)`);
    console.log(`  source: ${r.source ? `${r.source}, ${r.remoteFiles} file(s) tracked, ${r.age}${r.stale ? '  STALE' : ''}` : `none (set ${r.envVar} and ${r.envVar}_APP=${r.app} in .env to sync one)`}`);
  }
  console.log(`store: ${process.env.WEAVIATE_URL ? 'WEAVIATE_URL set (memory.mjs store status)' : 'WEAVIATE_URL not set (add it to .env)'}`);
}

// who is running this session: MEMORY_USER, else git's user.email, else the OS account
export function currentUser() {
  const git = (k) => {
    try {
      return execFileSync('git', ['config', k], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return '';
    }
  };
  const id = process.env.MEMORY_USER || git('user.email') || os.userInfo().username;
  return { id, email: id.includes('@') ? id : undefined, name: git('user.name') || id };
}

// SessionStart hook: attribute the session to its user, and hand Claude the sync job when a source is stale
async function hook() {
  if (EXTRACTING()) return process.stdout.write('{}');
  let payload = {};
  if (!process.stdin.isTTY) {
    try {
      payload = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
    } catch {}
  }
  const user = currentUser();
  const session = payload.session_id ?? null;
  const lines = [`Project memory: this Claude session${session ? ` (${session})` : ''} is attributed to ${user.id}.`];
  const stale = staleSources();
  if (stale.length) {
    lines.push(
      `Project memory: ${stale.map((s) => `${s.app} features ${ageText(s.ageH)}`).join('; ')}.`,
      'Before other work, launch the memory agent (.claude/agents/memory.md; if the type is not registered, a general-purpose agent with that file as its instructions) to check the online sources for deltas, update the feature catalogs and index them into the shared memory store. It only reads remote sources; tell the user what changed.',
    );
  }
  if (process.env.WEAVIATE_URL) {
    try {
      lines.push(...(await briefLines({ current: session })));
    } catch (e) {
      lines.push(`Shared memory: not reached (${e.message})`);
    }
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: lines.join('\n') } }));
}

// ---------------------------------------------------------------- the app a file belongs to

// a file's app: its feature folder, else the app whose pages name it, else the project
function appOfPath(file) {
  const r = rel(file);
  const own = /^memory\/features\/([^/]+)\//.exec(r);
  if (own) return own[1];
  if (r.startsWith('memory/') || r.startsWith('docs/')) return 'project';
  for (const app of apps()) {
    const dir = path.join(FEATURES, app);
    const pages = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
    if (pages.some((p) => p.includes(r))) return app;
  }
  return 'project';
}


// ---- the transcript: what the person typed and what Claude answered, nothing else

// emails and phone numbers never leave the machine
const redact = (t) => t
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
  .replace(/\+\d{10,15}\b/g, '[phone]')
  .replace(/\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, '[phone]');

function readTranscript(file) {
  if (!file || !fs.existsSync(file)) return { lines: 0, turns: [], tools: [], prs: [] };
  const raw = fs.readFileSync(file, 'utf8').split('\n');
  const turns = [];
  const tools = [];
  const prs = [];
  raw.forEach((line, i) => {
    if (!line.trim()) return;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (e.isSidechain) return; // subagents' own work
    const content = e.message?.content;
    if (e.type === 'user' && e.origin?.kind === 'human' && typeof content === 'string') {
      turns.push({ line: i, role: 'user', text: content.trim(), at: e.timestamp });
    } else if (e.type === 'assistant' && Array.isArray(content)) {
      const text = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      if (text) turns.push({ line: i, role: 'assistant', text, at: e.timestamp });
      for (const b of content.filter((b) => b.type === 'tool_use')) tools.push({ line: i, name: b.name, input: b.input ?? {} });
    } else if (e.type === 'user' && Array.isArray(content)) {
      // tool results are never pushed; only the pull requests they mention are kept
      const text = JSON.stringify(content);
      for (const m of text.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g)) prs.push({ line: i, url: m[0] });
    }
  });
  return { lines: raw.length, turns, tools, prs };
}

// what a session did: what was asked, the files changed, commits, PRs, where it ended
function summarize(t, from, to, session, video) {
  const inRange = (x) => x.line >= from && x.line < to;
  const turns = t.turns.filter(inRange);
  if (!turns.length) return null;
  const prompts = turns.filter((x) => x.role === 'user');
  const last = turns.filter((x) => x.role === 'assistant').at(-1);
  const files = [...new Set(t.tools.filter(inRange)
    .filter((x) => ['Edit', 'Write', 'NotebookEdit'].includes(x.name) && x.input.file_path)
    .map((x) => { const p = path.resolve(x.input.file_path); return p.startsWith(ROOT) ? rel(p) : path.basename(p); }))];
  const commits = t.tools.filter(inRange)
    .filter((x) => x.name === 'Bash' && /git commit/.test(x.input.command ?? ''))
    .map((x) => (/-m\s+"([^"\n]+)/.exec(x.input.command)?.[1] ?? /<<'?EOF'?\n([^\n]+)/.exec(x.input.command)?.[1] ?? 'commit'));
  const prs = [...new Set(t.prs.filter(inRange).map((x) => x.url))];
  const lines = [
    `Session summary${video ? ` - video ${video}` : ''}`,
    `Claude Code session ${session}, ${turns[0].at ?? '?'} to ${turns.at(-1).at ?? '?'}.`,
    '',
    `Asked (${prompts.length}):`,
    ...prompts.slice(0, 40).map((x) => `- ${x.text.replace(/\s+/g, ' ').slice(0, 200)}`),
    ...(prompts.length > 40 ? [`- ... and ${prompts.length - 40} more`] : []),
  ];
  if (files.length) lines.push('', `Files changed (${files.length}):`, ...files.slice(0, 60).map((f) => `- ${f}`));
  if (commits.length) lines.push('', 'Commits:', ...commits.map((c) => `- ${c}`));
  if (prs.length) lines.push('', 'Pull requests:', ...prs.map((u) => `- ${u}`));
  if (last) lines.push('', 'Where it ended:', last.text.slice(0, 1500));
  return redact(lines.join('\n'));
}

// `session video <name>`: from here on this session works on that video. The
// store hears which video it is, and the video's brief is shown.
async function sessionVideo(name, o) {
  if (!name) fail('session video needs the video name (the videos/<name>.json it builds)');
  const st = storeState();
  const sid = o.session && o.session !== true ? o.session : null;
  if (sid) {
    st.sessions[sid] = { ...st.sessions[sid], videos: [...new Set([...(st.sessions[sid]?.videos ?? []), name])] };
    writeJson(STORE_STATE, st);
  }
  if (process.env.WEAVIATE_URL) {
    try {
      for (const l of await briefLines({ video: name })) console.log(l);
    } catch (e) {
      console.log(`store: not reached (${e.message})`);
    }
  }
  console.log(`memory: session ${sid ?? '(this one)'} now works on ${name}`);
}

// SessionEnd hook (or by hand): record that the session ended and start its
// extraction in the background
async function sessionEnd(o) {
  if (EXTRACTING()) return;
  let payload = {};
  if (!process.stdin.isTTY && !o.session) {
    try {
      payload = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
    } catch {}
  }
  if (o['dry-run']) {
    // what the session left: its turns (masked) and the summary kept with its facts
    const t = readTranscript(o.transcript);
    const masked = t.turns.filter((x) => redact(x.text) !== x.text).length;
    console.log(`${t.turns.length} turn(s) (${t.turns.filter((x) => x.role === 'user').length} typed), ${masked} with an email or phone masked, ${t.prs.length} PR link(s)\n`);
    console.log(summarize(t, 0, t.lines, o.session ?? '?', null));
    return;
  }
  const session = payload.session_id ?? (o.session && o.session !== true ? o.session : null);
  if (!session) return;
  const st = storeState();
  st.sessions[session] = { ...st.sessions[session], transcript: payload.transcript_path ?? (o.transcript !== true ? o.transcript : undefined) ?? st.sessions[session]?.transcript, endedAt: new Date().toISOString() };
  writeJson(STORE_STATE, st);
  if (process.env.WEAVIATE_URL) startExtraction(session);
}

// sessions from before the shared store, queued for extraction: every transcript
// of this project Claude Code still keeps. The SessionStart catch-up then
// extracts them, a few at a time.
function backfill(o) {
  const st = storeState();
  const queued = [];
  // the session running now is never queued: it is extracted when it ends
  const current = o.session && o.session !== true ? o.session : null;
  const consider = (session, transcript, endedAt) => {
    if (session === current || st.sessions[session]?.extractedAt || st.sessions[session]?.endedAt) return;
    queued.push(session);
    if (!o['dry-run']) st.sessions[session] = { ...st.sessions[session], transcript, endedAt, backfill: true };
  };
  const projects = path.join(os.homedir(), '.claude', 'projects');
  // Claude Code names a project's folder after its path; sessions start in the repo or its parent
  const names = [ROOT, path.dirname(ROOT)].map((p) => p.replace(/[:\\/]/g, '-').toLowerCase());
  const mine = fs.existsSync(projects) ? fs.readdirSync(projects).filter((d) => names.includes(d.toLowerCase())) : [];
  for (const d of mine) {
    for (const f of fs.readdirSync(path.join(projects, d)).filter((x) => x.endsWith('.jsonl'))) {
      const session = f.slice(0, -6);
      if (session !== current) consider(session, path.join(projects, d, f), fs.statSync(path.join(projects, d, f)).mtime.toISOString());
    }
  }
  if (!o['dry-run']) writeJson(STORE_STATE, st);
  console.log(`memory: ${o['dry-run'] ? 'would queue' : 'queued'} ${queued.length} earlier session(s) for extraction${queued.length && !o['dry-run'] ? ': the next session starts extract a few at a time (Claude Code usage, about one session\'s worth each)' : ''}`);
}


// ---------------------------------------------------------------- video state
//
// One record per video, memory/features/<app>/<name>.state.json, next to the
// page that names videos/<name>.json (private with its app). build.mjs records
// every build (built, failed the quality gate, or failed outright) and the
// visual review is recorded with `video review`. The status is derived from
// the record, the page's "Video status" section is generated from it, and each
// change is mirrored to the shared store (video sync).

// the app and page of a video: the page that names its manifest
export function videoHome(name) {
  for (const app of apps()) {
    const dir = path.join(FEATURES, app);
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md') && x !== 'README.md')) {
      if (fs.readFileSync(path.join(dir, f), 'utf8').includes(`videos/${name}.json`)) {
        return { app, page: path.join(dir, f), state: path.join(dir, `${name}.state.json`) };
      }
    }
  }
  return null;
}

const STATUS_TEXT = {
  'not built': 'Not built yet.',
  'build failed': 'The last build failed before the quality gate.',
  'qa failed': 'The last build failed the quality gate (qa.mjs).',
  'awaiting review': 'Built and through the quality gate; the visual review (video-qa) has not been recorded.',
  'review failed': 'Through the quality gate, but the visual review failed: see the findings.',
  done: 'Done: through the quality gate and the visual review.',
  accepted: 'Accepted by the user with open findings (listed below); not through both gates.',
  published: 'Published: through both gates, approved by the user and uploaded to its destination.',
};

function deriveStatus(v) {
  const b = v.build;
  if (!b) return 'not built';
  if (b.outcome === 'failed') return 'build failed';
  // the user's acceptance overrides the gates, and only for the build it was given on
  if (v.accepted && v.accepted.at >= b.at) {
    return v.published && v.published.at >= v.accepted.at ? 'published' : 'accepted';
  }
  if (b.outcome === 'qa-fail') return 'qa failed';
  if (v.review && v.review.at >= b.at) {
    if (v.review.verdict !== 'PASS') return 'review failed';
    // published counts only for the build that was reviewed: a later build starts over
    return v.published && v.published.at >= v.review.at ? 'published' : 'done';
  }
  return 'awaiting review';
}

function renderStatus(name, v) {
  const out = [`<!-- video-state:${name} (generated from ${name}.state.json by memory.mjs; do not edit) -->`];
  const acceptedBuild = v.accepted && v.build && v.accepted.at >= v.build.at;
  const text = v.status === 'published' && acceptedBuild
    ? 'Published: accepted by the user with open findings (listed below), approved and uploaded to its destination.'
    : STATUS_TEXT[v.status];
  out.push(`**${name}: ${v.status}.** ${text} Updated ${v.updatedAt}.`, '');
  if (v.build) {
    const b = v.build;
    out.push(`Last build ${b.at}${b.scope ? ` (${b.scope})` : ''}: ${b.outcome}${b.message ? ` - ${b.message}` : ''}.`);
    if (b.output) out.push(`Output: \`${b.output}\`${b.durationS ? ` (${b.durationS.toFixed(1)}s)` : ''}.`);
    if (b.parts?.length) {
      out.push('', '| Part | qa | Fail | Warn | Checked |', '|---|---|---|---|---|');
      for (const p of b.parts) out.push(`| ${p.part} | ${p.qa} | ${p.fail ?? ''} | ${p.warn ?? ''} | ${p.at ?? ''} |`);
      if (b.joinedQa) out.push(`| joined | ${b.joinedQa} | ${b.joined?.fail ?? ''} | ${b.joined?.warn ?? ''} | ${b.at} |`);
    }
  }
  if (v.review) {
    const r = v.review;
    out.push('', `Visual review ${r.at}: **${r.verdict}**${r.note ? ` - ${r.note}` : ''}.`);
    if (r.findings?.length) out.push(...r.findings.map((f, i) => `${i + 1}. ${f}`));
  }
  if (v.accepted && v.build && v.accepted.at >= v.build.at) {
    const a = v.accepted;
    out.push('', `Accepted by the user ${a.at}: ${a.reason}`);
    if (a.findings?.length) out.push(...a.findings.map((f, i) => `${i + 1}. ${f}`));
  }
  if (v.published) {
    const p = v.published;
    out.push('', `Published ${p.at}: ${p.url} (${p.title ?? ''}, ${p.destination ?? ''}; ${p.revision ?? ''}).`);
    if (v.youtube) out.push(`On YouTube ${v.youtube.at}: ${v.youtube.url} (${v.youtube.privacy ?? ''}, channel ${v.youtube.channel ?? ''}).`);
    if (p.jira?.length) out.push(...p.jira.map((j) => `Link posted on ${j.ticket} (comment ${j.comment}) ${j.at}.`));
    else if (p.ticket) out.push(`Not yet posted on ${p.ticket}.`);
  }
  if (v.history?.length > 1) {
    out.push('', 'History (newest first):', ...v.history.slice(-8).reverse().map((h) => `- ${h.at}: ${h.event}`));
  }
  out.push(`<!-- /video-state:${name} -->`);
  return out.join('\n');
}

// put the generated block in the page: replace it if present, else make it the
// body of "## Video status" (added at the end when the page has none)
function writeStatusSection(page, name, block) {
  let s = fs.readFileSync(page, 'utf8');
  const marked = new RegExp(`<!-- video-state:${name}[^>]*-->[\\s\\S]*?<!-- /video-state:${name} -->`);
  if (marked.test(s)) s = s.replace(marked, block);
  else {
    const h = /^## Video status.*$/m.exec(s);
    if (h) {
      const rest = s.slice(h.index + h[0].length);
      const next = /^## /m.exec(rest);
      s = s.slice(0, h.index) + `## Video status\n\n${block}\n` + (next ? `\n${rest.slice(next.index)}` : '');
    } else s = `${s.trimEnd()}\n\n## Video status\n\n${block}\n`;
  }
  fs.writeFileSync(page, s);
}

// record one event (synchronous, so build.mjs can call it on its way out)
export function recordVideo(name, event) {
  const home = videoHome(name);
  if (!home) throw new Error(`no video page names videos/${name}.json`);
  const v = readJson(home.state, { name, app: home.app, manifest: `videos/${name}.json`, page: rel(home.page), history: [] });
  // an event can carry its own time (recording one after the fact); otherwise now
  const at = event.at ?? new Date().toISOString();
  if (event.type === 'build') v.build = { ...event, at, type: undefined };
  if (event.type === 'review') v.review = { at, verdict: event.verdict, note: event.note, findings: event.findings ?? [] };
  if (event.type === 'accept') v.accepted = { at, reason: event.reason, findings: event.findings ?? [] };
  if (event.type === 'publish') v.published = { ...event, at, type: undefined, jira: [] };
  // the YouTube video stays across publications: YouTube cannot replace a video's file
  if (event.type === 'youtube') v.youtube = { ...event, at, type: undefined };
  if (event.type === 'jira') {
    if (!v.published) throw new Error(`${name} is not published: nothing to post`);
    v.published.jira = [...(v.published.jira ?? []), { at, ticket: event.ticket, comment: event.comment }];
  }
  const summary = event.type === 'build'
    ? `build ${event.outcome}${event.scope ? ` (${event.scope})` : ''}${event.joinedQa ? `, joined qa ${event.joinedQa}` : ''}${event.message ? `: ${event.message}` : ''}`
    : event.type === 'publish'
      ? `published to ${event.destination}: ${event.url}${event.youtube && event.youtube !== event.url ? ` and ${event.youtube}` : ''}`
      : event.type === 'youtube'
        ? `uploaded to YouTube (${event.privacy}): ${event.url}`
      : event.type === 'jira'
        ? `link posted on ${event.ticket} (comment ${event.comment})`
        : event.type === 'accept'
          ? `accepted by the user with ${event.findings?.length ?? 0} open finding(s): ${event.reason}`
          : `visual review ${event.verdict}${event.findings?.length ? ` (${event.findings.length} finding(s))` : ''}`;
  v.history = [...(v.history ?? []), { at, event: summary }].slice(-30);
  v.status = deriveStatus(v);
  v.updatedAt = at;
  writeJson(home.state, v);
  writeStatusSection(home.page, name, renderStatus(name, v));
  return { home, v, summary };
}

// a part's quality-gate counts, from its qa.json
export function qaCounts(file) {
  const q = readJson(file, null);
  if (!q) return null;
  return { qa: q.verdict, fail: q.counts?.fail ?? 0, warn: q.counts?.warn ?? 0, at: fs.statSync(file).mtime.toISOString() };
}

function videoState(name, o) {
  const home = videoHome(name) ?? fail(`no video page names videos/${name}.json`);
  const v = readJson(home.state, null);
  if (!v) return console.log(`${name}: not built (no ${rel(home.state)} yet)`);
  if (o.json) return console.log(JSON.stringify(v, null, 2));
  console.log(renderStatus(name, v).split('\n').filter((l) => !l.startsWith('<!--')).join('\n'));
}

function videoReview(name, verdict, o) {
  if (!['PASS', 'FAIL'].includes(String(verdict).toUpperCase())) fail('video review needs PASS or FAIL');
  let findings = [];
  if (o.findings && o.findings !== true) {
    const text = o.findings === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(o.findings, 'utf8');
    try {
      findings = JSON.parse(text);
    } catch {
      findings = text.split(/\r?\n/).map((l) => l.replace(/^\s*(\d+[.)]|[-*])\s*/, '').trim()).filter(Boolean);
    }
  }
  const { summary } = recordVideo(name, { type: 'review', verdict: String(verdict).toUpperCase(), note: o.note !== true ? o.note : undefined, findings: findings.map((f) => redact(String(f))) });
  console.log(`${name}: ${summary}`);
}

// `video accept <name> --reason <t>`: the user's go-ahead for a build that did not
// pass both gates. It never records a PASS: the state says accepted, with the
// user's reason and the findings left open.
function videoAccept(name, o) {
  if (!o.reason || o.reason === true) fail('video accept needs --reason: what the user accepted, in their words');
  const home = videoHome(name) ?? fail(`no video page names videos/${name}.json`);
  const v = readJson(home.state, null);
  if (!v?.build || v.build.outcome === 'failed') fail(`${name} has no rendered build to accept`);
  let findings = [];
  if (o.findings && o.findings !== true) {
    const text = o.findings === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(o.findings, 'utf8');
    findings = text.split(/\r?\n/).map((l) => l.replace(/^\s*(\d+[.)]|[-*])\s*/, '').trim()).filter(Boolean);
  }
  const { summary } = recordVideo(name, { type: 'accept', reason: redact(String(o.reason)), findings: findings.map((f) => redact(String(f))) });
  console.log(`${name}: ${summary}`);
}

// `video sync <name>`: the state record and page to the app graph, and the whole
// status (builds, qa, review findings, history) to the video's thread, so the
// state is in the video's session and in its user's graph, not only the app graph
async function videoSync(name) {
  const home = videoHome(name) ?? fail(`no video page names videos/${name}.json`);
  const v = readJson(home.state, null);
  if (!v) return console.log(`${name}: no state yet`);
  if (!process.env.WEAVIATE_URL) return console.log('store: WEAVIATE_URL not set, state kept locally');
  await mirrorVideo(name, v, home);
}

// ---------------------------------------------------------------- the store

async function needStore() {
  const store = await openStore().catch((e) => fail(e.message));
  if (!store) fail('WEAVIATE_URL is not set: add the cluster URL and WEAVIATE_API_KEY to .env');
  await store.ensure();
  return store;
}

// the app a file belongs to: its video's app, else where the file sits
const appOfFile = (rel, video) => (video && videoHome(video)?.app) || appOfPath(path.join(ROOT, rel));
const titleOfVideo = (name) => readJson(path.join(ROOT, 'videos', `${name}.json`), {})?.title;

async function storeIndex(o) {
  const store = await needStore();
  try {
    const r = await indexRepo(store, ROOT, { dryRun: Boolean(o['dry-run']), appOf: appOfFile, titleOf: titleOfVideo });
    const verb = o['dry-run'] ? 'would write' : 'wrote';
    console.log(`store: files ${verb} ${r.files.changed}, unchanged ${r.files.unchanged}, removed ${r.files.removed}; ` +
      `video records ${verb} ${r.videos.changed}, unchanged ${r.videos.unchanged}; ` +
      `search chunks ${verb} ${r.chunks.changed}, unchanged ${r.chunks.unchanged}, removed ${r.chunks.removed} (${store.describe})`);
    if (o['dry-run']) for (const k of [...r.files.changedKeys, ...r.videos.changedKeys, ...r.chunks.changedKeys].slice(0, 40)) console.log(`  ${k}`);
  } finally {
    await store.close();
  }
}

async function storeStatus(o) {
  const store = await needStore();
  try {
    const counts = {};
    for (const type of Object.keys(TYPES)) counts[type] = await store.count({ type });
    if (o.json) return console.log(JSON.stringify({ store: store.describe, counts }, null, 2));
    console.log(`store: ${store.describe}`);
    for (const [type, n] of Object.entries(counts)) if (n) console.log(`  ${type.padEnd(12)} ${n}`);
    if (!Object.values(counts).some(Boolean)) console.log('  empty: run node memory.mjs index');
  } finally {
    await store.close();
  }
}

// search the store's words: hybrid (keywords and meaning) on Weaviate, keywords
// alone on the file stand-in; --app, --video and --type narrow it first
async function recall(query, o) {
  if (!query.trim()) fail('usage: node memory.mjs recall "<question>" [--app <app>] [--video <name>] [--type chunk,fact,...] [--limit n] [--json]');
  const types = o.type ? String(o.type).split(',').map((t) => t.trim()) : SEARCHABLE;
  for (const t of types) if (!SEARCHABLE.includes(t)) fail(`--type ${t}: searchable types are ${SEARCHABLE.join(', ')}`);
  const store = await needStore();
  try {
    const hits = await store.search(query, { where: { app: o.app, video: o.video }, types, limit: Number(o.limit) || 8 });
    if (o.json) return console.log(JSON.stringify(hits.map(({ type, key, path: p, title, text, app, video, score }) => ({ type, key, path: p, title, app, video, score, text })), null, 2));
    if (!hits.length) return console.log('recall: nothing found (is the store indexed? node memory.mjs index)');
    for (const [i, h] of hits.entries()) {
      // what it is and where it belongs: a lesson's or fact's kind and status, a chunk's file
      const where = [h.path, h.type !== 'chunk' && h.kind, h.type !== 'chunk' && h.status, h.video && `video ${h.video}`, `key ${String(h.key).slice(0, 10)}`].filter(Boolean).join(', ');
      // a chunk's text starts with its title (already shown above it); other text keeps it
      const raw = String(h.text ?? '');
      const body = (h.title && raw.startsWith(h.title) ? raw.slice(h.title.length) : raw).replace(/\s+/g, ' ').trim();
      // records without a title (lessons, facts, improvements) are named by their first words
      const name = h.title ?? titleOf(raw).replace(/\s+/g, ' ').slice(0, 90);
      console.log(`${i + 1}. [${h.type}] ${name}  (${where}; score ${Number(h.score).toFixed(2)})`);
      console.log(`   ${body.length > 240 ? `${body.slice(0, 237)}...` : body}`);
    }
  } finally {
    await store.close();
  }
}

// one video's state -> the store (video sync); quiet when no store is configured
async function mirrorVideo(name, v, home) {
  const store = await openStore().catch((e) => {
    console.log(`store: ${e.message}`);
    return null;
  });
  if (!store) return;
  try {
    await store.ensure();
    const priv = spawnSync('git', ['check-ignore', '-q', `videos/${name}.json`], { cwd: ROOT }).status === 0;
    const state = { ...v, app: v.app ?? home.app };
    const r = await syncRecords(store, [...videoRecords(state, { title: titleOfVideo(name), isPrivate: priv }), ...evidenceFromState(state)]);
    console.log(`store: ${name} state "${v.status}" mirrored (${r.changed} record(s) written)`);
  } catch (e) {
    console.log(`store: ${name} not mirrored: ${e.message}`);
  } finally {
    await store.close();
  }
}

// a build's run journal -> the store (build.mjs, after each step); quiet when
// no store is configured or the video has no journal yet
async function runSync(name, o = {}) {
  if (!name) fail('usage: node memory.mjs run sync <video> [--journal <run.json>]');
  const j = readJson(o.journal ? path.resolve(o.journal) : path.join(DEFAULT_OUT, name, 'run.json'), null);
  if (!j || !process.env.WEAVIATE_URL) return;
  const store = await openStore().catch((e) => {
    console.log(`store: ${e.message}`);
    return null;
  });
  if (!store) return;
  try {
    await store.ensure();
    const priv = spawnSync('git', ['check-ignore', '-q', `videos/${name}.json`], { cwd: ROOT }).status === 0;
    const app = videoHome(name)?.app ?? 'project';
    await syncRecords(store, [...runRecords(j, { app, isPrivate: priv, root: ROOT }), ...evidenceFromJournal(j, { app })]);
  } catch (e) {
    console.log(`store: run of ${name} not mirrored: ${e.message}`);
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------- extraction and the brief

const storeState = () => ({ sessions: {}, ...readJson(STORE_STATE, {}) });

// start an extraction in the background: it outlives the hook that starts it
// one background process for one or more sessions, extracted one after another:
// concurrent writers would race on this machine's state file (and on the file
// stand-in), and one claude -p at a time is enough
function startExtraction(sessions) {
  const list = [].concat(sessions);
  const log = fs.openSync(EXTRACT_LOG, 'a');
  const child = spawn(process.execPath, [path.join(HERE, 'memory.mjs'), 'extract', '--sessions', list.join(',')], {
    cwd: HERE, detached: true, windowsHide: true, stdio: ['ignore', log, log], env: { ...process.env, MEMORY_EXTRACTING: '1' },
  });
  child.unref();
  const st = storeState();
  for (const id of list) st.sessions[id] = { ...st.sessions[id], attemptedAt: new Date().toISOString() };
  writeJson(STORE_STATE, st);
}

async function extract(o) {
  if (o.sessions && o.sessions !== true) {
    for (const id of String(o.sessions).split(',').filter(Boolean)) {
      try {
        await extractOne(id, { ...o, sessions: undefined });
      } catch (e) {
        console.log(`extract: session ${id}: ${e.message}`);
      }
    }
    return;
  }
  return extractOne(o.session && o.session !== true ? o.session : fail('extract needs --session <id> (or --sessions <id,id>)'), o);
}

async function extractOne(session, o) {
  const st = storeState();
  const rec = st.sessions[session] ?? {};
  const transcript = (o.transcript && o.transcript !== true ? o.transcript : null) ?? rec.transcript ?? findTranscript(session);
  if (!transcript || !fs.existsSync(transcript)) {
    // one of several in a background run: report it and go on to the next
    if (o.session || o.transcript) fail(`no transcript for session ${session}: pass --transcript <path to its .jsonl>`);
    throw new Error('no transcript found');
  }
  const t = readTranscript(transcript);
  const at = new Date().toISOString();
  const store = process.env.WEAVIATE_URL ? await needStore() : null;
  try {
    const known = store
      ? (await store.list({ type: 'fact', status: 'current' })).filter((f) => f.kind !== 'handoff').sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, 150)
      : [];
    const videos = fs.existsSync(path.join(ROOT, 'videos')) ? fs.readdirSync(path.join(ROOT, 'videos')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : [];
    // the lessons in force, so the session can say which held or broke, and what went wrong lately
    // only a lesson that was already published when the session began can be put
    // to the test by it: a session from before (a backfill, an archived one) is
    // where lessons came from, and judging them by it would count their origin as
    // breaking them
    const began = t.turns[0]?.at ?? null;
    const publishedAt = (l) => dataOf(l).approvedAt ?? dataOf(l).revisedAt ?? l.at;
    const testable = (l) => ['published', 'promoted'].includes(l.status) && !rec.backfill && began && String(publishedAt(l) ?? '') <= String(began);
    const inForce = store ? (await store.list({ type: 'lesson' })).filter(testable).map((l) => ({ key: l.key, title: titleOf(l.text) })) : [];
    const recent = store ? (await store.list({ type: 'evidence' })).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, 10) : [];
    const prompt = buildPrompt({ turns: t.turns, known, videos, lessons: inForce, evidence: recent });
    const mode = o.via ?? extractionMode(process.env);
    if (o['dry-run']) {
      console.log(`extract: session ${session}: ${t.turns.length} turn(s), ${known.length} known fact(s), prompt ${prompt.length} characters; would use ${mode ?? 'nothing (no claude command and no ANTHROPIC_API_KEY)'}`);
      if (o['print-prompt']) console.log(`\n${prompt}`);
      return;
    }
    if (!store) fail('WEAVIATE_URL is not set: add the cluster URL and WEAVIATE_API_KEY to .env');
    if (!t.turns.length) {
      st.sessions[session] = { ...rec, transcript, extractedAt: at, kept: 0 };
      writeJson(STORE_STATE, st);
      return console.log(`extract: session ${session} has no turns to read`);
    }
    if (!mode) return console.log(`extract: session ${session} waits: no claude command and no ANTHROPIC_API_KEY here (MEMORY_EXTRACT_VIA)`);
    console.log(`extract: session ${session}: ${t.turns.length} turn(s) to Claude via ${mode}`);
    const result = mode === 'api' ? await viaApi(prompt) : viaClaudeCode(prompt);
    const { records, superseded, outcomes } = extractionRecords(result, { session, at, via: mode, appOf: (v) => videoHome(v)?.app ?? 'project' });
    const handoff = records.find((r) => r.kind === 'handoff');
    // what was asked, changed and committed, and where it ended: searchable with the facts
    const summary = summarize(t, 0, t.lines, session, handoff?.video ?? null);
    if (summary) records.push({ type: 'fact', key: `summary:${session}`, private: true, app: 'project', video: handoff?.video, kind: 'summary', status: 'current', at, text: summary.slice(0, 4000), data: { session, via: mode } });
    records.push({ type: 'session', key: session, private: true, app: 'project', video: handoff?.video, status: 'extracted', at: rec.endedAt ?? at, data: { turns: t.turns.length, extractedAt: at, via: mode, videos: rec.videos } });
    await store.put(records);
    for (const key of superseded) {
      const old = await store.get('fact', key);
      if (old && old.status === 'current') await store.put([{ ...old, status: 'superseded' }]);
    }
    // each lesson this session put to the test: held or broken (a broken one is evidence too)
    let held = 0;
    let broke = 0;
    for (const oc of outcomes) {
      const l = await store.get('lesson', oc.lesson);
      if (!l || !testable(l)) continue;
      await store.put([applyOutcome(l, oc.outcome, { session, at })]);
      if (oc.outcome === 'held') held++;
      else {
        broke++;
        await store.put([{ type: 'evidence', key: `${session}:${oc.lesson}`, app: 'project', private: true, status: 'open', kind: 'lesson-broken', at, text: `A published lesson broke: ${titleOf(l.text)} ${oc.evidence}`.trim() }]);
      }
    }
    st.sessions[session] = { ...rec, transcript, extractedAt: at, kept: records.length - 1 };
    writeJson(STORE_STATE, st);
    const n = (type) => records.filter((r) => r.type === type).length;
    console.log(`extract: session ${session}: ${n('fact') - (handoff ? 1 : 0) - (summary ? 1 : 0)} fact(s)${handoff ? ', a handoff' : ''}${summary ? ', a summary' : ''}, ${n('lesson')} proposed lesson(s), ${n('improvement')} proposed improvement(s)${superseded.length ? `; ${superseded.length} older fact(s) superseded` : ''}${held || broke ? `; lessons held ${held}, broken ${broke}` : ''}`);
  } finally {
    await store?.close();
  }
}

// the brief: what is open, the last handoff, and for a video its facts; at
// session start it also restarts extractions that never finished
async function briefLines({ video, current } = {}) {
  const store = await openStore();
  if (!store) return [];
  try {
    await store.ensure();
    const desc = (a, b) => (b.at ?? '').localeCompare(a.at ?? '');
    const lines = ['Shared memory (memory.mjs recall "<question>" searches it):'];
    if (video) {
      const v = await store.get('video', video);
      lines.push(v ? `- ${video}: ${v.status}${v.at ? ` (updated ${v.at.slice(0, 10)})` : ''}` : `- ${video}: no state recorded yet`);
    } else {
      // finished: published, done, or accepted by the user as it stands
      const open = (await store.list({ type: 'video' })).filter((v) => !['published', 'done', 'accepted'].includes(v.status)).sort(desc).slice(0, 6);
      if (open.length) lines.push(`- Open videos: ${open.map((v) => `${v.key} (${v.status})`).join(', ')}`);
    }
    const handoffs = (await store.list({ type: 'fact', kind: 'handoff' })).filter((h) => !video || h.video === video).sort(desc).slice(0, video ? 1 : 2);
    for (const h of handoffs) lines.push(`- Last handoff: ${h.text.replace(/\n/g, ' | ')}`);
    if (video) {
      const facts = (await store.list({ type: 'fact', video, status: 'current' })).filter((f) => f.kind !== 'handoff').sort(desc).slice(0, 8);
      for (const f of facts) lines.push(`- ${f.kind}: ${f.text}`);
    }
    const lessons = await store.count({ type: 'lesson', status: 'proposed' });
    const fixes = await store.count({ type: 'improvement', status: 'proposed' });
    if (lessons || fixes) lines.push(`- Awaiting review: ${lessons} proposed lesson(s), ${fixes} proposed improvement(s) (memory.mjs lessons list, improvements list)`);
    const live = await store.list({ type: 'lesson', status: 'published' });
    const revise = live.filter((l) => nextFor(l) === 'revise').length;
    const promote = live.filter((l) => nextFor(l) === 'promote').length;
    if (revise || promote) lines.push(`- Lessons: ${revise} need revising, ${promote} ready to become rules (memory.mjs lessons list)`);
    if (current !== undefined && !EXTRACTING()) {
      // sessions that ended here but were never extracted (laptop closed, offline): try again, at most hourly
      const st = storeState();
      const missed = Object.entries(st.sessions).filter(([id, r]) => id !== current && r.endedAt && !r.extractedAt && (!r.attemptedAt || Date.now() - Date.parse(r.attemptedAt) > 3.6e6)).map(([id]) => id).slice(0, 3);
      if (missed.length) startExtraction(missed);
      if (missed.length) lines.push(`- Extracting ${missed.length} earlier session(s) in the background`);
    }
    return lines.length > 1 ? lines : [];
  } finally {
    await store.close();
  }
}

async function brief(o) {
  if (!process.env.WEAVIATE_URL) fail('WEAVIATE_URL is not set: add the cluster URL and WEAVIATE_API_KEY to .env');
  const lines = await briefLines({ video: o.video && o.video !== true ? o.video : undefined });
  console.log(lines.length ? lines.join('\n') : 'Shared memory: nothing recorded yet');
}

// ---------------------------------------------------------------- lessons and improvements

// (MEMORY_LESSONS_FILE moves it, for the tests)
const LESSONS_FILE = process.env.MEMORY_LESSONS_FILE ? path.resolve(process.env.MEMORY_LESSONS_FILE) : path.join(MEMORY, 'pipeline-lessons.md');
const short = (k) => String(k).slice(0, 10);

// one record by the start of its key
async function findByKey(store, type, prefix) {
  if (!prefix || prefix === true) fail(`which ${type}? give its key (or its first characters)`);
  const hits = (await store.list({ type })).filter((r) => r.key.startsWith(prefix));
  if (!hits.length) fail(`no ${type} whose key starts with ${prefix}`);
  if (hits.length > 1) fail(`${hits.length} ${type}s start with ${prefix}: give more of the key`);
  return hits[0];
}

// the file's section a lesson's stage belongs to, else Other
function sectionFor(stage) {
  const headings = fs.existsSync(LESSONS_FILE) ? parseLessonsFile(fs.readFileSync(LESSONS_FILE, 'utf8')).sections.map((s) => s.heading) : [];
  const s = String(stage ?? '').toLowerCase();
  return headings.find((h) => h.toLowerCase() === s) ?? headings.find((h) => s && (h.toLowerCase().includes(s) || s.includes(h.toLowerCase()))) ?? 'Other';
}

function printProposal(r) {
  const d = dataOf(r);
  const next = r.type === 'lesson' ? nextFor(r) : null;
  const counts = r.type === 'lesson' && ['published', 'promoted'].includes(r.status) ? `; held ${d.held ?? 0}, broken ${d.broken ?? 0}` : '';
  console.log(`${short(r.key)}  [${r.status}${next ? `, ${next === 'promote' ? 'ready to become a rule' : 'needs revising'}` : ''}] ${r.kind ? `${d.section ?? r.kind}: ` : ''}${titleOf(r.text)}${counts}${r.private === false ? '' : '  (private)'}`);
  if (r.status === 'proposed') {
    console.log(`    ${String(r.text).replace(/\s+/g, ' ')}`);
    if (d.evidence) console.log(`    evidence: ${d.evidence}`);
  }
}

async function lessonsCmd(sub, o) {
  if (sub === 'publish') return lessonsPublish(o);
  const store = await needStore();
  const at = new Date().toISOString();
  try {
    if (sub === 'list') {
      const want = o.status && o.status !== true ? o.status : null;
      const all = (await store.list({ type: 'lesson' })).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
      const shown = want === 'all' ? all : want ? all.filter((r) => r.status === want) : all.filter((r) => r.status === 'proposed' || nextFor(r));
      if (o.json) return console.log(JSON.stringify(shown.map((r) => ({ ...r, data: dataOf(r), next: nextFor(r) })), null, 2));
      if (!shown.length) return console.log(want ? `no ${want} lessons` : 'no lessons await a decision');
      for (const r of shown) printProposal(r);
      return;
    }
    const r = await findByKey(store, 'lesson', o._[1]);
    const d = dataOf(r);
    if (sub === 'approve') {
      if (r.status !== 'proposed') fail(`${short(r.key)} is ${r.status}, not proposed`);
      const text = o.text && o.text !== true ? o.text : r.text;
      await store.put([{ ...r, text, status: 'published', private: !o.public, at, data: { ...d, section: o.section && o.section !== true ? o.section : sectionFor(r.kind), held: 0, broken: 0, approvedAt: at } }]);
      console.log(`lessons: ${short(r.key)} published${o.public ? ', public (lessons publish writes it to memory/pipeline-lessons.md)' : ', private (in the store only; --public to put it in the repo file)'}`);
    } else if (sub === 'reject') {
      await store.put([{ ...r, status: 'rejected', data: { ...d, reason: o.reason && o.reason !== true ? o.reason : undefined, decidedAt: at } }]);
      console.log(`lessons: ${short(r.key)} rejected`);
    } else if (sub === 'revise') {
      if (!o.text || o.text === true) fail('revise needs --text "<the lesson as it should read>"');
      const key = d.source ? fileLessonKey(d.section ?? r.kind, o.text) : crypto.createHash('sha256').update(o.text).digest('hex').slice(0, 16);
      // same title in the file: the same lesson, reworded; otherwise a new one replaces it
      await store.put(key === r.key
        ? [{ ...r, text: o.text, status: 'published', at, data: { ...d, held: 0, broken: 0, revisedAt: at } }]
        : [
          { ...r, key, text: o.text, status: 'published', at, data: { ...d, held: 0, broken: 0, supersedes: r.key, revisedAt: at } },
          { ...r, status: 'revised', data: { ...d, revisedBy: key, revisedAt: at } },
        ]);
      console.log(`lessons: ${short(r.key)} revised as ${short(key)} (its counts start again)`);
    } else if (sub === 'retire') {
      await store.put([{ ...r, status: 'retired', data: { ...d, reason: o.reason && o.reason !== true ? o.reason : undefined, retiredAt: at } }]);
      console.log(`lessons: ${short(r.key)} retired (lessons publish removes it from the file)`);
    } else if (sub === 'promote') {
      if (r.status !== 'published') fail(`${short(r.key)} is ${r.status}: only a published lesson becomes a rule`);
      await store.put([{ ...r, status: 'promoted', data: { ...d, promotedAt: at } }]);
      console.log(`lessons: ${short(r.key)} promoted. Add it to memory/rules.md as a standing rule, with its reason:`);
      console.log(`\n### ${titleOf(r.text)}\n${String(r.text).replace(/^\*\*.+?\*\*\s*/, '')}\n*Why:* held ${d.held ?? 0} time(s) and never broke (${at.slice(0, 10)}).`);
    } else fail('usage: node memory.mjs lessons list|approve|reject|revise|retire|promote|publish');
  } finally {
    await store.close();
  }
}

// the file again from the store: hand-made bullets are imported first
async function lessonsPublish(o) {
  const store = await needStore();
  const at = new Date().toISOString();
  try {
    const md = fs.readFileSync(LESSONS_FILE, 'utf8');
    const stored = new Map((await store.list({ type: 'lesson' })).map((r) => [r.key, r]));
    // a lesson approved from a session has its own key; in the file it is known
    // by its section and title, so match a bullet either way
    const byFileKey = new Map([...stored.values()].map((r) => [fileLessonKey(dataOf(r).section ?? r.kind, r.text), r]));
    const imported = [];
    const edited = [];
    for (const l of lessonsFromFile(md, { at })) {
      const s = stored.get(l.key) ?? byFileKey.get(l.key);
      if (!s) imported.push(l);
      else if (s.status === 'published' && s.text !== l.text) edited.push({ ...s, text: l.text, at });
    }
    const after = new Map(stored);
    for (const r of [...imported, ...edited]) after.set(r.key, r);
    const keep = [...after.values()].filter((r) => ['published', 'promoted'].includes(r.status) && r.private === false)
      .map((r) => ({ ...r, section: dataOf(r).section ?? r.kind, order: dataOf(r).order }));
    const next = renderLessonsFile(parseLessonsFile(md), keep);
    const before = new Set(lessonsFromFile(md, { at }).map((l) => l.key));
    const added = keep.filter((r) => !before.has(fileLessonKey(r.section, r.text))).length;
    const removed = [...before].filter((k) => !keep.some((r) => fileLessonKey(r.section, r.text) === k)).length;
    const verb = o['dry-run'] ? 'would' : 'did';
    if (!o['dry-run']) {
      await store.put([...imported, ...edited]);
      if (next !== md.replace(/\r\n/g, '\n')) fs.writeFileSync(LESSONS_FILE, md.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next);
    }
    console.log(`lessons: ${verb} import ${imported.length} bullet(s) and ${edited.length} hand edit(s) from the file; the file ${verb} get ${added} new and lose ${removed} lesson(s) (${keep.length} published)`);
    if (!o['dry-run'] && next !== md.replace(/\r\n/g, '\n')) console.log('lessons: memory/pipeline-lessons.md written: review it, then the usual branch and PR (privacy scan first)');
  } finally {
    await store.close();
  }
}

async function improvementsCmd(sub, o) {
  const store = await needStore();
  const at = new Date().toISOString();
  try {
    if (sub === 'list') {
      const want = o.status && o.status !== true ? o.status : null;
      const all = (await store.list({ type: 'improvement' })).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
      const shown = want === 'all' ? all : all.filter((r) => r.status === (want ?? 'proposed') || (!want && r.status === 'approved'));
      if (o.json) return console.log(JSON.stringify(shown.map((r) => ({ ...r, data: dataOf(r) })), null, 2));
      if (!shown.length) return console.log('no improvements await a decision or a change');
      for (const r of shown) {
        const d = dataOf(r);
        console.log(`${short(r.key)}  [${r.status}] ${r.kind ? `${r.kind}: ` : ''}${String(r.text).replace(/\s+/g, ' ')}`);
        if (d.evidence) console.log(`    evidence: ${d.evidence}`);
        if (d.pr) console.log(`    change: ${d.pr}`);
      }
      return;
    }
    const r = await findByKey(store, 'improvement', o._[1]);
    const d = dataOf(r);
    const status = { approve: 'approved', reject: 'rejected', done: 'done' }[sub];
    if (!status) fail('usage: node memory.mjs improvements list|approve|reject|done <key> [--pr <url>] [--reason <r>]');
    if (sub === 'done' && r.status !== 'approved') fail(`${short(r.key)} is ${r.status}: approve it before marking it done`);
    await store.put([{ ...r, status, data: { ...d, [`${status}At`]: at, pr: o.pr && o.pr !== true ? o.pr : d.pr, reason: o.reason && o.reason !== true ? o.reason : d.reason } }]);
    console.log(`improvements: ${short(r.key)} ${status}${sub === 'approve' ? ' (make the change on its own branch and PR, then: improvements done <key> --pr <url>)' : ''}`);
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------- CLI

function fail(msg) {
  console.error(`memory: ${msg}`);
  process.exit(1);
}

function opts(args) {
  const o = { _: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const k = args[i].slice(2);
      o[k] = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true;
    } else o._.push(args[i]);
  }
  return o;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  loadTarget(undefined); // .env: FEATURE_SOURCE, WEAVIATE_URL
  const [cmd, ...rest] = process.argv.slice(2);
  const o = opts(rest);
  if (cmd === 'status') status(o.json);
  else if (cmd === 'hook') await hook();
  else if (cmd === 'session' && o._[0] === 'video') await sessionVideo(o._[1], o);
  else if (cmd === 'session' && o._[0] === 'end') await sessionEnd(o);
  else if (cmd === 'video' && o._[0] === 'state') videoState(o._[1], o);
  else if (cmd === 'video' && o._[0] === 'review') videoReview(o._[1], o._[2], o);
  else if (cmd === 'video' && o._[0] === 'accept') videoAccept(o._[1], o);
  else if (cmd === 'video' && o._[0] === 'sync') await videoSync(o._[1]);
  else if (cmd === 'index') await storeIndex(o);
  else if (cmd === 'store' && o._[0] === 'status') await storeStatus(o);
  else if (cmd === 'run' && o._[0] === 'sync') await runSync(o._[1], o);
  else if (cmd === 'recall') await recall(o._.join(' '), o);
  else if (cmd === 'extract') await extract(o);
  else if (cmd === 'brief') await brief(o);
  else if (cmd === 'lessons') await lessonsCmd(o._[0], o);
  else if (cmd === 'improvements') await improvementsCmd(o._[0], o);
  else if (cmd === 'source') source(o._[0]);
  else if (cmd === 'diff') diff(o._[0], o._[1]);
  else if (cmd === 'baseline') baseline(o._[0], o._[1]);
  else if (cmd === 'upsert') upsert(o._[0], o._[1], o);
  else if (cmd === 'mark') mark(o._[0], o._[1], o);
  else if (cmd === 'synced') synced(o._[0]);
  else if (cmd === 'backfill') backfill(o);
  else fail('usage: node memory.mjs status|hook|source|diff|baseline|upsert|mark|synced|session video|session end|video state|video review|video sync|index|store status|run sync|recall|extract|brief|lessons|improvements|backfill (see the header of this file)');
}
