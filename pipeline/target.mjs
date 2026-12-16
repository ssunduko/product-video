// Target configuration: where a scenario runs and, optionally, how to sign in.
//
// A scenario describes a *flow*; a target describes the *deployment* it runs
// against. Keeping them apart means the same flow records against localhost,
// staging or a customer sandbox by swapping `--target`, and means credentials
// never land in a scenario file.
//
// Resolution, later wins:
//   targets/<name>.json          committed, no secrets
//   targets/<name>.local.json    gitignored, secrets
//   .env                   gitignored, KEY=VALUE for env: references
//   DEMO_APP / DEMO_USERNAME / DEMO_PASSWORD
//
// Any string value may be written as "env:VAR_NAME" and is read from the
// environment at load time.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TARGETS_DIR = path.join(HERE, '..', 'targets');
const ENV_FILE = path.join(HERE, '..', '.env');

const AUTH_MODES = new Set(['none', 'form']);
const AUTH_STARTS = new Set(['signed-out', 'signed-in']);

const KNOWN_KEYS = new Set([
  'name',
  'description',
  'app',
  'startUrl',
  'viewport',
  'pageUrlMatch',
  'blockUrls',
  'hideSelectors',
  'blurSelectors',
  'styles',
  'replaceText',
  'mockResponses',
  'profile',
  'auth',
  'secrets',
]);

const KNOWN_AUTH_KEYS = new Set([
  'mode',
  'start',
  'username',
  'password',
  'selectors',
]);

const KNOWN_AUTH_SELECTORS = new Set([
  'signInLink', // optional: clicked first if the landing page hides the form
  'username',
  'password',
  'submit', // omit to submit with Enter
  'signedIn', // anchor proving the app is loaded after submit
  'userMenu',
  'logoutItem',
  'loginHeading',
]);

// ---- .env ----

