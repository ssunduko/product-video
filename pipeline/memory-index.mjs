// What the shared memory store knows about the repo (memory.mjs index, video
// sync): every flow, trace, script, storyboard, manifest, feature page, video
// state and the sidecars a build leaves in out/, each with its kind, its video,
// its app, whether it is private (gitignored), a hash of its content and what
// it was generated from; and each video's state (status, last build, review,
// publication). The repo's files stay the source of truth: the store indexes
// them so everyone can ask about them, and adds what files never held.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { recordId } from './store.mjs';
import { evidenceFromState } from './lessons.mjs';

// the folders indexed; out/ only for each video's own folder and outputs
const TOP = ['input', 'scenarios', 'scripts', 'explainers', 'videos', 'memory', 'out'];
// out/ folders that are caches or old builds, not a video's own
const OUT_SKIP = new Set(['tts', 'retired', 'voices', 'music', 'qa', 'explainers']);
const HASH_LIMIT = 8 * 1024 * 1024; // larger files (videos) are known by size and time, not read

// a sidecar's kind, from its name: <take>.mp4.<kind>.json and the files a
// build writes in out/<video>/
const SIDECAR = [
  [/\.mp4\.(narration|cursor|highlights|timemap|opens)\.json$/, (m) => m[1]],
  [/(^|\/)build\.json$/, () => 'build-record'],
  [/(^|\/)qa\.json$/, () => 'qa'],
  [/(^|\/)layout\.json$/, () => 'layout'],
  [/(^|\/)timing\.json$/, () => 'timing'],
  [/(^|\/)narration\.json$/, () => 'narration'],
  [/(^|\/)run\.json$/, () => 'run-journal'],
  [/(^|\/)frames\.json$/, () => 'frames'],
  [/\.estimate\.json$/, () => 'estimate'],
  [/(^|\/)findings\.txt$/, () => 'findings'],
  [/\.json$/, () => 'sidecar'],
];

// what a repo-relative path is: { kind, video } (video null when it has none),
// or null for a file that is not indexed
export function kindOf(rel) {
  let m;
  if ((m = /^input\/(?!_)([^/]+)\.flow$/.exec(rel))) return { kind: 'flow', video: m[1] };
  if ((m = /^scenarios\/([^/]+)\.trace\.json$/.exec(rel))) return { kind: 'trace', video: m[1] };
  if ((m = /^scripts\/([^/]+)\.selectors\.json$/.exec(rel))) return { kind: 'selectors', video: m[1] };
  if ((m = /^scripts\/([^/]+)\.demo$/.exec(rel))) return { kind: 'script', video: m[1] };
  if ((m = /^explainers\/([^/]+)\/storyboard\.json$/.exec(rel))) return { kind: 'storyboard', video: m[1] };
  if ((m = /^explainers\/([^/]+)\/script\.md$/.exec(rel))) return { kind: 'explainer-script', video: m[1] };
  if ((m = /^explainers\/([^/]+)\/explainer\.json$/.exec(rel))) return { kind: 'explainer-spec', video: m[1] };
  if ((m = /^explainers\/([^/]+)\/explainer\.provenance\.json$/.exec(rel))) return { kind: 'provenance', video: m[1] };
  if ((m = /^videos\/([^/]+)\.json$/.exec(rel))) return { kind: 'manifest', video: m[1] };
  if ((m = /^memory\/features\/[^/]+\/([^/]+)\.state\.json$/.exec(rel))) return { kind: 'video-state', video: m[1] };
  if (/^memory\/features\/[^/]+\/README\.md$/.test(rel)) return { kind: 'app-rules', video: null };
  if (/^memory\/features\/[^/]+\/data\/features\.json$/.test(rel)) return { kind: 'catalog', video: null };
  if (/^memory\/features\/[^/]+\/data\/sources\.lock\.json$/.test(rel)) return { kind: 'source-lock', video: null };
  if (/^memory\/features\/[^/]+\/[^/]+\.md$/.test(rel)) return { kind: 'feature-page', video: null };
  if (/^memory\/[^/]+\.md$/.test(rel)) return { kind: 'project-memory', video: null };
  if ((m = /^out\/([^/]+)\.(mp4|srt)$/.exec(rel))) return { kind: m[2] === 'srt' ? 'subtitles' : 'output', video: m[1] };
  if ((m = /^out\/([^/]+)\/(.+)$/.exec(rel)) && !OUT_SKIP.has(m[1])) {
    for (const [re, kind] of SIDECAR) {
      const s = re.exec(m[2]);
      if (s) return { kind: kind(s), video: m[1] };
    }
  }
  return null;
}

