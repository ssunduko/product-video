// Explainer videos: diagrams that build themselves in time, shot by shot.
// Each shot is a diagram spec (diagram.mjs) whose elements carry "at" and "out"
// times instead of steps. Every element arrives on its cue: arrows draw along
// their path, shapes pop in, a group's band grows to take in each member, and a
// badge pops onto its shape. Shots dissolve into each other. The result is a
// silent H.264 MP4; the narration and music are laid under it by later stages.
//
//   node explainer.mjs <explainer.json> [-o <out.mp4>] [--timing <timing.json>]
//                      [--audio <narration.m4a>] [--size 1920x1080] [--fps 30]
//
// voiceover.mjs writes the timing and the narration from the script; with
// --audio the narration is laid under the pictures (AAC), else the MP4 is silent.
//   node explainer.mjs <explainer.json> --frame <seconds> -o <still.png> [--timing ...]
//
//   --check <report.json>   the layout gate, before any frame is encoded: shapes
//                           that overlap, run off the frame, a badge on another
//                           shape (FAIL); an arrow label on a shape, a shape on a
//                           band it is not in (WARN). Exits 1 on a FAIL.
//   --stills <dir>          after rendering: each shot half way and at its end,
//                           and sheet.png with all of them, for the visual review
//
// Spec (explainers/<name>/explainer.json):
//   { "theme": "light",                // every shot's default (light | brand)
//     "look": "sketch3d",              // every shot's default (flat | sketch3d)
//     "transition": 0.5,               // dissolve between shots, seconds
//     "camera": { "maxZoom": 1.5 },    // or false: no camera moves anywhere
//     "shots": [
//       { "id": "flow",
//         "sections": ["brand", "csp"], // narration sections it covers (with --timing)
//         "duration": 6,                // or a fixed length, without narration
//         "hold": 1.5,                  // last shot only: seconds kept after the voice
//         "camera": false,              // this shot stays wide
//         ...a diagram spec: "title", "layout", "nodes", "edges", "groups", "badges", "chart"
//         // each element takes "at" (arrives), "out" (leaves) and "dur" (entrance
//         // seconds), and "camera": false to keep the camera from moving to it; a
//         // node's "moves" ([{ x, y, at, dur }]) glide it to new centres in turn
//       } ] }
//
// The camera: each shot starts wide. Elements arriving within a second of each
// other are one beat; on a beat that stays on screen 2 s or more the camera eases
// in to frame it whole (up to maxZoom), together with the beats of the next 4 s
// when they fit, so they land in view; on a short beat that lands outside
// the view it eases back out. Before the shot ends it pulls back, so the last
// frame shows the whole picture.
//
// Times ("at", "out") count from the shot's start:
//   2.5          seconds
//   -1           already there when the shot starts, with no entrance
//   "#review"    the [#review] marker in the narration (needs --timing)
//   "register"   when that word or phrase is spoken in the shot; "register#2" the
//                second time (needs --timing with words)
//   "#review+0.4" any of these cues, that many seconds later
//
// Timing (--timing):
//   { "sections": { "brand": { "start": 0, "end": 5.2 } },
//     "marks": { "review": 7.9 },
//     "words": [ { "text": "register", "start": 8.1, "end": 8.5 } ],
//     "duration": 61.4 }               // optional; else the last shot's end

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { normaliseDiagram, layoutDiagram, drawDiagram, preloadImages } from './diagram.mjs';

const FFMPEG = process.env.FFMPEG || 'ffmpeg';

// Entrance lengths in seconds, by kind of element; "dur" overrides.
export const ENTER = { node: 0.5, edge: 0.7, group: 0.5, badge: 0.35, chart: 0.8, mark: 0.6, item: 0.9, move: 0.8 };
export const EXIT_S = 0.45;

