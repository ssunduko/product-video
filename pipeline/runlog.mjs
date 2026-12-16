// The run journal: what a build did, step by step, so an interrupted build can
// resume on the same machine (build.mjs --resume) instead of starting over.
//
// out/<video>/run.json keeps every run (when, which options, how it ended) and
// the latest state of every step: its inputs (a hash of its arguments, the
// manifest's env, the files it was given and the previous step's outputs), the
// files it wrote (found by what changed in the folders it works in, so no
// stage has to declare them), how it ended and how often it ran. A step can be
// skipped on resume when it finished, its inputs are the same and the files it
// wrote are still as it left them. One step changing makes every step after it
// in the chain run again, because their inputs include its outputs.
//
// out/<video>/run.lock stops a second build of the same video on this machine.
// A lock whose process is gone is stale: the build it belonged to was
// interrupted, and its running step is marked so.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

const HASH_LIMIT = 8 * 1024 * 1024; // larger files (videos) are known by size and time
const JOURNAL = 'run.json';
const LOCK = 'run.lock';
const KEEP_RUNS = 30;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// a file's signature: its content hash, or its size and time when it is large;
// null when it is missing
export function signature(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  if (st.size > HASH_LIMIT) return `stat:${st.size}:${Math.round(st.mtimeMs)}`;
  return sha(fs.readFileSync(file));
}

// the files under the watched places changed at or after `since` (ms);
// a watch is a folder (recursive), { files } (just those files) or
// { dir, prefix } (only that folder's files whose names start with prefix)
export function changedSince(watch, since) {
  const out = [];
  const walk = (dir, prefix, deep) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (deep) walk(full, null, true);
      } else if (e.isFile() && (!prefix || e.name.startsWith(prefix)) && e.name !== JOURNAL && e.name !== LOCK) {
        if (fs.statSync(full).mtimeMs >= since) out.push(full);
      }
    }
  };
  for (const w of watch) {
    if (typeof w === 'string') walk(w, null, true);
    else if (w.files) {
      for (const f of w.files) {
        try {
          if (fs.statSync(f).mtimeMs >= since) out.push(f);
        } catch {}
      }
    } else walk(w.dir, w.prefix, false);
  }
  return [...new Set(out)].sort();
}

// is the process that holds a lock still running (on this machine)?
export function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // it exists, but is not ours to signal
  }
}

// open (or start) the journal of a build folder
export function openJournal(dir, { video, options = {}, now = () => new Date().toISOString(), pid = process.pid } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const jfile = path.join(dir, JOURNAL);
  const lfile = path.join(dir, LOCK);
  let j;
  try {
    j = JSON.parse(fs.readFileSync(jfile, 'utf8'));
  } catch {
    j = { video, runs: [], steps: {}, files: {} };
  }
  j.files ??= {};
  const save = () => fs.writeFileSync(jfile, JSON.stringify(j, null, 2) + '\n');
  let run = null;
  let held = false;

  const self = {
    file: jfile,
    get data() {
      return j;
    },
    get run() {
      return run;
    },

    // take the lock; a live holder refuses, a stale one marks its run interrupted
    lock() {
      let holder = null;
      try {
        holder = JSON.parse(fs.readFileSync(lfile, 'utf8'));
      } catch {}
      if (holder && holder.pid !== pid && alive(holder.pid)) {
        throw new Error(`another build of ${video} is running (process ${holder.pid}, since ${holder.startedAt}); wait for it or stop it`);
      }
      const interrupted = [];
      for (const r of j.runs) {
        if (r.status === 'running') r.status = 'interrupted';
      }
      for (const [key, s] of Object.entries(j.steps)) {
        if (s.status === 'running') {
          s.status = 'interrupted';
          interrupted.push(key);
        }
      }
      fs.writeFileSync(lfile, JSON.stringify({ pid, startedAt: now() }) + '\n');
      held = true;
      const at = now();
      run = { id: `${at.replace(/[:.]/g, '-')}-${pid}`, startedAt: at, status: 'running', options };
      j.runs = [...j.runs, run].slice(-KEEP_RUNS);
      save();
      return { interrupted };
    },

    // a step's inputs: its arguments, env, the files it was given, and the
    // outputs *and inputs* of the step before it in its chain. The inputs carry
    // the whole chain: a step can read an earlier step's files too (compose
    // reads assemble's raw.mp4, not only project's zoom regions), so a change
    // upstream must reach it even when the step in between wrote the same files.
    inputsOf({ args = [], env = {}, files = [], after = null }) {
      const given = [...new Set(files.filter((f) => typeof f === 'string' && path.isAbsolute(f)))].sort()
        .map((f) => [path.basename(f), signature(f)]);
      const prev = after ? [j.steps[after]?.outputsHash ?? null, j.steps[after]?.inputsHash ?? null] : null;
      const envSorted = Object.keys(env).sort().map((k) => [k, env[k]]);
      return sha(JSON.stringify({ args, env: envSorted, given, prev }));
    },

    // may this step be skipped? (it finished, same inputs, its files intact)
    canSkip(key, inputsHash) {
      const s = j.steps[key];
      if (!s || s.status !== 'done' || s.inputsHash !== inputsHash) return false;
      for (const o of s.outputs ?? []) {
        const owner = j.files[o.path]?.step;
        // a file a later step rewrote only has to exist; this step's own must be unchanged
        if (owner && owner !== key) {
          if (!fs.existsSync(o.path)) return false;
        } else if (signature(o.path) !== o.sig) return false;
      }
      return true;
    },

    skip(key) {
      j.steps[key].skippedIn = run.id;
      save();
    },

    start(key, { label, inputsHash, watch = [] }) {
      const prev = j.steps[key];
      j.steps[key] = {
        label,
        status: 'running',
        runId: run.id,
        attempt: (prev?.attempt ?? 0) + 1,
        inputsHash,
        startedAt: now(),
        watch: watch.map((w) => (typeof w === 'string' ? w : { ...w })),
        since: Date.now() - 1000, // file times can lag a little behind the clock
      };
      run.current = key;
      save();
    },

    // record how the step ended and which files it wrote
    finish(key, { ok, error } = {}) {
      const s = j.steps[key];
      // touched since the step began, and different from what the journal last
      // knew of it: a file an earlier step just wrote is not this step's
      s.outputs = changedSince(s.watch ?? [], s.since)
        .map((p) => ({ path: p, sig: signature(p) }))
        .filter((o) => o.sig !== j.files[o.path]?.sig || j.files[o.path]?.step === key);
      for (const o of s.outputs) j.files[o.path] = { step: key, sig: o.sig };
      s.outputsHash = sha(JSON.stringify(s.outputs.map((o) => [path.basename(o.path), o.sig])));
      s.status = ok ? 'done' : 'failed';
      if (error) s.error = String(error).slice(0, 500);
      else delete s.error;
      s.endedAt = now();
      delete s.since;
      delete run.current;
      save();
    },

    // mark the running step interrupted (Ctrl+C) without recording outputs
    interrupt() {
      if (run?.current && j.steps[run.current]) j.steps[run.current].status = 'interrupted';
      if (run) {
        run.status = 'interrupted';
        run.endedAt = now();
        delete run.current;
      }
      save();
      self.release();
    },

    end(status) {
      if (run) {
        run.status = status;
        run.endedAt = now();
        delete run.current;
      }
      save();
      self.release();
    },

    release() {
      if (!held) return;
      try {
        const holder = JSON.parse(fs.readFileSync(lfile, 'utf8'));
        if (holder.pid === pid) fs.rmSync(lfile, { force: true });
      } catch {}
      held = false;
    },
  };
  return self;
}