// every indexed file under root, repo-relative with forward slashes
export function walkRepo(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        walk(full);
      } else if (e.isFile()) {
        const rel = path.relative(root, full).split(path.sep).join('/');
        if (kindOf(rel)) out.push(rel);
      }
    }
  };
  for (const t of TOP) walk(path.join(root, t));
  return out.sort();
}

// which of these paths git ignores (private: never in the public repo)
export function gitIgnored(root, rels) {
  if (!rels.length) return new Set();
  const r = spawnSync('git', ['check-ignore', '--stdin'], { cwd: root, input: rels.join('\n'), encoding: 'utf8' });
  if (r.status !== 0 && r.status !== 1) return new Set(); // not a git checkout: nothing is known to be private
  return new Set(r.stdout.split(/\r?\n/).filter(Boolean));
}

// a file's content signature: sha256, or size and time for a large file
function signature(full, st) {
  if (st.size > HASH_LIMIT) return `stat:${st.size}:${Math.round(st.mtimeMs)}`;
  return crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
}

const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};

// what each generated file came from: generated scripts from their trace, an
// explainer's files from its storyboard and flow (its provenance sidecar), a
// build's files from its manifest; and which video each script belongs to
function lineage(root, rels) {
  const from = new Map();
  const video = new Map();
  const add = (rel, src) => src && fs.existsSync(path.join(root, src)) && from.set(rel, [...new Set([...(from.get(rel) ?? []), src])]);
  const traces = new Map();
  for (const rel of rels.filter((r) => kindOf(r).kind === 'trace')) {
    const t = readJson(path.join(root, rel));
    traces.set(t?.name ?? path.basename(rel).replace(/\.trace\.json$/, ''), rel);
  }
  for (const rel of rels) {
    const { kind, video: v } = kindOf(rel);
    if (kind === 'script' || kind === 'selectors') {
      const demo = rel.replace(/\.selectors\.json$/, '.demo');
      const head = fs.existsSync(path.join(root, demo)) ? fs.readFileSync(path.join(root, demo), 'utf8').slice(0, 600) : '';
      if (/Generated by pipeline\/author\.mjs/.test(head)) add(rel, traces.get(v));
    }
    if (kind === 'provenance') {
      const p = readJson(path.join(root, rel));
      const dir = path.posix.dirname(rel);
      add(rel, p?.flow?.path);
      add(rel, p?.storyboard?.path);
      add(`${dir}/storyboard.json`, p?.flow?.path);
      for (const out of Object.keys(p?.outputs ?? {})) add(`${dir}/${out}`, p?.storyboard?.path);
    }
    if (v && rel.startsWith('out/')) add(rel, `videos/${v}.json`);
  }
  // a manifest's parts name its scripts: those belong to its video
  for (const rel of rels.filter((r) => kindOf(r).kind === 'manifest')) {
    const m = readJson(path.join(root, rel));
    const name = m?.name ?? kindOf(rel).video;
    for (const part of m?.parts ?? []) {
      for (const val of Object.values(part)) {
        if (typeof val === 'string' && rels.includes(val)) video.set(val, name);
      }
    }
  }
  // a generated script's trace belongs to the same video
  for (const [rel, src] of from) if (video.has(rel)) for (const s of src) if (kindOf(s)?.kind === 'trace') video.set(s, video.get(rel));
  return { from, video };
}

// the file records for everything indexed under root
// opts: isPrivate(set of ignored paths), appOf(rel, video) -> app
export function fileRecords(root, { ignored = gitIgnored(root, walkRepo(root)), appOf = defaultAppOf } = {}) {
  const rels = walkRepo(root);
  const { from, video } = lineage(root, rels);
  return rels.map((rel) => {
    const full = path.join(root, rel);
    const st = fs.statSync(full);
    const { kind, video: stem } = kindOf(rel);
    const v = video.get(rel) ?? stem ?? undefined;
    return {
      type: 'file',
      key: rel,
      path: rel,
      kind,
      video: v,
      app: appOf(rel, v),
      private: ignored.has(rel),
      sha: signature(full, st),
      size: st.size,
      generatedFrom: from.get(rel),
      at: st.mtime.toISOString(),
    };
  });
}

// the app a file belongs to when the caller knows no better: its feature
// folder, else the project
export const defaultAppOf = (rel) => /^memory\/features\/([^/]+)\//.exec(rel)?.[1] ?? 'project';