export function normaliseExplainer(spec) {
  if (!spec || typeof spec !== 'object') throw new Error('explainer: the spec must be an object');
  if (!Array.isArray(spec.shots) || !spec.shots.length) throw new Error('explainer: the spec needs "shots"');
  const ids = new Set();
  const shots = spec.shots.map((s, i) => {
    if (!s.id) throw new Error(`explainer: shot ${i + 1} has no id`);
    if (ids.has(s.id)) throw new Error(`explainer: two shots are called "${s.id}"`);
    ids.add(s.id);
    if (s.duration != null && !(s.duration > 0)) throw new Error(`explainer: shot "${s.id}" duration must be > 0`);
    let d;
    try {
      d = normaliseDiagram({ theme: spec.theme, look: spec.look, ...s });
    } catch (e) {
      throw new Error(`explainer: shot "${s.id}": ${e.message.replace(/^diagram: /, '')}`);
    }
    return { id: s.id, sections: s.sections ?? [], duration: s.duration ?? null, hold: s.hold ?? 0, camera: s.camera !== false, d };
  });
  const transition = spec.transition ?? 0.5;
  if (!(transition >= 0)) throw new Error('explainer: transition must be >= 0');
  let camera = { ...CAMERA };
  if (spec.camera === false) camera = null;
  else if (spec.camera != null) {
    if (typeof spec.camera !== 'object') throw new Error('explainer: camera must be false or { "maxZoom": n }');
    const z = spec.camera.maxZoom ?? CAMERA.maxZoom;
    if (!(z >= 1 && z <= 3)) throw new Error('explainer: camera maxZoom must be between 1 and 3');
    camera.maxZoom = z;
  }
  return { transition, camera, shots };
}

// When each shot starts and ends in the video. With narration timing a shot
// spans its sections, from the first one's start to the next shot's start; the
// first starts at 0 and the last keeps its hold. Without, shots play their
// durations one after another.
export function shotSpans(x, timing = null) {
  const spans = [];
  if (timing?.sections) {
    for (const s of x.shots) {
      if (!s.sections.length) throw new Error(`explainer: shot "${s.id}" names no narration sections`);
      const secs = s.sections.map((name) => {
        const sec = timing.sections[name];
        if (!sec) throw new Error(`explainer: shot "${s.id}" section "${name}" is not in the narration (sections: ${Object.keys(timing.sections).join(', ')})`);
        return sec;
      });
      spans.push({ id: s.id, start: Math.min(...secs.map((t) => t.start)), end: Math.max(...secs.map((t) => t.end)) });
    }
    for (let i = 1; i < spans.length; i++) {
      if (spans[i].start < spans[i - 1].start) throw new Error(`explainer: shot "${spans[i].id}" starts before "${spans[i - 1].id}"; list shots in narration order`);
      spans[i - 1].end = spans[i].start;
    }
    spans[0].start = 0;
    const last = spans[spans.length - 1];
    last.end = Math.max(last.end + x.shots[x.shots.length - 1].hold, timing.duration ?? 0);
  } else {
    let t = 0;
    for (const s of x.shots) {
      if (!s.duration) throw new Error(`explainer: shot "${s.id}" needs a "duration" (or give --timing with its sections)`);
      spans.push({ id: s.id, start: t, end: t + s.duration });
      t += s.duration;
    }
  }
  return spans;
}

