// Time across the stages, both ways.
//
// A stage that moves the take's time writes <output>.timemap.json: the
// stretches of its source it kept, each with its speed and where it starts in
// the output (`source` names that source; "capture" is the driver's capture
// clock). assemble.mjs writes one (capture -> take: CUTS_MS and SPEEDS_MS),
// tighten.mjs one (take -> tightened), cards.mjs one (-> carded, with the cards
// and dissolves between its segments). compose, narrate and inserts keep the
// clock of their input. No segments means the stage changed nothing.
//
// Forward: stages after tighten place things by a moment of the take (cards.mjs
// cuts a section card in before a narration line) through mapTime. Back: a time
// read off a finished video, to write a SPEEDS_MS or CUTS_MS range, which are on
// the capture clock: reading the finished video's clock instead put a 4x range
// about 5s early and made two voices overlap.
//
//   node timemap.mjs <video.mp4> <time>    time as seconds or m:ss.s
//
// prints the same moment on every clock back to the capture clock, or which
// card it falls in.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function readTimeMap(video) {
  const file = `${video}.timemap.json`;
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// t in seconds of the source; returns seconds of the output. A moment that
// falls in no segment (past the end) maps from the last one.
export function mapTime(map, t) {
  const segs = map?.segments ?? [];
  if (!segs.length) return t;
  const seg = segs.find((s) => t >= s.from && t < s.to) ?? (t < segs[0].from ? segs[0] : segs[segs.length - 1]);
  return seg.outStart + (t - seg.from) / seg.speed;
}

// The other way: t in seconds of the output; returns seconds of the source, or
// null when the output has no source there (a card, a dissolve, past the end).
export function unmapTime(map, t) {
  const segs = map?.segments ?? [];
  if (!segs.length) return t;
  for (const s of segs) {
    const len = (s.to - s.from) / s.speed;
    if (t >= s.outStart && t < s.outStart + len) return s.from + (t - s.outStart) * s.speed;
  }
  return null;
}

// Where a narration line's speech starts, for qa.mjs's sync check. The plain
// way is a silence ending: a line that follows a pause of 0.3s or more starts
// where that pause ends (`onsets`). Two lines can run together, though, with a
// pause too short for that or none at all, and then the line has no onset of
// its own and passed for out of sync (a line 0.05s from its cue failed). So,
// using the clip lengths already known: when the line before ends less than
// SHORT_GAP_S before this cue, a shorter pause counts (`fineOnsets`, silences of
// 0.05s or more), and with no pause at all the line starts where the line
// before started plus its clip length. Window: from 0.15s before the cue to
// `searchS` after. Returns { t, how } or null; `prev` is { atS, onset, durS }.
export const SHORT_GAP_S = 0.45;
export function lineOnset(atS, { onsets = [], fineOnsets = [], prev = null, searchS = 0.9 } = {}) {
  const inWindow = (t) => t >= atS - 0.15 && t <= atS + searchS;
  const plain = onsets.find(inWindow);
  if (plain != null) return { t: plain, how: 'after a pause' };
  if (!prev?.durS) return null;
  if (atS - (prev.atS + prev.durS) >= SHORT_GAP_S) return null;
  const short = fineOnsets.find(inWindow);
  if (short != null) return { t: short, how: 'after a short pause' };
  if (prev.onset != null && inWindow(prev.onset + prev.durS)) return { t: prev.onset + prev.durS, how: 'at the end of the line before' };
  return null;
}

// '1:05.5' or '65.5' -> 65.5
export function parseClock(text) {
  const m = /^(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(String(text).trim());
  if (!m) throw new Error(`not a time: "${text}" (seconds, or m:ss.s)`);
  return Number(m[1] ?? 0) * 60 + Number(m[2]);
}
export const clock = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;

// Files on the same clock as another (no map of their own): the stage kept its
// input's time. The take video is whichever assemble.mjs wrote a map for.
function sameClockAs(dir, file) {
  if (file.endsWith('-inserted.mp4')) return file.replace(/-inserted\.mp4$/, '.mp4');
  if (file === 'final-narrated.mp4' || file === 'final.mp4') {
    return ['cut.mp4', 'raw.mp4'].find((f) => fs.existsSync(path.join(dir, `${f}.timemap.json`))) ?? null;
  }
  return null;
}

// Follow the maps from `video` back to the capture clock. Returns
// { steps: [{ video, s }], captureMs, inside } where `inside` names the card or
// dissolve the moment falls in (then the chain stops there), and captureMs is
// null when no capture map was found (a take from before the maps existed).
export function traceBack(video, s) {
  const dir = path.dirname(path.resolve(video));
  let file = path.basename(video);
  let t = s;
  const steps = [{ video: file, s: t }];
  for (let hop = 0; hop < 10; hop++) {
    const map = readTimeMap(path.join(dir, file));
    if (!map) {
      const next = sameClockAs(dir, file);
      if (!next) return { steps, captureMs: null, inside: null };
      file = next;
      steps.push({ video: file, s: t });
      continue;
    }
    const back = unmapTime(map, t);
    if (back == null) return { steps, captureMs: null, inside: cardAt(dir, file, t) };
    if (map.source === 'capture') return { steps, captureMs: Math.round(back * 1000), inside: null };
    t = back;
    file = map.source;
    steps.push({ video: file, s: t });
  }
  return { steps, captureMs: null, inside: null };
}

// what a carded video shows where it has no take: a section card by its
// headline, else the intro, the outro or a dissolve
function cardAt(dir, file, t) {
  try {
    const { spans = [] } = JSON.parse(fs.readFileSync(path.join(dir, 'cards', 'sections.json'), 'utf8'));
    const span = spans.find((x) => t >= x.start && t < x.end);
    if (span) return `the section card "${span.headline}"`;
  } catch {
    // no section cards
  }
  const segs = readTimeMap(path.join(dir, file))?.segments ?? [];
  if (segs.length && t < segs[0].outStart) return 'the intro card';
  const last = segs[segs.length - 1];
  if (last && t >= last.outStart + (last.to - last.from) / last.speed) return 'the outro card (or past the end)';
  return 'a dissolve between the take and a card';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [video, at] = process.argv.slice(2);
  if (!video || at == null) {
    console.error('usage: node timemap.mjs <video.mp4> <time>    (time as seconds or m:ss.s)');
    process.exit(1);
  }
  const { steps, captureMs, inside } = traceBack(video, parseClock(at));
  for (const st of steps) console.log(`${st.video.padEnd(44)} ${clock(st.s)}  (${st.s.toFixed(3)}s)`);
  if (inside) console.log(`that moment is in ${inside}: there is no take behind it`);
  else if (captureMs != null) console.log(`capture clock (SPEEDS_MS, CUTS_MS)            ${captureMs} ms`);
  else console.log('no map back to the capture clock (assemble.mjs writes it; re-assemble a take from before it did)');
}