// the records of one video's state: the video, and its last build, review (or
// acceptance) and publication, each keyed by its time so the store keeps their
// history as the state moves on
// one searchable line about a video: what it is, where it stands, its last
// build, review and publication, and the tickets its link was posted on. Only this line is embedded, so it changes
// (and is embedded again) only when one of those does.
export function videoSummary(state, title) {
  const day = (t) => String(t ?? '').slice(0, 10);
  const b = state.build;
  const r = state.review;
  const a = state.accepted;
  const p = state.published;
  return [
    `Video "${title ?? state.name}" (${state.name}${state.app ? `, app ${state.app}` : ''}) is ${state.status ?? 'not built'}`,
    b && `last build ${b.outcome}${b.joinedQa ? `, joined qa ${b.joinedQa}` : ''} on ${day(b.at)}`,
    r && `visual review ${r.verdict} on ${day(r.at)}`,
    a && `accepted with ${(a.findings ?? []).length} open finding(s) on ${day(a.at)}`,
    // the destination is recorded as its setting and kind ("PUBLISH_DEST (google-drive-folder)"): say where it is
    p && `published to ${/drive/i.test(p.destination ?? '') ? 'Google Drive' : String(p.destination ?? 'its destination').replace(/^[A-Z_]+ \((.+)\)$/, '$1')}${state.youtube ? ' and YouTube' : ''} on ${day(p.at)}`,
    // the tickets its link was posted on, so a search by ticket finds the video
    p?.jira?.length && `link posted on ${[...new Set(p.jira.map((j) => j.ticket))].join(', ')}`,
  ].filter(Boolean).join('; ') + '.';
}

export function videoRecords(state, { title, isPrivate = false } = {}) {
  const name = state.name;
  const base = { app: state.app, video: name, private: isPrivate };
  const out = [{
    type: 'video',
    key: name,
    ...base,
    status: state.status,
    title,
    text: videoSummary(state, title),
    at: state.updatedAt,
    data: { manifest: state.manifest, page: state.page, youtube: state.youtube, history: state.history ?? [] },
  }];
  if (state.build) out.push({ type: 'build', key: `${name}@${state.build.at}`, ...base, status: state.build.outcome, at: state.build.at, data: state.build });
  if (state.review) out.push({ type: 'review', key: `${name}@${state.review.at}`, ...base, status: state.review.verdict, at: state.review.at, data: state.review });
  if (state.accepted) out.push({ type: 'review', key: `${name}@${state.accepted.at}`, ...base, status: 'accepted', at: state.accepted.at, data: state.accepted });
  if (state.published) out.push({ type: 'publication', key: `${name}@${state.published.at}`, ...base, status: state.published.destination, at: state.published.at, data: state.published });
  return out;
}

// stored records compare equal when every field the record sets is the same
const same = (stored, r) => {
  if (!stored) return false;
  const want = JSON.parse(JSON.stringify({ ...r, data: r.data == null || typeof r.data === 'string' ? r.data : JSON.stringify(r.data) }));
  return Object.entries(want).every(([k, v]) => JSON.stringify(stored[k]) === JSON.stringify(v));
};

// write the records that changed; with removeStale, delete stored records of
// those types that are no longer produced. Returns the counts.
export async function syncRecords(store, records, { dryRun = false, removeStale = [] } = {}) {
  const types = [...new Set([...records.map((r) => r.type), ...removeStale])];
  const stored = new Map();
  for (const type of types) for (const p of await store.list({ type })) stored.set(recordId(p.type, p.key), p);
  const changed = records.filter((r) => !same(stored.get(recordId(r.type, r.key)), r));
  const keep = new Set(records.map((r) => recordId(r.type, r.key)));
  const stale = [...stored.entries()].filter(([id, p]) => removeStale.includes(p.type) && !keep.has(id)).map(([id]) => id);
  if (!dryRun) {
    await store.put(changed);
    await store.remove(stale);
  }
  return { changed: changed.length, unchanged: records.length - changed.length, removed: stale.length, changedKeys: changed.map((r) => `${r.type}:${r.key}`) };
}

// ---------------------------------------------------------------- chunks for search

// the kinds of file whose words are searched (memory.mjs recall)
export const CHUNK_KINDS = new Set(['feature-page', 'app-rules', 'project-memory', 'flow', 'explainer-script', 'catalog', 'manifest']);
const CHUNK_CHARS = 1200; // about 300 tokens: one idea per chunk, embedded well