export const normWord = (w) => String(w).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// A time ("at"/"out") in seconds from the shot's start; -1 means "already there".
export function resolveTime(v, { start = 0, end = Infinity, marks = {}, words = [] } = {}, what = 'a time') {
  if (typeof v === 'number') {
    if (v === -1 || v >= 0) return v;
    throw new Error(`explainer: ${what} ${v} must be -1 or >= 0`);
  }
  if (typeof v !== 'string' || !v.trim()) throw new Error(`explainer: ${what} must be seconds, "#marker" or a spoken word`);
  // "#marker+0.3" or "word+0.3": that cue, a moment later
  const off = v.match(/^(.+?)\+(\d+(?:\.\d+)?)$/);
  if (off) return resolveTime(off[1], { start, end, marks, words }, what) + Number(off[2]);
  if (v.startsWith('#')) {
    const name = v.slice(1);
    if (!(name in marks)) {
      const known = Object.keys(marks);
      throw new Error(`explainer: ${what} "${v}": no [${v}] marker in the narration${known.length ? ` (markers: ${known.map((m) => `#${m}`).join(', ')})` : ''}`);
    }
    return Math.max(0, marks[name] - start);
  }
  const m = v.match(/^(.*?)#(\d+)$/);
  const phrase = (m ? m[1] : v).split(/\s+/).map(normWord).filter(Boolean);
  const nth = m ? Number(m[2]) : 1;
  const inShot = words.filter((w) => w.start >= start - 1e-6 && w.start < end);
  const hits = [];
  for (let i = 0; i + phrase.length <= inShot.length; i++) {
    if (phrase.every((p, j) => normWord(inShot[i + j].text) === p)) hits.push(inShot[i].start);
  }
  if (hits.length < nth) {
    const said = [...new Set(inShot.map((w) => normWord(w.text)).filter(Boolean))];
    const near = said.filter((w) => w.startsWith(phrase[0]?.slice(0, 3) ?? '')).slice(0, 6);
    throw new Error(
      `explainer: ${what} "${v}" is not spoken${nth > 1 ? ` ${nth} times` : ''} in this shot` +
        (said.length ? ` (closest: ${(near.length ? near : said.slice(0, 8)).join(', ')})` : ' (no word timing: give --timing with words)'),
    );
  }
  return Math.max(0, hits[nth - 1] - start);
}

// Every element of a shot with its kind, so each gets its entrance length.
function elementsOf(d) {
  return [
    ...d.nodes.map((el) => ['node', el, `node "${el.id}"`]),
    ...d.edges.map((el) => ['edge', el, `edge ${el.from}>${el.to}`]),
    ...d.groups.map((el, i) => ['group', el, `group ${el.label ? `"${el.label}"` : i + 1}`]),
    ...d.badges.map((el) => ['badge', el, `badge "${el.text}"`]),
    ...d.marks.map((el) => ['mark', el, `${el.type} on "${el.on}"`]),
    ...d.nodes.flatMap((n) => n.moves.map((el, j) => ['move', el, `node "${n.id}" move ${j + 1}`])),
    ...(d.split?.items ?? []).map((el, i) => ['item', el, `list item ${i + 1}`]),
    ...(d.chart ? [['chart', d.chart, 'chart']] : []),
  ];
}

// Resolves every element's times once: Map element -> { at, out, dur }.
export function shotTimes(shot, span, timing = {}) {
  const ctx = { start: span.start, end: span.end, marks: timing?.marks ?? {}, words: timing?.words ?? [] };
  const times = new Map();
  for (const [kind, el, name] of elementsOf(shot.d)) {
    const at = resolveTime(el.at ?? 0, ctx, `shot "${shot.id}" ${name} "at"`);
    const out = el.out == null ? null : resolveTime(el.out, ctx, `shot "${shot.id}" ${name} "out"`);
    if (out != null && out !== -1 && at !== -1 && out <= at) throw new Error(`explainer: shot "${shot.id}" ${name} leaves (${out.toFixed(2)}s) before it arrives (${at.toFixed(2)}s)`);
    const dur = el.dur ?? ENTER[kind];
    if (!(dur > 0)) throw new Error(`explainer: shot "${shot.id}" ${name} "dur" must be > 0`);
    times.set(el, { at, out, dur });
  }
  return times;
}

// How far an element has arrived (p) and how visible it still is (a) at t.
export function progressAt({ at, out, dur }, t) {
  const p = at === -1 ? 1 : Math.max(0, Math.min(1, (t - at) / dur));
  const a = out == null ? 1 : Math.max(0, Math.min(1, 1 - (t - out) / EXIT_S));
  return { p, a };
}

// ---- camera ----
export const CAMERA = {
  maxZoom: 1.5, // closest it comes
  minZoom: 1.15, // closer than wide by less than this is not worth a move
  beatS: 1.0, // arrivals this close together are one beat
  lookS: 4.0, // a view also takes in beats arriving this soon after, if they fit
  minHoldS: 2.0, // a beat must stay this long to be moved in on
  moveS: 0.9, // one move
  leadS: 0.2, // moves start this much before the beat
  pullS: 1.2, // the pull back at the end
  settleS: 0.4, // held wide at the end of the shot
  pad: 90, // pixels (of 1920) kept round what is framed
};

const unionBox = (a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const insideBox = (a, r) => a.x0 >= r.x0 - 0.5 && a.y0 >= r.y0 - 0.5 && a.x1 <= r.x1 + 0.5 && a.y1 <= r.y1 + 0.5;
const sameBox = (a, b) => Math.abs(a.x0 - b.x0) + Math.abs(a.y0 - b.y0) + Math.abs(a.x1 - b.x1) + Math.abs(a.y1 - b.y1) < 1;

// The view that frames a box whole: padded, no closer than maxZoom, the shape
// of the frame, inside the frame.
export function fitRect(box, W, H, { maxZoom = CAMERA.maxZoom, pad = CAMERA.pad } = {}) {
  const p = (pad * W) / 1920;
  let w = Math.max(box.x1 - box.x0 + 2 * p, W / maxZoom);
  let h = Math.max(box.y1 - box.y0 + 2 * p, H / maxZoom);
  if (w / h > W / H) h = (w * H) / W;
  else w = (h * W) / H;
  if (w >= W || h >= H) return { x0: 0, y0: 0, x1: W, y1: H };
  const cx = Math.min(Math.max((box.x0 + box.x1) / 2, w / 2), W - w / 2);
  const cy = Math.min(Math.max((box.y0 + box.y1) / 2, h / 2), H - h / 2);
  return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
}

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

// Where the camera looks at shot time t: the latest move, eased.
export function cameraAt(moves, t, W, H) {
  let r = { x0: 0, y0: 0, x1: W, y1: H };
  for (const m of moves) {
    if (t < m.t0) break;
    if (t >= m.t1) { r = m.to; continue; }
    const e = easeInOut((t - m.t0) / (m.t1 - m.t0));
    r = { x0: m.from.x0 + (m.to.x0 - m.from.x0) * e, y0: m.from.y0 + (m.to.y0 - m.from.y0) * e, x1: m.from.x1 + (m.to.x1 - m.from.x1) * e, y1: m.from.y1 + (m.to.y1 - m.from.y1) * e };
  }
  return r;
}

const overlapsBox = (a, r) => a.x0 < r.x1 && a.x1 > r.x0 && a.y0 < r.y1 && a.y1 > r.y0;

// The moves of one shot. events: [{ at, box }], the arrivals the camera may move
// to (shot seconds); duration: the shot's length; whole: [{ at, out, box }],
// everything a view must never cut in half while it is on screen (at -1: there
// from the start). Returns [{ t0, t1, from, to }] in time order.
export function planCamera(events, duration, W, H, opts = {}, whole = []) {
  const o = { ...CAMERA, ...opts };
  // in view means clear of its edge by half the padding, border and shadow included
  const m = (o.pad * W) / 1920 / 2;
  const inView = (a, r) => insideBox({ x0: a.x0 - m, y0: a.y0 - m, x1: a.x1 + m, y1: a.y1 + m }, r);
  // a view of box, grown until nothing on screen at time t is cut by its edge
  const frameWhole = (box, t) => {
    let r = fitRect(box, W, H, o);
    for (let n = 0; n < 8; n++) {
      const cut = whole.filter((s) => (s.at === -1 || s.at <= t) && (s.out == null || s.out > t) && overlapsBox(s.box, r) && !inView(s.box, r));
      if (!cut.length) break;
      box = cut.reduce((a, s) => unionBox(a, s.box), box);
      r = fitRect(box, W, H, o);
    }
    return r;
  };
  const full = { x0: 0, y0: 0, x1: W, y1: H };
  if (duration < o.moveS + o.pullS + o.settleS + o.minHoldS) return [];
  const beats = [];
  for (const ev of [...events].sort((a, b) => a.at - b.at)) {
    const last = beats[beats.length - 1];
    if (last && ev.at - last.at <= o.beatS) last.box = unionBox(last.box, ev.box);
    else beats.push({ at: ev.at, box: ev.box });
  }
  const pullAt = duration - o.settleS - o.pullS;
  const moves = [];
  let cur = full;
  let free = 0;
  beats.forEach((b, i) => {
    const t0 = Math.max(b.at - o.leadS, free);
    if (t0 + o.moveS > pullAt) return;
    // already in a close view: stay, rather than chase every arrival
    if (!sameBox(cur, full) && inView(b.box, cur)) return;
    const holdUntil = (j) => Math.min(beats[j]?.at ?? pullAt, pullAt) - t0;
    const zoomOf = (r) => W / (r.x1 - r.x0);
    // frame the beat with those that follow it closely, while they all fit close up,
    // so the next arrivals land inside the view instead of off its edge
    let box = b.box;
    let j = i + 1;
    while (beats[j] && beats[j].at - b.at <= o.lookS) {
      const u = unionBox(box, beats[j].box);
      if (zoomOf(fitRect(u, W, H, o)) < o.minZoom) break;
      box = u;
      j++;
    }
    const target = frameWhole(box, t0 + holdUntil(j) - 0.01);
    let to = null;
    if (zoomOf(target) >= o.minZoom && holdUntil(j) >= o.minHoldS) to = target;
    else if (!inView(b.box, cur)) to = full;
    if (!to || sameBox(to, cur)) return;
    moves.push({ t0, t1: t0 + o.moveS, from: cur, to });
    cur = to;
    free = t0 + o.moveS;
  });
  if (!sameBox(cur, full)) {
    const t0 = Math.max(free, pullAt);
    moves.push({ t0, t1: Math.min(t0 + o.pullS, duration - 0.05), from: cur, to: full });
  }
  return moves;
}

// Lays out every shot and resolves its times. Returns a drawer:
// draw(ctx, T) paints the frame at video time T.
export function prepareExplainer(spec, { timing = null, width = 1920, height = 1080 } = {}) {
  const x = normaliseExplainer(spec);
  const spans = shotSpans(x, timing);
  const scratch = createCanvas(width, height).getContext('2d');
  const shots = x.shots.map((s, i) => {
    const L = layoutDiagram(s.d, scratch, { width, height });
    const times = shotTimes(s, spans[i], timing);
    let moves = [];
    // a split keeps still: its list is read, not toured
    if (x.camera && s.camera && !s.d.split) {
      const events = [];
      const whole = [];
      const edges = new Set(s.d.edges);
      for (const [el, tm] of times) {
        if (!L.boxes?.has(el)) continue;
        if (tm.at >= 0 && el.camera !== false) events.push({ at: tm.at, box: L.boxes.get(el) });
        // an arrow line may run off the edge of a view; shapes, bands, tags and
        // the arrow's label may not
        if (!edges.has(el)) whole.push({ at: tm.at, out: tm.out, box: L.boxes.get(el) });
        else if (L.boxes.labels?.has(el)) whole.push({ at: tm.at, out: tm.out, box: L.boxes.labels.get(el) });
      }
      // nor the shot's title
      if (s.d.title && L.heading?.titleY != null) {
        const k0 = width / 1920;
        const bottom = (L.heading.subtitleY ?? L.heading.titleY) + (L.heading.subtitleY != null ? 56 : 84) * k0;
        whole.push({ at: -1, out: null, box: { x0: L.area.x, y0: L.heading.titleY, x1: width - L.area.x, y1: bottom } });
      }
      moves = planCamera(events, spans[i].end - spans[i].start, width, height, x.camera, whole);
    }
    return { ...s, span: spans[i], L, times, moves };
  });
  const duration = spans[spans.length - 1].end;
  const off = createCanvas(width, height);
  const offCtx = off.getContext('2d');

  // where a moving node has got to: its moves in turn, each eased from the last
  const motionOf = (shot, t) => (n) => {
    if (!n?.moves?.length) return null;
    const base = shot.L.pos.get(n.id);
    let x = base.x;
    let y = base.y;
    for (const mv of n.moves) {
      const { p } = progressAt(shot.times.get(mv), t);
      if (p <= 0) break;
      const e = easeInOut(p);
      const tx = (mv.x * width) / 1920;
      const ty = (mv.y * height) / 1080;
      x += (tx - x) * e;
      y += (ty - y) * e;
    }
    return { dx: x - base.x, dy: y - base.y };
  };
  const drawShot = (c, shot, T) => {
    const t = T - shot.span.start;
    const r = cameraAt(shot.moves, t, width, height);
    const z = width / (r.x1 - r.x0);
    c.setTransform(z, 0, 0, z, -r.x0 * z, -r.y0 * z);
    drawDiagram(c, shot.d, shot.L, (el) => progressAt(shot.times.get(el), t), motionOf(shot, t));
    c.setTransform(1, 0, 0, 1, 0, 0);
  };
  const draw = (ctx, T) => {
    let i = shots.length - 1;
    while (i > 0 && T < shots[i].span.start) i--;
    const xf = x.transition;
    if (i > 0 && xf > 0 && T < shots[i].span.start + xf) {
      drawShot(ctx, shots[i - 1], T);
      drawShot(offCtx, shots[i], T);
      ctx.save();
      ctx.globalAlpha = (T - shots[i].span.start) / xf;
      ctx.drawImage(off, 0, 0);
      ctx.restore();
    } else drawShot(ctx, shots[i], T);
  };
  // What a frame shows, as a string: two times with the same key draw the
  // same pixels, so a renderer can reuse the last frame while nothing moves.
  const key = (T) => {
    let i = shots.length - 1;
    while (i > 0 && T < shots[i].span.start) i--;
    const xf = x.transition;
    const fading = i > 0 && xf > 0 && T < shots[i].span.start + xf;
    const state = (shot) => {
      const t = T - shot.span.start;
      const r = cameraAt(shot.moves, t, width, height);
      const cam = [r.x0, r.y0, r.x1, r.y1].map((v) => v.toFixed(2)).join(' ');
      return `${cam};` + [...shot.times.values()].map((tm) => { const { p, a } = progressAt(tm, t); return `${p.toFixed(4)}/${a.toFixed(4)}`; }).join(',');
    };
    return fading ? `${i - 1}:${state(shots[i - 1])}|${i}:${state(shots[i])}@${T}` : `${i}:${state(shots[i])}`;
  };
  return { draw, key, duration, spans, shots, width, height };
}

// ---- layout gate ----
const overlapArea = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const fmtBox = (b) => `${Math.round(b.x0)},${Math.round(b.y0)}-${Math.round(b.x1)},${Math.round(b.y1)}`;

// What would read badly in each shot, judged on the laid-out boxes (camera
// aside) for elements on screen at the same time. Returns { verdict, findings }.
export function checkLayout(E) {
  const findings = [];
  const add = (level, shot, check, message) => findings.push({ level, shot, check, message });
  const { width: W, height: H } = E;
  for (const shot of E.shots) {
    const { d, L, times } = shot;
    const life = (el) => { const t = times.get(el); return [t.at === -1 ? 0 : t.at, t.out ?? Infinity]; };
    const together = (a, b) => { const [a0, a1] = life(a); const [b0, b1] = life(b); return a0 < b1 && b0 < a1; };
    const box = (el) => L.boxes?.get(el);
    const nodes = d.nodes.filter(box);
    const name = (n) => `node "${n.id}"`;
    for (const el of [...nodes, ...d.badges, ...d.groups]) {
      const b = box(el);
      if (b && (b.x0 < -1 || b.y0 < -1 || b.x1 > W + 1 || b.y1 > H + 1)) {
        add('FAIL', shot.id, 'frame', `${el.text ? `badge "${el.text}"` : el.id ? name(el) : `group "${el.label ?? ''}"`} runs off the frame (${fmtBox(b)} in ${W}x${H})`);
      }
    }
    nodes.forEach((a, i) => nodes.slice(i + 1).forEach((b) => {
      if (a.overlap || b.overlap) return; // asked for: a tag laid on a tile
      if (together(a, b) && overlapArea(box(a), box(b)) > 4) add('FAIL', shot.id, 'overlap', `${name(a)} and ${name(b)} overlap (with their captions)`);
    }));
    for (const bd of d.badges) {
      for (const n of nodes) {
        if (n.id !== bd.on && together(bd, n) && overlapArea(box(bd), box(n)) > 4) add('FAIL', shot.id, 'badge', `badge "${bd.text}" sits on ${name(n)}, not on what it marks`);
      }
    }
    for (const e of d.edges) {
      const pill = L.boxes?.labels?.get(e);
      if (!pill) continue;
      for (const n of nodes) {
        const pieces = L.boxes.parts?.get(n.id) ?? [box(n)];
        if (together(e, n) && pieces.some((p) => overlapArea(pill, p) > 4)) add('WARN', shot.id, 'label', `the label "${e.label}" of ${e.from}>${e.to} sits on ${name(n)}`);
      }
    }
    for (const g of d.groups) {
      for (const n of nodes) {
        if (!g.nodes.includes(n.id) && together(g, n) && overlapArea(box(g), box(n)) > 4) add('WARN', shot.id, 'band', `${name(n)} sits on the band of ${g.nodes.join(', ')} without being in it`);
      }
    }
    if (L.panel && L.panel.titleMaxW > L.panel.inner + 1) {
      add('FAIL', shot.id, 'split', `the list title "${d.split.title}" is wider than its panel (${Math.round(L.panel.titleMaxW)} > ${Math.round(L.panel.inner)} px); shorten it`);
    }
    const panel = L.boxes?.panel;
    if (panel) {
      for (const el of [...nodes, ...d.badges, ...d.groups]) {
        if (box(el) && overlapArea(box(el), panel) > 4) add('FAIL', shot.id, 'split', `${el.id ? name(el) : el.text ? `badge "${el.text}"` : 'a group'} sits on the list panel; keep the picture on the other side`);
      }
    }
  }
  return { verdict: findings.some((x) => x.level === 'FAIL') ? 'FAIL' : 'PASS', findings };
}

// Review stills: each shot half way and at its end, and a sheet of all of them.
export function writeStills(spec, { dir, timing = null, width = 1920, height = 1080 }) {
  const E = prepareExplainer(spec, { timing, width, height });
  fs.mkdirSync(dir, { recursive: true });
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const files = [];
  for (const shot of E.shots) {
    const { start, end } = shot.span;
    for (const [label, t] of [['mid', (start + end) / 2], ['end', Math.max(start, end - 0.05)]]) {
      E.draw(ctx, t);
      const file = path.join(dir, `${shot.id}-${label}.png`);
      fs.writeFileSync(file, canvas.toBuffer('image/png'));
      files.push({ file, shot: shot.id, label, t });
    }
  }
  // the sheet: two stills a row (mid, end), 640 px each, captioned
  const tw = 640;
  const th = Math.round((tw * height) / width);
  const sheet = createCanvas(tw * 2, (th + 28) * E.shots.length);
  const sc = sheet.getContext('2d');
  sc.fillStyle = '#ffffff';
  sc.fillRect(0, 0, sheet.width, sheet.height);
  sc.font = '16px sans-serif';
  sc.fillStyle = '#111827';
  files.forEach((x, i) => {
    E.draw(ctx, x.t);
    const col = i % 2;
    const row = Math.floor(i / 2);
    sc.drawImage(canvas, col * tw, row * (th + 28) + 24, tw, th);
    sc.fillText(`${x.shot} ${x.label} ${x.t.toFixed(1)}s`, col * tw + 6, row * (th + 28) + 17);
  });
  const sheetFile = path.join(dir, 'sheet.png');
  fs.writeFileSync(sheetFile, sheet.toBuffer('image/png'));
  return { files: files.map((x) => x.file), sheet: sheetFile };
}

// Renders the whole explainer to an MP4, silent or with an audio track laid
// under it from 0 (padded or cut to the pictures). Returns { frames, drawn, duration }.
export async function renderExplainer(spec, { out, timing = null, audio = null, width = 1920, height = 1080, fps = 30 } = {}) {
  await preloadImages(spec);
  if (audio && !fs.existsSync(audio)) throw new Error(`explainer: no audio file ${audio}`);
  const E = prepareExplainer(spec, { timing, width, height });
  const frames = Math.max(1, Math.round(E.duration * fps));
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  const enc = spawn(FFMPEG, [
    '-y', '-v', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps), '-i', '-',
    ...(audio ? ['-i', audio, '-map', '0:v', '-map', '1:a', '-af', 'apad', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', (frames / fps).toFixed(3)] : []),
    '-c:v', 'libx264', '-preset', process.env.X264_PRESET || 'medium', '-crf', process.env.X264_CRF || '18',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  enc.stderr.on('data', (b) => (err += b));
  const failed = new Promise((_, reject) => enc.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? `explainer: ffmpeg not found (${FFMPEG}); set FFMPEG` : e.message))));
  failed.catch(() => {});
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const pixels = typeof canvas.data === 'function' ? () => canvas.data() : () => Buffer.from(ctx.getImageData(0, 0, width, height).data.buffer);
  let lastKey = null;
  let buf = null;
  let drawn = 0;
  for (let f = 0; f < frames; f++) {
    const k = E.key(f / fps);
    if (k !== lastKey) {
      E.draw(ctx, f / fps);
      buf = Buffer.from(pixels());
      lastKey = k;
      drawn++;
    }
    if (!enc.stdin.write(buf)) await Promise.race([once(enc.stdin, 'drain'), failed]);
  }
  enc.stdin.end();
  const [code] = await Promise.race([once(enc, 'close'), failed]);
  if (code !== 0) throw new Error(`explainer: ffmpeg failed (${code}): ${err.trim()}`);
  return { frames, drawn, duration: frames / fps, spans: E.spans };
}

// One still at time T, as a PNG (for review).
export function writeFrame(spec, { at, file, timing = null, width = 1920, height = 1080 }) {
  const E = prepareExplainer(spec, { timing, width, height });
  const canvas = createCanvas(width, height);
  E.draw(canvas.getContext('2d'), Math.max(0, Math.min(at, E.duration)));
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, canvas.toBuffer('image/png'));
  return file;
}

async function main(argv) {
  let file = null;
  let out = null;
  let timingFile = null;
  let audio = null;
  let size = '1920x1080';
  let fps = 30;
  let frame = null;
  let check = null;
  let stills = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o') out = argv[++i];
    else if (a === '--timing') timingFile = argv[++i];
    else if (a === '--audio') audio = argv[++i];
    else if (a === '--size') size = argv[++i];
    else if (a === '--fps') fps = Number(argv[++i]);
    else if (a === '--frame') frame = Number(argv[++i]);
    else if (a === '--check') check = argv[++i];
    else if (a === '--stills') stills = argv[++i];
    else if (!file) file = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!file) throw new Error('usage: node explainer.mjs <explainer.json> [-o <out.mp4>] [--timing <timing.json>] [--audio <narration.m4a>] [--size 1920x1080] [--fps 30] [--frame <seconds>] [--check <report.json>] [--stills <dir>]');
  const [width, height] = size.split('x').map(Number);
  if (!(width > 0 && height > 0)) throw new Error(`explainer: --size must look like 1920x1080, got ${size}`);
  if (!(fps > 0)) throw new Error('explainer: --fps must be > 0');
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  await preloadImages(spec); // images decode asynchronously; stills and checks draw them too
  const timing = timingFile ? JSON.parse(fs.readFileSync(timingFile, 'utf8')) : null;
  const base = path.basename(file).replace(/\.explainer\.json$|\.json$/, '');
  if (frame != null) {
    if (!(frame >= 0)) throw new Error('explainer: --frame must be seconds >= 0');
    const f = writeFrame(spec, { at: frame, file: out ?? path.join(path.dirname(path.resolve(file)), `${base}-${frame}s.png`), timing, width, height });
    console.log(`explainer: ${f}`);
    return;
  }
  if (check) {
    const report = checkLayout(prepareExplainer(spec, { timing, width, height }));
    fs.mkdirSync(path.dirname(path.resolve(check)), { recursive: true });
    fs.writeFileSync(check, JSON.stringify(report, null, 1));
    for (const x of report.findings) console.log(`explainer: ${x.level} ${x.shot}: ${x.message}`);
    console.log(`explainer: layout ${report.verdict} (${report.findings.length} finding(s)) -> ${check}`);
    if (report.verdict === 'FAIL') throw new Error('explainer: the layout check failed; fix the spec before rendering');
  }
  const dest = out ?? path.join(path.dirname(path.resolve(file)), `${base}.mp4`);
  const r = await renderExplainer(spec, { out: dest, timing, audio, width, height, fps });
  for (const s of r.spans) console.log(`explainer: shot ${s.id} ${s.start.toFixed(2)}-${s.end.toFixed(2)}s`);
  console.log(`explainer: ${dest} (${r.frames} frames, ${r.drawn} drawn, ${r.duration.toFixed(2)}s)`);
  if (stills) console.log(`explainer: stills ${writeStills(spec, { dir: stills, timing, width, height }).sheet}`);
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