// Minimal KEY=VALUE reader. Only fills variables that are not already set, so
// an explicit shell export always wins over the file.
function loadDotEnv(file = ENV_FILE) {
  if (!fs.existsSync(file)) return;

  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;

    const eq = line.indexOf('=');
    if (eq < 1) continue;

    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    let value = line.slice(eq + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

// ---- helpers ----

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function deepMerge(base, over) {
  if (!isPlain(base) || !isPlain(over)) return over === undefined ? base : over;

  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = isPlain(v) && isPlain(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${file} is not valid JSON: ${err.message}`);
  }
}

// Replace "env:VAR" strings with the environment's value. A missing variable
// resolves to null and is recorded, so the error names the variable instead of
// failing later with an empty password.
function resolveEnvRefs(value, missing, trail = []) {
  if (typeof value === 'string') {
    const m = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(value.trim());
    if (!m) return value;

    const found = process.env[m[1]];
    if (found === undefined || found === '') {
      missing.push({ at: trail.join('.'), variable: m[1] });
      return null;
    }
    return found;
  }

  if (Array.isArray(value)) {
    return value.map((v, i) => resolveEnvRefs(v, missing, [...trail, i]));
  }

  if (isPlain(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        resolveEnvRefs(v, missing, [...trail, k]),
      ]),
    );
  }

  return value;
}

// JSON has no comments; keys starting with "//" are the convention used in the
// example targets and are ignored everywhere
function warnUnknown(obj, allowed, where) {
  for (const key of Object.keys(obj ?? {})) {
    if (!key.startsWith('//') && !allowed.has(key)) {
      console.warn(`warning: unknown key "${key}" in ${where} (ignored)`);
    }
  }
}

// ---- load ----

export function targetPathFor(ref) {
  // a ref containing a separator or ending in .json is a path; anything else
  // is a name looked up in targets/
  const pathish = /[\\/]/.test(ref) || ref.endsWith('.json');
  return pathish ? path.resolve(ref) : path.join(TARGETS_DIR, `${ref}.json`);
}

export function listTargets() {
  if (!fs.existsSync(TARGETS_DIR)) return [];
  return fs
    .readdirSync(TARGETS_DIR)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.local.json'))
    .map((f) => f.replace(/\.json$/, ''));
}

/**
 * Load a target by name/path. Returns null when there is nothing to load —
 * no ref and no DEMO_* environment overrides — so callers can treat "no
 * target" as "use whatever the scenario declares".
 */
export function loadTarget(ref) {
  loadDotEnv();

  const envOnly =
    !ref &&
    (process.env.DEMO_APP || process.env.DEMO_USERNAME || process.env.DEMO_PASSWORD);

  if (!ref && !envOnly) return null;

  const sources = [];
  let raw = {};

  if (ref) {
    const base = targetPathFor(ref);
    const local = base.replace(/\.json$/, '.local.json');
    const baseJson = readJson(base);
    const localJson = readJson(local);

    if (!baseJson && !localJson) {
      const known = listTargets();
      throw new Error(
        `target "${ref}" not found (looked for ${base}).` +
          (known.length ? ` Known targets: ${known.join(', ')}` : '') +
          '\nCreate one from targets/signed-in.json, or point at the app with' +
          ' DEMO_APP / DEMO_USERNAME / DEMO_PASSWORD.',
      );
    }

    if (baseJson) sources.push(base);
    if (localJson) sources.push(local);
    raw = deepMerge(baseJson ?? {}, localJson ?? {});
  }

  warnUnknown(raw, KNOWN_KEYS, ref ? path.basename(targetPathFor(ref)) : 'target');
  warnUnknown(raw.auth, KNOWN_AUTH_KEYS, 'target.auth');
  warnUnknown(raw.auth?.selectors, KNOWN_AUTH_SELECTORS, 'target.auth.selectors');

  const missingEnv = [];
  const cfg = resolveEnvRefs(raw, missingEnv);

  // direct environment overrides — the "just point it somewhere" path
  if (process.env.DEMO_APP) {
    cfg.app = process.env.DEMO_APP;
    sources.push('DEMO_APP');
  }
  if (process.env.DEMO_USERNAME) {
    cfg.auth = { ...(cfg.auth ?? {}), username: process.env.DEMO_USERNAME };
    sources.push('DEMO_USERNAME');
  }
  if (process.env.DEMO_PASSWORD) {
    cfg.auth = { ...(cfg.auth ?? {}), password: process.env.DEMO_PASSWORD };
    sources.push('DEMO_PASSWORD');
  }

  const auth = cfg.auth ? normaliseAuth(cfg.auth) : null;

  if (cfg.app && !/^https?:\/\//i.test(cfg.app)) {
    throw new Error(`target app must be an http(s) URL, got "${cfg.app}"`);
  }

  return {
    name: cfg.name ?? (ref ? path.basename(String(ref)).replace(/\.json$/, '') : 'env'),
    description: cfg.description ?? null,
    sources,
    app: cfg.app ?? null,
    startUrl: cfg.startUrl ?? null,
    viewport: cfg.viewport ?? null,
    pageUrlMatch: cfg.pageUrlMatch ?? null,
    blockUrls: cfg.blockUrls ?? [],
    hideSelectors: cfg.hideSelectors ?? [],
    blurSelectors: cfg.blurSelectors ?? [],
    styles: normaliseStyles(cfg.styles),
    replaceText: normaliseReplace(cfg.replaceText),
    mockResponses: normaliseMocks(cfg.mockResponses),
    profile: cfg.profile ?? null,
    secrets: cfg.secrets ?? {},
    auth,
    missingEnv,
  };
}

// styles: extra CSS rules, injected with hideSelectors and blurSelectors, for a
// change hiding cannot make: an account photo drawn as invented initials.
export function normaliseStyles(rules) {
  if (rules === undefined || rules === null) return [];
  if (!Array.isArray(rules) || rules.some((r) => typeof r !== 'string' || !r.trim())) throw new Error('target styles must be an array of non-empty CSS rule strings');
  return rules;
}

// replaceText: [{ from, to, whole? } | { pattern, to }] — real names shown as
// invented ones. `pattern` is a regular expression (source text, matched
// globally), for values only known during the take, such as a meeting link the
// app creates: every match shows as `to`.
export function normaliseReplace(pairs) {
  if (pairs === undefined || pairs === null) return [];
  if (!Array.isArray(pairs)) throw new Error('target replaceText must be an array of { from, to, whole? } or { pattern, to }');
  return pairs.map((p, i) => {
    if (isPlain(p) && typeof p.pattern === 'string' && typeof p.to === 'string') {
      if (!p.pattern) throw new Error(`target replaceText[${i}] has an empty "pattern"`);
      try {
        new RegExp(p.pattern, 'g');
      } catch (e) {
        throw new Error(`target replaceText[${i}] "pattern" is not a valid regular expression: ${e.message}`);
      }
      return { pattern: p.pattern, to: p.to };
    }
    if (!isPlain(p) || typeof p.from !== 'string' || !p.from || typeof p.to !== 'string') {
      throw new Error(`target replaceText[${i}] needs a non-empty "from" (or "pattern") and a "to" string`);
    }
    return { from: p.from, to: p.to, whole: p.whole === true };
  });
}

// mockResponses: [{ url, method?, status?, body | bodyFile, contentType?, delayMs? }]
// answer a request the app makes with a saved response, in the browser only.
// For a beat whose server side is down on the day (an AI endpoint answering
// 502): the take shows the app's own UI drawing a response saved from a working
// run. `url` is a CDP pattern (* and ? wildcards), `bodyFile` a path from the
// repo root (keep a private app's file private), `delayMs` how long the app
// waits first, as the real server would. Nothing reaches the server.
export const REPO_DIR = path.join(HERE, '..');

export function normaliseMocks(list, baseDir = REPO_DIR) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new Error('target mockResponses must be an array of { url, body | bodyFile, ... }');
  return list.map((m, i) => {
    const at = `target mockResponses[${i}]`;
    if (!isPlain(m) || typeof m.url !== 'string' || !m.url) throw new Error(`${at} needs a non-empty "url" pattern`);
    const hasFile = typeof m.bodyFile === 'string' && m.bodyFile.length > 0;
    if ((m.body !== undefined) === hasFile) throw new Error(`${at} needs exactly one of "body" or "bodyFile"`);
    let body;
    if (hasFile) {
      const file = path.resolve(baseDir, m.bodyFile);
      if (!fs.existsSync(file)) throw new Error(`${at} bodyFile not found: ${m.bodyFile}`);
      body = fs.readFileSync(file, 'utf8');
    } else {
      body = typeof m.body === 'string' ? m.body : JSON.stringify(m.body);
    }
    const status = m.status ?? 200;
    if (!Number.isInteger(status) || status < 100 || status > 599) throw new Error(`${at} "status" must be an HTTP status code`);
    const delayMs = m.delayMs ?? 0;
    if (typeof delayMs !== 'number' || delayMs < 0) throw new Error(`${at} "delayMs" must be a number of ms, 0 or more`);
    return {
      url: m.url,
      method: m.method ? String(m.method).toUpperCase() : null,
      status,
      body,
      contentType: m.contentType ?? (/^\s*[[{]/.test(body) ? 'application/json' : 'text/plain'),
      delayMs,
      source: hasFile ? m.bodyFile : 'inline',
    };
  });
}

// A CDP URL pattern (* any run, ? one character) as a regular expression.
export const urlPatternRegex = (pattern) =>
  new RegExp(`^${pattern.split('').map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\/]/g, (x) => `\\${x}`))).join('')}$`);

export const mockFor = (mocks, url, method) =>
  mocks.find((m) => (!m.method || m.method === String(method).toUpperCase()) && urlPatternRegex(m.url).test(url)) ?? null;

// Pauses the requests whose URL matches a mock (CDP Fetch), answers the ones
// that match its method too, and lets every other one through unchanged. The
// answer carries CORS headers for the request's origin: the app's API is
// usually on another host.
export async function installMocks(cdp, mocks, log = () => {}) {
  if (!mocks?.length) return;
  cdp.on('Fetch.requestPaused', async (ev) => {
    const m = mockFor(mocks, ev.request.url, ev.request.method);
    try {
      if (!m) {
        await cdp.send('Fetch.continueRequest', { requestId: ev.requestId });
        return;
      }
      if (m.delayMs) await new Promise((r) => setTimeout(r, m.delayMs));
      const origin = Object.entries(ev.request.headers ?? {}).find(([k]) => k.toLowerCase() === 'origin')?.[1];
      const responseHeaders = [{ name: 'Content-Type', value: m.contentType }];
      if (origin) {
        responseHeaders.push(
          { name: 'Access-Control-Allow-Origin', value: origin },
          { name: 'Access-Control-Allow-Credentials', value: 'true' },
        );
      }
      await cdp.send('Fetch.fulfillRequest', {
        requestId: ev.requestId,
        responseCode: m.status,
        responseHeaders,
        body: Buffer.from(m.body, 'utf8').toString('base64'),
      });
      log(`mocked: ${ev.request.method} ${m.url} -> ${m.status} (${m.source})`);
    } catch (e) {
      log(`mock: ${e.message}`);
    }
  });
  const patterns = [...new Set(mocks.map((m) => m.url))].map((urlPattern) => ({ urlPattern, requestStage: 'Request' }));
  await cdp.send('Fetch.enable', { patterns });
}

// The real values a text still holds: a replaceText `from` (a whole word for a
// `whole` pair) or a `pattern` match. A script or selector must name what the
// take shows, the invented value; a real one fails once the swap runs, after
// live steps may already have happened. Returns [{ index, value }].
export function realValuesIn(text, pairs) {
  const s = String(text ?? '');
  // a `whole` pair swaps only text that is exactly its value (initials, a short
  // tag), so it counts only as a whole quoted string, never inside other words
  const quoted = [...s.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => (m[1] ?? m[2]).trim());
  const hits = [];
  for (const [index, p] of normaliseReplace(pairs).entries()) {
    if (p.pattern) {
      const m = new RegExp(p.pattern).exec(s);
      if (m && m[0]) hits.push({ index, value: m[0], to: p.to });
    } else if (p.whole ? quoted.includes(p.from) : s.includes(p.from)) {
      hits.push({ index, value: p.from, to: p.to });
    }
  }
  return hits;
}

// The real values a script and its selectors file still hold. Comment lines
// (and trailing " # comments") are skipped: they never reach the take.
export function scriptRealValues(script, sidecar, pairs) {
  const out = [];
  String(script ?? '').split(/\r?\n/).forEach((line, i) => {
    if (/^\s*#/.test(line)) return;
    for (const h of realValuesIn(line.replace(/\s#\s.*$/, ''), pairs)) out.push({ where: `line ${i + 1}`, ...h });
  });
  for (const h of realValuesIn(sidecar, pairs)) out.push({ where: 'selectors file', ...h });
  return out;
}

// Is the recording profile ready to record from the start page? What
// `driver.mjs --preflight` saw, judged. A signed-out profile, or one bouncing
// through single sign-on, otherwise fails the take at its first wait or with
// net::ERR_ABORTED, after the build has started. Returns null when ready, else
// what is wrong.
//   gotoError    the start page did not open (its message)
//   startUrl     where the take starts; landedUrl where the page ended up
//   canSignIn    the target can sign in or out itself (auth with selectors)
//   sawLogin     its sign-in screen showed; sawApp the signed-in app showed
//   readySpec    the first screen a take waits for, when there is no auth
export function preflightProblem({ gotoError = null, startUrl, landedUrl, canSignIn = false, sawLogin = false, sawApp = false, readySpec = null }) {
  if (gotoError) return `the start page did not open (${gotoError}); a signed-out profile redirecting through single sign-on fails like this`;
  const host = (u) => {
    try {
      return new URL(u).hostname;
    } catch {
      return null;
    }
  };
  // the same site: an app moving to a regional host of its own domain
  // (app.example.com -> app-eu.example.com) is not a bounce
  const site = (h) => h.split('.').slice(-2).join('.');
  if (host(landedUrl) && host(startUrl) && site(host(landedUrl)) !== site(host(startUrl))) {
    return `the start page sent the browser to another site (${host(landedUrl)}), most likely a sign-in page: the profile is signed out`;
  }
  if (canSignIn) return sawLogin || sawApp ? null : 'neither the sign-in screen nor the signed-in app appeared at the start page';
  if (readySpec && !sawApp) return `the first screen the take waits for (${readySpec}) never appeared: the profile is probably signed out`;
  return null;
}

// Account checks before a take, from a manifest part's "preflight" list: look,
// never touch. A take that depends on the account's state (an AI agent
// answering on the inbox, an after-hours auto-reply, a thread that already holds
// the agent's messages) is ruined by a state nobody can see from the script:
// three takes of a live-agent video failed on the reply side. Each check opens a page
// of the app and looks for one thing:
//   { "open": "/settings/inboxes/{inboxId}", "absent": "<selector>", "warn": "the inbox still has an AI agent on" }
//   { "open": "...", "present": "<selector>", "warn": "..." }
// `open` is a path of the app ({name} filled from the target's secrets);
// `absent` warns if the selector shows, `present` if it does not show within
// `withinS` (default 8). The selectors and pages are the app's, so the checks
// live in the (private) manifest, not here.
// Returns the problems with a check list, or [] when it is good.
export function preflightCheckErrors(checks) {
  if (checks == null) return [];
  if (!Array.isArray(checks)) return ['"preflight" must be a list of checks'];
  const errs = [];
  checks.forEach((c, i) => {
    const at = `preflight[${i}]`;
    if (!c || typeof c !== 'object') return errs.push(`${at} must be an object`);
    if (typeof c.open !== 'string' || !c.open) errs.push(`${at} needs "open": the page to look at`);
    if (('absent' in c) === ('present' in c)) errs.push(`${at} needs one of "absent" or "present": what to look for`);
    else if (typeof (c.absent ?? c.present) !== 'string' || !(c.absent ?? c.present)) errs.push(`${at}: the selector must be a string`);
    if (typeof c.warn !== 'string' || !c.warn) errs.push(`${at} needs "warn": what to say when the check fails`);
    if (c.withinS != null && !(c.withinS > 0 && c.withinS <= 60)) errs.push(`${at}: "withinS" must be 1-60`);
  });
  return errs;
}

// The warnings, given whether each check's selector was seen.
export function preflightCheckWarnings(checks, seen) {
  return (checks ?? []).flatMap((c, i) => ('absent' in c ? seen[i] : !seen[i]) ? [c.warn] : []);
}

// a value shown in a message without giving it away: first character and length
export const maskValue = (v) => `${String(v).slice(0, 1)}${'·'.repeat(Math.max(0, String(v).length - 1))}`;

// Runs in the page, on the element a hover, click or type acts on (driver.mjs
// frameBox; puppeteer serialises it, so it stays self-contained). The box the
// red frame draws round: the element's container when the element is bare text
// inside one (a label in a field, a name in a list row or menu item), so the
// frame surrounds the text and its own box instead of crossing them. A
// container is the nearest ancestor, at most five levels up, that is row-like
// (tr, li, button, link, label, or role row/option/menuitem/button/tab/listitem)
// or draws a box (a border, a background or a shadow), at most four lines of
// the element's height and 95% of the viewport wide. An element that is
// already such a box returns null: framed as it is. Returns the container's
// viewport box { l, t, w, h } and the element's own corner { dl, dt }.
export function frameContainer(node) {
  const nr = node.getBoundingClientRect();
  const clear = (c) => !c || c === 'transparent' || /rgba\(\s*0,\s*0,\s*0,\s*0\s*\)/.test(c);
  const drawsBox = (x) => {
    const cs = getComputedStyle(x);
    const border = ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(cs[`border${s}Width`]) > 0 && !clear(cs[`border${s}Color`]));
    return border || !clear(cs.backgroundColor) || (cs.boxShadow && cs.boxShadow !== 'none');
  };
  const rowLike = (x) => /^(TR|LI|BUTTON|A|LABEL)$/.test(x.tagName) ||
    /^(row|option|menuitem|button|tab|listitem)$/.test(x.getAttribute('role') || '');
  if (rowLike(node) || (drawsBox(node) && nr.width >= 24 && nr.height >= 18)) return null;
  let x = node.parentElement;
  for (let k = 0; k < 5 && x && x !== document.body; k++, x = x.parentElement) {
    const xr = x.getBoundingClientRect();
    if (xr.height > Math.max(nr.height * 4, 72) || xr.width > innerWidth * 0.95) break;
    if (xr.left > nr.left + 1 || xr.top > nr.top + 1 || xr.right < nr.right - 1 || xr.bottom < nr.bottom - 1) continue;
    if (rowLike(x) || drawsBox(x)) return { l: xr.left, t: xr.top, w: xr.width, h: xr.height, dl: nr.left, dt: nr.top };
  }
  return null;
}

// Runs in the page: a repaint, so the screencast sends a fresh frame (driver.mjs
// nudge, after a wait resolves). One 1px, all but transparent pixel in the
// bottom-right corner stays on the page and changes shade on every call. Adding
// a pixel and removing it again was not enough: when no frame was captured in
// between, the page ended as it started and a third of the time nothing was
// sent (the browser test caught it). A pixel that stays changed always differs
// from the last frame sent. Resolves after two animation frames.
export function forceRepaint() {
  return new Promise((done) => {
    let dot = document.getElementById('__pv_repaint');
    if (!dot) {
      dot = document.createElement('div');
      dot.id = '__pv_repaint';
      dot.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;pointer-events:none;z-index:2147483647';
      document.documentElement.appendChild(dot);
    }
    dot.dataset.shade = dot.dataset.shade === '1' ? '2' : '1';
    dot.style.background = `rgba(0,0,0,0.0${dot.dataset.shade})`;
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  });
}

// Runs in the page. Resolves once the element has stopped moving: its box the
// same for 4 animation frames running, or `maxMs` gone. An app often animates a
// scroll of its own (a timeline that expands and scrolls itself into view);
// measured mid-animation, an element looks off screen or covered, and the
// driver's own scroll then fights the app's (two jolts in a take, 2026-11-30).
// Returns how long it waited, in ms.
export function settleBox(node, maxMs = 1000) {
  return new Promise((done) => {
    const t0 = performance.now();
    let last = null;
    let same = 0;
    const tick = () => {
      const r = node.getBoundingClientRect();
      const key = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
      same = key === last ? same + 1 : 0;
      last = key;
      const waited = performance.now() - t0;
      if (same >= 4 || waited >= maxMs) done(Math.round(waited));
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

// Runs in the page. Whether something else is drawn over the element's centre
// (a message box over the last rows of a list, a sticky footer): the driver then
// scrolls it into view before pointing, as it does an element off the screen,
// so a hover or click never lands on whatever covers it. A hit on the element,
// inside it, or on an ancestor (an icon the pointer passes through) is not
// covered. Off-screen elements are the driver's other check, not this one.
export function isCovered(node) {
  const r = node.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + Math.min(r.height / 2, 200);
  if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
  const hit = document.elementFromPoint(x, y);
  return !!hit && hit !== node && !node.contains(hit) && !hit.contains(node);
}

// The driver's dialog handler. An editor that guards unsaved changes (a
// beforeunload handler) raises the browser's "Leave site?" check when the flow
// opens the next page, and the take would hang on it. Leave: a flow only looks,
// so nothing is lost. Only that check is answered: an alert or a confirm is left
// alone, so a script that raises one still fails rather than confirming
// something on the user's behalf. Returns whether it answered.
export async function leaveUnsavedGuard(dialog, log = () => {}) {
  if (dialog.type() !== 'beforeunload') return false;
  log('left a page that guards unsaved changes (beforeunload)');
  await dialog.accept().catch(() => {});
  return true;
}

// Runs in the page (puppeteer serialises it, so it must stay self-contained).
// Shows `to` wherever the app draws `from`, in every text node, as it draws
// and whenever it redraws. Longer `from` first, so "Pat Lane" wins over
// "Text"; `whole` matches only a node whose trimmed text is exactly `from`
// (initials, short words). Only the browser's copy of the page changes:
// nothing is sent to the app.
export function textReplacer(pairs) {
  // patterns first (a whole link before any name inside it), then longer `from` first
  const patterns = pairs.filter((p) => p.pattern).map((p) => ({ re: new RegExp(p.pattern, 'g'), to: p.to }));
  const list = pairs.filter((p) => !p.pattern).sort((a, b) => b.from.length - a.from.length);
  const swap = (t) => {
    for (const p of patterns) {
      p.re.lastIndex = 0;
      if (p.re.test(t)) t = t.replace(p.re, p.to);
    }
    for (const p of list) {
      if (p.whole) { if (t.trim() === p.from) return t.replace(p.from, p.to); }
      else if (t.includes(p.from)) t = t.split(p.from).join(p.to);
    }
    return t;
  };
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA']);
  const fix = (node) => {
    if (node.nodeType === 3) {
      if (node.parentNode && SKIP.has(node.parentNode.nodeName)) return;
      const next = swap(node.nodeValue);
      if (next !== node.nodeValue) node.nodeValue = next;
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
    if (SKIP.has(node.nodeName)) return;
    const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) fix(n);
  };
  // Input values are not text nodes (a contact's Phone field). The app writes
  // them through the `value` setter, so the setter is wrapped: the invented
  // value is what lands, with no frame of the real one in between (take 5 of
  // an earlier take flashed a real number while a 150ms timer was the
  // only swap). The timer stays for values set any other way. Never a
  // password, never the field being typed in. Only the shown value changes;
  // nothing is typed or saved.
  const proto = typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null;
  const desc = proto && Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc?.set && !desc.set.__demoReplace) {
    const set = function (v) {
      const swapped = this.type === 'password' || this === document.activeElement ? v : swap(String(v ?? ''));
      return desc.set.call(this, swapped);
    };
    set.__demoReplace = true;
    Object.defineProperty(proto, 'value', { ...desc, set });
  }
  const fixInputs = () => {
    for (const el of document.querySelectorAll('input')) {
      if (el.type === 'password' || el === document.activeElement) continue;
      const next = swap(el.value);
      if (next !== el.value) el.value = next;
    }
  };
  // Text that CSS draws from an attribute (`content: attr(data-name)`) is not
  // a text node: some apps draw a contact's avatar initials that way, and
  // a take showed the real initials next to the invented name. Those attributes
  // are swapped too, as they are set.
  const ATTRS = ['data-name'];
  const fixAttrs = (el) => {
    if (el?.nodeType !== 1 || typeof el.getAttribute !== 'function') return;
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v == null) continue;
      const next = swap(v);
      if (next !== v) el.setAttribute(a, next);
    }
  };
  const fixAttrsUnder = (node) => {
    if (node?.nodeType !== 1 && node?.nodeType !== 9) return;
    if (node.nodeType === 1) fixAttrs(node);
    node.querySelectorAll?.(ATTRS.map((a) => `[${a}]`).join(',')).forEach(fixAttrs);
  };
  const start = () => {
    if (!document.documentElement || document.documentElement.__demoReplace) return;
    document.documentElement.__demoReplace = true;
    fix(document.documentElement);
    fixAttrsUnder(document.documentElement);
    fixInputs();
    setInterval(fixInputs, 150);
    new MutationObserver((ms) => {
      for (const m of ms) {
        if (m.type === 'characterData') fix(m.target);
        else if (m.type === 'attributes') fixAttrs(m.target);
        else m.addedNodes.forEach((n) => { fix(n); fixAttrsUnder(n); });
      }
    }).observe(document.documentElement, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS,
    });
  };
  start();
  document.addEventListener('DOMContentLoaded', start);
}

function normaliseAuth(auth) {
  const mode = auth.mode ?? (auth.username ? 'form' : 'none');
  if (!AUTH_MODES.has(mode)) {
    throw new Error(
      `target.auth.mode must be one of ${[...AUTH_MODES].join(', ')}, got "${mode}"`,
    );
  }

  const start = auth.start ?? 'signed-out';
  if (!AUTH_STARTS.has(start)) {
    throw new Error(
      `target.auth.start must be one of ${[...AUTH_STARTS].join(', ')}, got "${start}"`,
    );
  }

  return {
    mode,
    start,
    username: auth.username ?? null,
    password: auth.password ?? null,
    selectors: auth.selectors ?? {},
  };
}

// ---- reporting ----

// Usernames appear on camera during an on-camera login, so they are printed as
// given. Passwords are never printed, not even partially.
export function describeTarget(t) {
  if (!t) return 'target: none (using the scenario\'s own APP)';

  const lines = [
    `target: ${t.name}${t.description ? ` — ${t.description}` : ''}`,
    `  app: ${t.app ?? '(from scenario)'}`,
    `  from: ${t.sources.length ? t.sources.join(', ') : '(defaults)'}`,
  ];

  if (t.auth && t.auth.mode !== 'none') {
    lines.push(
      `  auth: ${t.auth.mode}, start ${t.auth.start}, user ${t.auth.username ?? '(not set)'}` +
        `, password ${t.auth.password ? '********' : '(not set)'}`,
    );
  }

  return lines.join('\n');
}

// Thrown when a flow actually needs credentials, not at load time — a target
// without a password is fine until something tries to sign in with it.
export function requireCredentials(t) {
  const missingList = (t?.missingEnv ?? [])
    .map((m) => `${m.variable} (for ${m.at})`)
    .join(', ');

  const hint =
    (missingList ? `\nUnset environment variables: ${missingList}.` : '') +
    '\nSupply them in targets/<name>.local.json, .env, or as' +
    ' DEMO_USERNAME / DEMO_PASSWORD.';

  if (!t?.auth || t.auth.mode !== 'form') {
    throw new Error(
      'this flow signs in, but the target has no auth block (auth.mode "form").' + hint,
    );
  }
  if (!t.auth.username) throw new Error('target auth.username is not set.' + hint);
  if (!t.auth.password) throw new Error('target auth.password is not set.' + hint);

  return t.auth;
}