// split text (markdown) into searchable pieces: one per section, long sections
// split at paragraphs, each titled by its heading path
export function chunkText(text, { max = CHUNK_CHARS, title = '' } = {}) {
  const sections = [];
  const stack = [];
  let cur = { title, lines: [] };
  for (const line of String(text).replace(/\r\n/g, '\n').split('\n')) {
    const h = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
    if (h) {
      sections.push(cur);
      stack.length = h[1].length - 1;
      stack[h[1].length - 1] = h[2].replace(/\s*\{[^}]*\}\s*$/, ''); // a script section's {options} are not words
      // a file's own top heading names it better than its file name
      cur = { title: [stack[0] ? null : title, ...stack.filter(Boolean)].filter(Boolean).join(' > '), lines: [] };
    } else cur.lines.push(line);
  }
  sections.push(cur);
  const out = [];
  for (const s of sections) {
    const paras = s.lines.join('\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    let piece = '';
    const flush = () => {
      if (piece.replace(/\s/g, '').length >= 20) out.push({ title: s.title, text: s.title ? `${s.title}\n\n${piece}` : piece });
      piece = '';
    };
    for (let p of paras) {
      while (p.length > max) {
        // a paragraph longer than a chunk: cut at the last sentence end that fits
        const cut = Math.max(p.lastIndexOf('. ', max), p.lastIndexOf('\n', max));
        const at = cut > max / 2 ? cut + 1 : max;
        if (piece) flush();
        piece = p.slice(0, at).trim();
        flush();
        p = p.slice(at).trim();
      }
      if (piece && piece.length + p.length + 2 > max) flush();
      piece = piece ? `${piece}\n\n${p}` : p;
    }
    flush();
  }
  return out;
}

// an explainer script as it is heard: no markers, the shown form of {shown|spoken}
const plainScript = (t) => t.replace(/\[#[^\]]*\]\s?/g, '').replace(/\{([^|}]*)\|[^}]*\}/g, '$1').replace(/^\s*>.*$/gm, '');

// the chunk records of one indexed file (a file record): its words, ready to search
// files whose words are searchable another way: the lessons file is generated
// from the lesson records, which recall already finds
export const NOT_CHUNKED = new Set(['memory/pipeline-lessons.md']);

export function chunksOf(root, file) {
  if (!CHUNK_KINDS.has(file.kind) || NOT_CHUNKED.has(file.path)) return [];
  const full = path.join(root, file.path);
  const base = { type: 'chunk', path: file.path, kind: file.kind, app: file.app, video: file.video, private: file.private, sha: file.sha };
  if (file.kind === 'catalog') {
    const cat = readJson(full);
    return (cat?.documents ?? []).map((d) => ({
      ...base,
      key: `${file.path}#${d.id}`,
      title: `${d.feature} (${[d.category, d.subcategory].filter(Boolean).join(' / ')})`,
      text: `${d.feature}: ${d.description ?? ''}`.trim(),
    }));
  }
  if (file.kind === 'manifest') {
    const m = readJson(full);
    const text = [m?.title, m?.description, m?.youtube?.title, m?.youtube?.description].filter((x) => typeof x === 'string' && x.trim()).join('\n\n');
    return text.length >= 20 ? [{ ...base, key: `${file.path}#0`, title: m?.title ?? file.video, text }] : [];
  }
  let text = fs.readFileSync(full, 'utf8');
  if (file.kind === 'explainer-script') text = plainScript(text);
  const name = file.kind === 'flow' ? `Flow ${file.video}` : file.kind === 'explainer-script' ? `Narration ${file.video}` : path.posix.basename(file.path, '.md');
  return chunkText(text, { title: name }).map((c, i) => ({ ...base, key: `${file.path}#${i}`, title: c.title, text: c.text }));
}

// the whole index: every file, its words, and every video's state
export async function indexRepo(store, root, { dryRun = false, appOf, titleOf = () => undefined } = {}) {
  const ignored = gitIgnored(root, walkRepo(root));
  const files = fileRecords(root, { ignored, appOf });
  const videos = files
    .filter((f) => f.kind === 'video-state')
    .flatMap((f) => {
      const state = readJson(path.join(root, f.path));
      if (!state?.name) return [];
      // and what each state shows went wrong: evidence for the self-learning loop
      return [...videoRecords(state, { title: titleOf(state.name), isPrivate: ignored.has(`videos/${state.name}.json`) || f.private }), ...evidenceFromState(state)];
    });
  const chunks = files.flatMap((f) => chunksOf(root, f));
  const fileSync = await syncRecords(store, files, { dryRun, removeStale: ['file'] });
  const videoSync = await syncRecords(store, videos, { dryRun });
  const chunkSync = await syncRecords(store, chunks, { dryRun, removeStale: ['chunk'] });
  return { files: fileSync, videos: videoSync, chunks: chunkSync };
}
