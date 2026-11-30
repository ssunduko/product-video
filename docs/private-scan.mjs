// Private-name scan of what is about to be committed (the pre-commit hook runs
// it). The repo is public; private apps live beside it, gitignored. Every line
// a commit adds is checked for:
//   - what this machine knows is private: the names of gitignored targets, the
//     hosts they open, the real values their replaceText swaps out; the names
//     of gitignored apps (memory/features/<app>/), videos and explainers; the
//     id-like values in .env (keys, tokens, voice and channel ids, URLs); the
//     person's own email (MEMORY_USER, git user.email);
//   - any email address outside example and no-reply domains, and any
//     real-looking US phone number (555-01xx, reserved for fiction, is fine).
// Hits are printed masked (first character and length), never in full.
//
//   node docs/private-scan.mjs [--root <repo>]    exit 1 on any hit
//
// CI has none of the private files, so the scan belongs here, before the
// commit; it adds no check to CI.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const git = (root, args, input) => spawnSync('git', args, { cwd: root, encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024 });
const ignored = (root, rels) => {
  if (!rels.length) return new Set();
  return new Set((git(root, ['check-ignore', '--stdin'], rels.join('\n')).stdout ?? '').split(/\r?\n/).filter(Boolean));
};
const list = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};

// the private terms on this machine: [{ kind, value }]
export function privateTerms(root, env = process.env) {
  const terms = [];
  const add = (kind, value) => {
    const v = String(value ?? '').trim();
    if (v.length >= 4) terms.push({ kind, value: v });
  };
  const rel = (d, f) => `${d}/${f}`;

  // gitignored targets: their name, the host they open, the real values they swap
  const targets = list(path.join(root, 'targets')).filter((f) => f.endsWith('.json')).map((f) => rel('targets', f));
  for (const t of ignored(root, targets)) {
    add('private target', path.basename(t, '.json'));
    const cfg = readJson(path.join(root, t)) ?? {};
    for (const url of [cfg.app, cfg.startUrl].filter((u) => typeof u === 'string' && /^https?:/.test(u))) add('private host', new URL(url).hostname);
    for (const p of Array.isArray(cfg.replaceText) ? cfg.replaceText : []) {
      // a long real value; short `whole` ones (initials, a tag) match ordinary words
      if (typeof p?.from === 'string' && !p.whole && p.from.length >= 5) add('real value', p.from);
    }
  }
  // gitignored apps, videos and explainers: their names
  // a folder is reported as ignored only with its trailing slash
  const apps = list(path.join(root, 'memory', 'features')).map((d) => `${rel('memory/features', d)}/`);
  for (const a of ignored(root, apps)) add('private app', path.basename(a));
  const videos = list(path.join(root, 'videos')).filter((f) => f.endsWith('.json')).map((f) => rel('videos', f));
  for (const v of ignored(root, videos)) add('private video', path.basename(v, '.json'));
  const explainers = list(path.join(root, 'explainers')).map((d) => `${rel('explainers', d)}/`);
  for (const e of ignored(root, explainers)) add('private video', path.basename(e));

  // id-like values from .env: keys, tokens, voice and channel ids, locations
  const envFile = path.join(root, '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*"?([^"#\s][^"#]*?)"?\s*$/.exec(line);
      if (!m || !/(KEY|TOKEN|SECRET|PASSWORD|VOICE|URL|DEST|CHANNEL|SOURCE|USER)/.test(m[1])) continue;
      const v = m[2].trim();
      if (/^https?:\/\//.test(v)) {
        add('private location', new URL(v).hostname === 'drive.google.com' ? v.replace(/[?#].*$/, '').split('/').pop() : new URL(v).hostname);
      } else if (v.length >= 12 || /@/.test(v)) add(/(KEY|TOKEN|SECRET|PASSWORD)/.test(m[1]) ? 'secret' : 'private id', v);
      else if (m[1] === 'FEATURE_SOURCE_APP') add('private app', v);
    }
  }
  for (const v of [env.MEMORY_USER, git(root, ['config', 'user.email']).stdout]) if (v && /@/.test(v)) add('own email', v);

  // longest first, so a name wins over a part of it; no duplicates
  const seen = new Set();
  return terms.filter((t) => !seen.has(t.value.toLowerCase()) && seen.add(t.value.toLowerCase())).sort((a, b) => b.value.length - a.value.length);
}

const ALLOWED_EMAIL = /@(example\.(com|org|net)|[\w-]+\.example|anthropic\.com|users\.noreply\.github\.com)$/i;
// written as a phone number: (ddd) ddd-dddd or ddd-ddd-dddd (spaces or dots
// too). Ten bare digits are left alone: in code they are ids and limits
// (a z-index of 2147483647), not numbers anyone dials.
const PHONE = /(?:\+?1[\s.-]?)?(?:\((\d{3})\)\s?|\b(\d{3})[\s.-])(\d{3})[\s.-](\d{4})\b/g;

// the added lines of a staged diff: [{ file, line, text }]
export function addedLines(diff) {
  const out = [];
  let file = null;
  let line = 0;
  for (const raw of String(diff).split(/\r?\n/)) {
    if (raw.startsWith('+++ ')) file = raw.slice(4).replace(/^b\//, '');
    else if (raw.startsWith('@@')) line = Number(/\+(\d+)/.exec(raw)?.[1] ?? 0);
    else if (raw.startsWith('+')) out.push({ file, line: line++, text: raw.slice(1) });
    else if (!raw.startsWith('-')) line++;
  }
  return out;
}

export const mask = (v) => `${String(v).slice(0, 1)}${'·'.repeat(Math.max(0, String(v).length - 1))}`;

// what in those lines is private: [{ file, line, kind, value }]
export function scanLines(lines, terms) {
  const hits = [];
  for (const l of lines) {
    if (l.file === '/dev/null') continue;
    const lower = l.text.toLowerCase();
    for (const t of terms) if (lower.includes(t.value.toLowerCase())) hits.push({ file: l.file, line: l.line, kind: t.kind, value: t.value });
    for (const m of l.text.matchAll(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g)) {
      if (!ALLOWED_EMAIL.test(m[0]) && !hits.some((h) => h.file === l.file && h.line === l.line && h.value.toLowerCase() === m[0].toLowerCase())) {
        hits.push({ file: l.file, line: l.line, kind: 'email', value: m[0] });
      }
    }
    for (const m of l.text.matchAll(PHONE)) {
      // 555-01xx is reserved for fiction; an area code starts 2-9
      const [area, exchange, line] = [m[1] ?? m[2], m[3], m[4]];
      if (!(exchange === '555' && line.startsWith('01')) && /^[2-9]/.test(area)) hits.push({ file: l.file, line: l.line, kind: 'phone number', value: m[0] });
    }
  }
  return hits;
}

export function scanStaged(root, env = process.env) {
  const diff = git(root, ['diff', '--cached', '-U0', '--no-color', '--no-ext-diff', '--diff-filter=ACMR']).stdout ?? '';
  return scanLines(addedLines(diff), privateTerms(root, env));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const i = process.argv.indexOf('--root');
  const root = path.resolve(i > 0 ? process.argv[i + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const hits = scanStaged(root);
  if (!hits.length) {
    console.log('private scan passed: nothing private in the staged lines');
  } else {
    console.error(`private scan FAILED: ${hits.length} private value(s) in the staged lines (shown masked):`);
    for (const h of hits) console.error(`- ${h.file}:${h.line}  ${h.kind} "${mask(h.value)}"`);
    console.error('The repo is public: use a generic word or an invented value, or keep the file private (.git/info/exclude).');
    process.exit(1);
  }
}