// the store records of a journal: each run, and each step as it last ran in a
// run (keyed by that run, so the store keeps every run's steps as history)
export function runRecords(j, { app, isPrivate = false, root }) {
  const video = j.video;
  const base = { app, video, private: isPrivate };
  const rel = (p) => (root ? path.relative(root, p).split(path.sep).join('/') : p);
  return [
    ...j.runs.map((r) => ({ type: 'run', key: `${video}@${r.id}`, ...base, status: r.status, at: r.startedAt, data: { endedAt: r.endedAt, options: r.options } })),
    ...Object.entries(j.steps).map(([key, s]) => ({
      type: 'step',
      key: `${video}@${s.runId}/${key}`,
      ...base,
      kind: s.label,
      status: s.status,
      at: s.startedAt,
      data: { step: key, attempt: s.attempt, endedAt: s.endedAt, error: s.error, skippedIn: s.skippedIn, outputs: (s.outputs ?? []).map((o) => rel(o.path)) },
    })),
  ];
}

// ---- room to run a heavy step ----
// compose renders every frame of a take in memory; with too little free memory
// the system kills it partway (take 17's compose died at 75%, and an earlier
// render ran with 1.6 GB free). Before it starts: wait a little for memory to
// free up, then warn and go on anyway. A warning, not a refusal: free memory
// is a rough guide and the render may still fit. Returns { ok, freeMb, waitedS }.
export const COMPOSE_FREE_MB = 3072;
export function waitForMemory({
  needMb = COMPOSE_FREE_MB,
  waitS = 60,
  everyS = 5,
  freeMb = () => Math.round(os.freemem() / 1048576),
  sleep = (s) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s * 1000),
  log = (m) => console.warn(m),
} = {}) {
  let free = freeMb();
  let waited = 0;
  if (free >= needMb) return { ok: true, freeMb: free, waitedS: 0 };
  log(`memory: ${free} MB free, under the ${needMb} MB a render wants; waiting up to ${waitS}s (close other apps to free some)`);
  while (waited < waitS) {
    sleep(everyS);
    waited += everyS;
    free = freeMb();
    if (free >= needMb) {
      log(`memory: ${free} MB free after ${waited}s, going on`);
      return { ok: true, freeMb: free, waitedS: waited };
    }
  }
  log(`memory: still only ${free} MB free after ${waited}s; going on, but the render may be killed partway. If it is, free memory and rerun with --resume`);
  return { ok: false, freeMb: free, waitedS: waited };
}
