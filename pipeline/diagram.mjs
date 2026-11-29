// General-purpose diagrams as full-frame images in the brand's colours and type:
// boxes and circles with Lucide icons, labelled arrows, groups, and bar charts,
// laid out automatically (a flow left to right or top to bottom, or a grid) or at
// given positions. A diagram can build up in steps: one PNG per step, each with
// everything up to that step, which inserts.mjs shows in turn (it dissolves from
// one to the next).
//
//   node diagram.mjs <spec.json> [-o <dir>] [--size 1920x1080]
//   node diagram.mjs --icons <word>             # search the icon names
//
// Spec:
//   { "title": "How a booking reaches your calendar",   // optional heading
//     "subtitle": "...",                                 // optional
//     "theme": "light",            // light (default) | brand (white on the brand blue)
//     "layout": "right",           // right (default) | down | grid | manual
//     "columns": 3,                // grid only
//     "nodes": [ { "id": "sms", "label": "Contact texts", "icon": "message-square",
//                  "shape": "box", // box (default) | pill | circle
//                  "color": "blue",// blue | green | gray | orange | purple | red | #hex
//                  "x": 400, "y": 540,  // manual layout: centre, in pixels of a 1920x1080
//                                       // frame (scaled to the size drawn); in the icons
//                                       // look, the centre of the icon (its label below)
//                  "caption": "Customer",   // optional, small text under the shape
//                  "emphasis": false,       // true fills the shape with its colour
//                  "size": 1,               // icons look: the icon's scale (1.8 for a hero icon)
//                  "moves": [ { "x": 330, "y": 300, "at": 2 } ], // explainers: glide to these
//                                           // centres in turn (1920x1080 grid), with its marks
//                  "overlap": false,        // true: may sit on other nodes (the layout gate allows it)
//                  "step": 1 } ],  // appears from this step (default 1)
//     "edges": [ { "from": "sms", "to": "agent", "label": "asks for a time",
//                  "dashed": false, "bend": 0, "step": 2,
//                  "route": "straight" } ], // straight (default, may bend) | elbow (across,
//                                           // then down or up) | below | above (a loop round
//                                           // the outside, "offset" px past the shapes)
//     "badges": [ { "on": "live", "text": "Approved", "color": "orange", "step": 3 } ],
//                  // a small filled tag on a node's top edge, or on an edge ("from>to");
//                  // "offset": [dx, dy] moves it (1920-wide pixels)
//     "groups": [ { "label": "Your app", "nodes": ["agent", "cal"], "color": "gray", "step": 1 } ],
//     "chart": { "type": "bars", "data": [ { "label": "Mon", "value": 4 } ], "suffix": "", "step": 1 },
//     "look": "flat",              // flat (default) | sketch3d: hand-drawn isometric blocks
//                                  // | icons: each node an icon on a soft disc, a soft blue
//                                  // backdrop, a split's list on the open background with
//                                  // filled checkboxes and its picture in a white card
//     "marks": [ { "on": "sms", "type": "cross", "step": 2 } ],   // check | cross over a node
//     "split": { "title": "What it *needs*", "side": "right", "width": 0.42,
//                "logo": "brand/<wordmark>.png",       // optional, above the title
//                "items": [ { "text": "Business name", "mark": "check", "step": 1 } ] } }
//                  // a panel taking one side of the frame: a list whose items tick off
//                  // (check) or cross out (cross); the diagram keeps the other side
//
// A node may show an image in place of its icon: "image": "brand/<file>.png"
// (relative to the repo root), e.g. a logo.
//
// explainer.mjs animates the same spec in time: "at" and "out" in place of "step".
//
// Icons are Lucide's (vendor/lucide, ISC), drawn as strokes on a 24-unit grid.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCanvas, GlobalFonts, Path2D, loadImage } from '@napi-rs/canvas';
import { readStyleGuide, mix, shade, BRAND_DIR } from './brand.mjs';
import { hashSeed, sketchStroke, sketchPolygon, block, mark as drawMark } from './sketch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---- icons ----
let ICONS = null;
export function icons() {
  ICONS ??= JSON.parse(fs.readFileSync(path.join(HERE, 'vendor', 'lucide', 'lucide.json'), 'utf8'));
  return ICONS;
}
export function iconPaths(name) {
  const { icons: all, aliases } = icons();
  return all[name] ?? all[aliases[name]] ?? null;
}
export function searchIcons(word) {
  const w = String(word).toLowerCase();
  return Object.keys(icons().icons).filter((k) => k.includes(w));
}

// ---- spec ----
const SHAPES = ['box', 'pill', 'circle'];
const LAYOUTS = ['right', 'down', 'grid', 'manual'];
const ROUTES = ['straight', 'elbow', 'below', 'above'];
const LOOKS = ['flat', 'sketch3d', 'icons'];
const MARKS = ['check', 'cross'];
const ROOT = path.join(HERE, '..');
export const imagePath = (p) => (path.isAbsolute(p) ? p : path.join(ROOT, p));

// Node images decode asynchronously (an Image given a buffer reports its size
// at once but draws nothing until it has decoded), so every image a spec names
// is loaded here, once, before anything is drawn. spec: a diagram, or an
// explainer with shots.
const IMAGES = new Map();
export async function preloadImages(spec) {
  const nodes = [...(spec?.nodes ?? []), ...(spec?.shots ?? []).flatMap((s) => s.nodes ?? [])];
  const logos = [spec?.split, ...(spec?.shots ?? []).map((s) => s.split)].filter((x) => x?.logo).map((x) => ({ image: x.logo }));
  for (const n of [...nodes, ...logos]) {
    if (!n.image) continue;
    const file = imagePath(n.image);
    if (!IMAGES.has(file) && fs.existsSync(file)) IMAGES.set(file, await loadImage(fs.readFileSync(file)));
  }
}

export function normaliseDiagram(spec) {
  if (!spec || typeof spec !== 'object') throw new Error('diagram: the spec must be an object');
  const nodes = (spec.nodes ?? []).map((n, i) => {
    if (!n.id) throw new Error(`diagram: node ${i + 1} has no id`);
    if (n.shape && !SHAPES.includes(n.shape)) throw new Error(`diagram: node "${n.id}" shape must be one of ${SHAPES.join(', ')}`);
    if (n.icon && !iconPaths(n.icon)) throw new Error(`diagram: node "${n.id}" icon "${n.icon}" is not a Lucide icon (try: node diagram.mjs --icons ${n.icon.split('-')[0]})`);
    if (n.image && !fs.existsSync(imagePath(n.image))) throw new Error(`diagram: node "${n.id}" image "${n.image}" is not a file (paths are from the repo root)`);
    for (const [j, mv] of (n.moves ?? []).entries()) {
      if (!Number.isFinite(mv.x) || !Number.isFinite(mv.y)) throw new Error(`diagram: node "${n.id}" move ${j + 1} needs x and y`);
    }
    return { shape: 'box', color: 'blue', step: 1, label: '', moves: [], ...n };
  });
  const ids = new Set();
  for (const n of nodes) {
    if (ids.has(n.id)) throw new Error(`diagram: two nodes are called "${n.id}"`);
    ids.add(n.id);
  }
  const edges = (spec.edges ?? []).map((e, i) => {
    for (const k of ['from', 'to']) if (!ids.has(e[k])) throw new Error(`diagram: edge ${i + 1} ${k} "${e[k]}" is not a node`);
    if (e.route && !ROUTES.includes(e.route)) throw new Error(`diagram: edge ${i + 1} route must be one of ${ROUTES.join(', ')}`);
    return { step: 1, bend: 0, dashed: false, route: 'straight', ...e };
  });
  const groups = (spec.groups ?? []).map((g, i) => {
    for (const id of g.nodes ?? []) if (!ids.has(id)) throw new Error(`diagram: group ${i + 1} names "${id}", which is not a node`);
    if (!(g.nodes ?? []).length) throw new Error(`diagram: group ${i + 1} has no nodes`);
    return { color: 'gray', step: 1, ...g };
  });
  const edgeKeys = new Set(edges.map((e) => `${e.from}>${e.to}`));
  const badges = (spec.badges ?? []).map((b, i) => {
    if (!ids.has(b.on) && !edgeKeys.has(b.on)) throw new Error(`diagram: badge ${i + 1} is on "${b.on}", which is neither a node nor an edge ("from>to")`);
    if (!b.text) throw new Error(`diagram: badge ${i + 1} has no text`);
    if (b.offset && !(Array.isArray(b.offset) && b.offset.length === 2 && b.offset.every(Number.isFinite))) throw new Error(`diagram: badge ${i + 1} offset must be [dx, dy]`);
    return { color: 'orange', step: 1, ...b };
  });
  const marks = (spec.marks ?? []).map((m, i) => {
    if (!ids.has(m.on)) throw new Error(`diagram: mark ${i + 1} is on "${m.on}", which is not a node`);
    if (m.type && !MARKS.includes(m.type)) throw new Error(`diagram: mark ${i + 1} type must be check or cross`);
    return { type: 'cross', step: 1, ...m };
  });
  let split = null;
  if (spec.split) {
    const sp = spec.split;
    if (!Array.isArray(sp.items) || !sp.items.length) throw new Error('diagram: a split needs items');
    if (sp.side && !['left', 'right'].includes(sp.side)) throw new Error('diagram: split side must be left or right');
    if (sp.width != null && !(sp.width >= 0.25 && sp.width <= 0.6)) throw new Error('diagram: split width must be between 0.25 and 0.6');
    const items = sp.items.map((it, i) => {
      if (!it.text) throw new Error(`diagram: split item ${i + 1} has no text`);
      if (it.mark && !MARKS.includes(it.mark)) throw new Error(`diagram: split item ${i + 1} mark must be check or cross`);
      return { mark: 'check', step: 1, ...it };
    });
    if (sp.logo && !fs.existsSync(imagePath(sp.logo))) throw new Error(`diagram: split logo "${sp.logo}" is not a file (paths are from the repo root)`);
    split = { side: 'right', width: 0.42, title: '', ...sp, items };
  }
  const look = spec.look ?? 'flat';
  if (!LOOKS.includes(look)) throw new Error(`diagram: look must be one of ${LOOKS.join(', ')}`);
  const layout = spec.layout ?? (nodes.length && nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)) ? 'manual' : 'right');
  if (!LAYOUTS.includes(layout)) throw new Error(`diagram: layout must be one of ${LAYOUTS.join(', ')}`);
  if (layout === 'manual') for (const n of nodes) if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) throw new Error(`diagram: manual layout needs x and y on node "${n.id}"`);
  let chart = null;
  if (spec.chart) {
    if (spec.chart.type !== 'bars') throw new Error('diagram: chart type must be "bars"');
    if (!Array.isArray(spec.chart.data) || !spec.chart.data.length) throw new Error('diagram: a chart needs data');
    chart = { step: 1, suffix: '', ...spec.chart };
  }
  if (!nodes.length && !chart && !split) throw new Error('diagram: nothing to draw (no nodes, chart or split)');
  const theme = spec.theme ?? 'light';
  if (!['light', 'brand'].includes(theme)) throw new Error('diagram: theme must be light or brand');
  const steps = Math.max(1, ...nodes.map((n) => n.step), ...edges.map((e) => e.step), ...groups.map((g) => g.step), ...badges.map((b) => b.step), ...marks.map((m) => m.step), ...(split?.items ?? []).map((x) => x.step), chart?.step ?? 1);
  return { title: spec.title ?? '', subtitle: spec.subtitle ?? '', theme, look, layout, columns: spec.columns, nodes, edges, groups, badges, marks, split, chart, steps };
}

// Rank of each node along the flow: the longest path to it from a node with no
// incoming edge. Back edges (cycles) are ignored.
export function ranks(nodes, edges) {
  const out = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) out.get(e.from).push(e.to);
  const state = new Map();
  const back = new Set();
  const visit = (id) => {
    state.set(id, 1);
    for (const t of out.get(id)) {
      if (state.get(t) === 1) back.add(`${id}>${t}`);
      else if (!state.get(t)) visit(t);
    }
    state.set(id, 2);
  };
  for (const n of nodes) if (!state.get(n.id)) visit(n.id);
  const rank = new Map(nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < nodes.length; pass++) {
    let moved = false;
    for (const e of edges) {
      if (back.has(`${e.from}>${e.to}`)) continue;
      if (rank.get(e.to) < rank.get(e.from) + 1) { rank.set(e.to, rank.get(e.from) + 1); moved = true; }
    }
    if (!moved) break;
  }
  return rank;
}

// Centres for every node in the content area {x, y, w, h}. For a flow, each
// rank is as wide as its widest node and each gap as wide as the widest arrow
// label crossing it (at least minGap), so labels never sit on a box; the whole
// flow is centred. sizes: id -> {w, h}; labelW: "from>to" -> label width.
export function place(d, area, sizes = new Map(), { labelW = new Map(), minGap = 120, crossGap = 70, labelPad = 60 } = {}) {
  if (d.layout === 'manual') return new Map(d.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  if (d.layout === 'grid') {
    const cols = Math.max(1, d.columns ?? Math.ceil(Math.sqrt(d.nodes.length)));
    const rows = Math.ceil(d.nodes.length / cols);
    return new Map(d.nodes.map((n, i) => [n.id, { x: area.x + (((i % cols) + 0.5) * area.w) / cols, y: area.y + ((Math.floor(i / cols) + 0.5) * area.h) / rows }]));
  }
  const down = d.layout === 'down';
  const along = (id) => (down ? sizes.get(id)?.h : sizes.get(id)?.w) ?? 0;
  const across = (id) => (down ? sizes.get(id)?.w : sizes.get(id)?.h) ?? 0;
  const rank = ranks(d.nodes, d.edges);
  const nRanks = Math.max(...rank.values()) + 1;
  const byRank = Array.from({ length: nRanks }, () => []);
  for (const n of d.nodes) byRank[rank.get(n.id)].push(n.id);
  const size = byRank.map((ids) => Math.max(0, ...ids.map(along)));
  const gaps = Array.from({ length: Math.max(0, nRanks - 1) }, (_, r) => {
    let g = minGap;
    for (const e of d.edges) {
      const [ra, rb] = [rank.get(e.from), rank.get(e.to)];
      if (Math.min(ra, rb) <= r && Math.max(ra, rb) > r) g = Math.max(g, (down ? 0 : labelW.get(`${e.from}>${e.to}`) ?? 0) + labelPad);
    }
    return g;
  });
  const total = size.reduce((a, b) => a + b, 0) + gaps.reduce((a, b) => a + b, 0);
  const span = down ? area.h : area.w;
  let t = (down ? area.y : area.x) + Math.max(0, (span - total) / 2);
  const centreAlong = size.map((s, r) => { const c = t + s / 2; t += s + (gaps[r] ?? 0); return c; });
  const pos = new Map();
  byRank.forEach((ids, r) => {
    const tot = ids.reduce((a, id) => a + across(id), 0) + crossGap * (ids.length - 1);
    let u = (down ? area.x + area.w / 2 : area.y + area.h / 2) - tot / 2;
    for (const id of ids) {
      const c = u + across(id) / 2;
      u += across(id) + crossGap;
      pos.set(id, down ? { x: c, y: centreAlong[r] } : { x: centreAlong[r], y: c });
    }
  });
  pos.fits = total <= span;
  return pos;
}

// Where the segment from a node's centre towards (tx, ty) leaves its outline.
export function exitPoint(c, half, shape, tx, ty, gap = 12) {
  const dx = tx - c.x;
  const dy = ty - c.y;
  const len = Math.hypot(dx, dy) || 1;
  if (shape === 'circle') {
    const r = half.w + gap;
    return { x: c.x + (dx / len) * r, y: c.y + (dy / len) * r };
  }
  const sx = Math.abs(dx) > 1e-9 ? (half.w + gap) / Math.abs(dx) : Infinity;
  const sy = Math.abs(dy) > 1e-9 ? (half.h + gap) / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
}

// ---- drawing ----
const NAMED = { blue: null, green: null, gray: '#64748b', orange: '#ea580c', purple: '#7c3aed', red: '#dc2626' };

let FONTS = null;
function fonts(style) {
  if (FONTS) return FONTS;
  for (const dir of [BRAND_DIR, path.join(BRAND_DIR, 'fonts')]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (/\.(ttf|otf|ttc|woff2?)$/i.test(f)) GlobalFonts.registerFromPath(path.join(dir, f));
  }
  const pick = (want) => (GlobalFonts.has(want) ? want : ['Segoe UI', 'Helvetica Neue', 'Arial', 'DejaVu Sans'].find((f) => GlobalFonts.has(f)) ?? 'sans-serif');
  FONTS = { head: pick(style.headlineFont), body: pick(style.bodyFont) };
  return FONTS;
}

// "Inbox as a *bucket*": words with the starred ones marked as accents, wrapped
// to maxW at the current font. Returns lines of [{ t, accent }].
export function richWrap(ctx, text, maxW) {
  const words = [];
  let accent = false;
  for (const raw of String(text).split(/\s+/).filter(Boolean)) {
    let w = raw;
    const opens = w.startsWith('*');
    if (opens) { accent = true; w = w.slice(1); }
    const closes = w.endsWith('*');
    if (closes) w = w.slice(0, -1);
    words.push({ t: w, accent });
    if (closes) accent = false;
  }
  const lines = [];
  let line = [];
  const widthOf = (ws) => ctx.measureText(ws.map((x) => x.t).join(' ')).width;
  for (const w of words) {
    if (line.length && widthOf([...line, w]) > maxW) { lines.push(line); line = [w]; } else line.push(w);
  }
  if (line.length) lines.push(line);
  return lines.length ? lines : [[{ t: '', accent: false }]];
}
const plainOf = (text) => String(text).replace(/\*/g, '');

// Draws a line of rich words from x (left, or centre with align 'center').
function drawRichLine(ctx, words, x, y, { ink, accent, align = 'left' }) {
  const text = words.map((w) => w.t).join(' ');
  let cx = align === 'center' ? x - ctx.measureText(text).width / 2 : x;
  ctx.textAlign = 'left';
  words.forEach((w, i) => {
    ctx.fillStyle = w.accent ? accent : ink;
    const part = i < words.length - 1 ? `${w.t} ` : w.t;
    ctx.fillText(part, cx, y);
    cx += ctx.measureText(part).width;
  });
}

function wrap(ctx, text, maxW) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const t = line ? `${line} ${w}` : w;
    if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

function drawIcon(ctx, name, x, y, size, color) {
  const paths = iconPaths(name);
  if (!paths) return;
  ctx.save();
  ctx.translate(x - size / 2, y - size / 2);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const d of paths) ctx.stroke(new Path2D(d));
  ctx.restore();
}

function arrowHead(ctx, x, y, angle, size) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - size * Math.cos(angle - 0.45), y - size * Math.sin(angle - 0.45));
  ctx.lineTo(x - size * Math.cos(angle + 0.45), y - size * Math.sin(angle + 0.45));
  ctx.closePath();
  ctx.fill();
}

// ---- reveal: how far each element has arrived ----
// Drawing takes a reveal: element -> a number 0..1 (how far its entrance has
// got) or { p, a } (the entrance and an opacity, for an exit). Stills use
// steps: everything up to the step is fully there. explainer.mjs animates the
// same drawing in time.
export const byStep = (upTo) => (el) => (el.step <= upTo ? 1 : 0);
function revealOf(reveal, el) {
  const r = reveal(el);
  return typeof r === 'number' ? { p: r, a: 1 } : { p: r?.p ?? 0, a: r?.a ?? 1 };
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));
export const easeOut = (t) => 1 - (1 - clamp01(t)) ** 3;
export const outBack = (t) => {
  const c = 1.70158;
  const u = clamp01(t) - 1;
  return 1 + (c + 1) * u ** 3 + c * u ** 2;
};

// Sizes and positions of everything in a diagram at one frame size. Measured
// once; drawDiagram can then draw any moment of it.
export function layoutDiagram(d, ctx, { width = 1920, height = 1080 } = {}) {
  const style = readStyleGuide();
  const F = fonts(style);
  const k0 = width / 1920;

  // heading
  const margin = Math.round(width * 0.07);
  let top = Math.round(height * 0.08);
  const heading = {};
  if (d.title) {
    heading.titleY = top;
    top += Math.round(84 * k0);
    if (d.subtitle) {
      heading.subtitleY = top;
      top += Math.round(56 * k0);
    }
    top += Math.round(24 * k0);
  }
  const area = { x: margin, y: top, w: width - 2 * margin, h: height - top - Math.round(height * 0.08) };
  // a split gives one side of the frame to its list; the diagram keeps the rest
  const panel = d.split ? layoutPanel(d.split, ctx, F, { width, height, k0, top: area.y, bottom: area.y + area.h, look: d.look }) : null;
  if (panel) {
    const gap = Math.round(48 * k0);
    if (d.split.side === 'right') area.w = panel.x0 - gap - area.x;
    else { const right = area.x + area.w; area.x = panel.x0 + panel.w + gap; area.w = right - area.x; }
  }
  // the icons look puts a split's picture in a white card on its free side
  const card = panel && d.look === 'icons'
    ? { x0: area.x - Math.round(36 * k0), y0: Math.round(height * 0.09), x1: area.x + area.w + Math.round(36 * k0), y1: height - Math.round(height * 0.09) }
    : null;
  // images (a logo) in place of icons, loaded once
  const images = new Map();
  if (d.split?.logo && IMAGES.has(imagePath(d.split.logo))) images.set('split:logo', IMAGES.get(imagePath(d.split.logo)));
  for (const n of d.nodes) if (n.image && IMAGES.has(imagePath(n.image))) images.set(n.id, IMAGES.get(imagePath(n.image)));
  const sketch = d.look === 'sketch3d';
  const iconLook = d.look === 'icons';
  const base = { width, height, k0, style, F, heading, area, panel, images, sketch, iconLook, card };
  if (!d.nodes.length) return { ...base, boxes: Object.assign(new Map(), { labels: new Map(), panel: panel && panelBox(panel) }) };

  // node sizes, then positions: scaled down (to 60%) until the flow fits
  const ranksN = d.layout === 'right' ? Math.max(...ranks(d.nodes, d.edges).values()) + 1 : 3;
  const layoutAt = (kk) => {
    const font = Math.round(36 * kk);
    const iconSize = Math.round(64 * kk);
    const pad = Math.round(28 * kk);
    const maxLabel = Math.min(360 * kk, (area.w / Math.max(ranksN, 1)) * 0.5);
    ctx.font = `600 ${font}px "${F.body}"`;
    const geom = new Map();
    for (const n of d.nodes) {
      const lines = wrap(ctx, n.label, maxLabel);
      const textW = Math.max(...lines.map((l) => ctx.measureText(l).width), 0);
      const textH = lines.length * font * 1.2;
      if (iconLook) {
        // an icon on a soft disc with its label under it; a pill is a white chip
        if (n.shape === 'pill') {
          // a chip reads on one line: it wraps at about twice a label's width
          const chipLines = wrap(ctx, n.label, maxLabel * 2.2);
          const chipW = Math.max(...chipLines.map((l) => ctx.measureText(l).width), 0);
          const chipH = chipLines.length * font * 1.2;
          const ic = n.icon ? Math.round(40 * kk) : 0;
          const wc = chipW + (ic ? ic + 14 * kk : 0) + 2 * Math.round(30 * kk);
          const hc = Math.max(chipH, ic) + 2 * Math.round(18 * kk);
          geom.set(n.id, { lines: chipLines, w: wc, h: hc, half: { w: wc / 2, h: hc / 2 }, textH: chipH, pic: ic, chip: true, depth: { dx: 0, dy: 0 } });
          continue;
        }
        const r = Math.round(58 * kk * (n.size ?? 1)); // "size": 1.8 for a hero icon
        const disc = 2 * r;
        const wi = Math.max(textW, disc) + 2 * Math.round(8 * kk);
        const hi = disc + Math.round(16 * kk) + (n.label ? textH : 0);
        geom.set(n.id, { lines, w: wi, h: hi, half: { w: wi / 2, h: hi / 2 }, textH, r, disc, pic: disc, depth: { dx: 0, dy: 0 } });
        continue;
      }
      const pic = n.image ? Math.round(iconSize * 1.3) : n.icon ? iconSize : 0;
      const innerH = (pic ? pic + 14 * kk : 0) + (n.label ? textH : 0);
      let w = Math.max(textW, pic) + 2 * pad;
      let h = innerH + 2 * pad;
      if (n.shape === 'circle') w = h = Math.max(w, h);
      // sketch3d draws a block: its top and side recede by (dx, dy)
      const depth = sketch ? { dx: Math.round(30 * kk), dy: Math.round(20 * kk) } : { dx: 0, dy: 0 };
      geom.set(n.id, { lines, w, h, half: { w: w / 2, h: h / 2 }, textH, pic, depth });
    }
    // a caption's width, so a group can take it in
    ctx.font = `600 ${Math.round(28 * kk)}px "${F.body}"`;
    for (const n of d.nodes) {
      if (n.caption) geom.get(n.id).capW = ctx.measureText(n.caption).width;
    }
    ctx.font = `500 ${Math.round(28 * kk)}px "${F.body}"`;
    const labelW = new Map(d.edges.filter((e) => e.label).map((e) => [`${e.from}>${e.to}`, ctx.measureText(e.label).width + 28 * kk]));
    let pos = place(d, area, geom, { labelW, minGap: 110 * kk, crossGap: 70 * kk, labelPad: 90 * kk });
    // manual positions are on a 1920x1080 grid, scaled to the size drawn
    if (d.layout === 'manual' && (width !== 1920 || height !== 1080)) pos = new Map([...pos].map(([id, p]) => [id, { x: (p.x * width) / 1920, y: (p.y * height) / 1080 }]));
    // icons look, manual layout: x, y is the centre of the icon's disc, so icons in
    // a row line up however their labels wrap (the box sits below it)
    if (iconLook && d.layout === 'manual') {
      pos = new Map([...pos].map(([id, p]) => {
        const g = geom.get(id);
        return [id, g.disc ? { x: p.x, y: p.y + g.half.h - g.r } : p];
      }));
    }
    return { font, iconSize, pad, geom, pos };
  };
  let L = layoutAt(k0);
  for (let z = 0.9; L.pos.fits === false && z >= 0.6 - 1e-9; z -= 0.1) L = layoutAt(k0 * z);
  if (L.pos.fits === false) console.warn('diagram: the flow is wider than the frame even at 60%; shorten labels or use layout "down" or "grid"');
  const k = L.font / 36;
  const nodeById = new Map(d.nodes.map((n) => [n.id, n]));
  const edges = new Map(d.edges.map((e) => [`${e.from}>${e.to}`, edgeGeometry(e, nodeById, L.geom, L.pos, k)]));
  const boxes = elementBoxes(d, { ...L, k, nodeById, edges, F, width }, ctx);
  boxes.panel = panel && panelBox(panel);
  return { ...base, ...L, k, nodeById, edges, boxes };
}

// The split's panel: where it sits, its title, and each item's wrapped lines
// and place, at the largest type (44 px down to 24) that fits its height.
function layoutPanel(sp, ctx, F, { width, height, k0, top, bottom, look }) {
  const w = Math.round(width * sp.width);
  const edge = Math.round(width * 0.05);
  const x0 = sp.side === 'right' ? width - edge - w : edge;
  const icons = look === 'icons';
  const pad = icons ? 0 : Math.round(36 * k0);
  const inner = w - 2 * pad - (icons ? Math.round(48 * k0) : 0); // the icons look: a margin before the card
  const logoH = sp.logo ? Math.round(72 * k0) : 0;
  // the title wraps to the panel, and shrinks until it takes two lines at most
  let titleFont = Math.round((icons ? 72 : 48) * k0);
  let titleLines = [];
  let titleMaxW = 0;
  if (sp.title) {
    for (;;) {
      ctx.font = `700 ${titleFont}px "${F.head}"`;
      titleLines = richWrap(ctx, sp.title, inner);
      titleMaxW = Math.max(...titleLines.map((l) => ctx.measureText(l.map((x) => x.t).join(' ')).width));
      if ((titleLines.length <= 2 && titleMaxW <= inner) || titleFont <= Math.round(30 * k0)) break;
      titleFont -= Math.round(2 * k0) || 1;
    }
  }
  const head = (logoH ? logoH * 1.7 : 0) + (sp.title ? titleLines.length * titleFont * 1.15 + titleFont * 0.75 : 0);
  let font = Math.round((icons ? 42 : 44) * k0);
  let items;
  let total;
  for (;;) {
    const boxS = Math.round(font * (icons ? 1.05 : 1.15));
    const maxW = inner - boxS - Math.round(24 * k0);
    ctx.font = `500 ${font}px "${F.body}"`;
    items = sp.items.map((it) => ({ lines: wrap(ctx, it.text, maxW) }));
    const gap = Math.round(font * (icons ? 0.9 : 0.75));
    total = head + items.reduce((a, it) => a + it.lines.length * font * 1.25, 0) + gap * (items.length - 1);
    if (total <= bottom - top - 2 * pad || font <= Math.round(24 * k0)) {
      const y0 = top + Math.max(pad, (bottom - top - total) / 2);
      let y = y0 + head;
      for (const it of items) { it.y = y; y += it.lines.length * font * 1.25 + gap; }
      return { x0, y0: top, w, h: bottom - top, pad, font, titleFont, titleLines, titleMaxW, inner, boxS, items, logoH, logoY: y0, titleY: y0 + (logoH ? logoH * 1.7 : 0), icons };
    }
    font -= Math.round(2 * k0) || 1;
  }
}
const panelBox = (p) => ({ x0: p.x0, y0: p.y0, x1: p.x0 + p.w, y1: p.y0 + p.h });

// Where each element sits once it has arrived, as { x0, y0, x1, y1 } in frame
// pixels: a node with its caption, an arrow with its label, a group's band
// round all its members, a badge's tag. A camera frames these whole.
export function elementBoxes(d, L, ctx) {
  const { k, geom, pos, nodeById, edges, F } = L;
  const boxes = new Map();
  const labels = new Map(); // an arrow label's pill alone: boxes.labels
  boxes.labels = labels;
  const union = (a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
  const around = (x, y, w, h) => ({ x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 });
  // a node's parts: its shape (with a block's top and side) and its caption,
  // apart, for checks a wide caption would blur (boxes.parts)
  const parts = new Map();
  boxes.parts = parts;
  const nodeBox = (id) => {
    const c = pos.get(id);
    const s = geom.get(id);
    let b = around(c.x, c.y, s.w, s.h);
    if (s.depth?.dx) b = { ...b, x1: b.x1 + s.depth.dx, y0: b.y0 - s.depth.dy };
    parts.set(id, nodeById.get(id).caption ? [b, around(c.x, c.y + s.half.h + (CAPTION_H * k) / 2, s.capW ?? 0, CAPTION_H * k)] : [b]);
    if (nodeById.get(id).caption) b = union(b, around(c.x, c.y + s.half.h + (CAPTION_H * k) / 2, s.capW ?? 0, CAPTION_H * k));
    return b;
  };
  for (const n of d.nodes) boxes.set(n, nodeBox(n.id));
  ctx.font = `500 ${Math.round(28 * k)}px "${F.body}"`;
  for (const e of d.edges) {
    const g = edges.get(`${e.from}>${e.to}`);
    const pts = g.ctrl ? [...g.pts, g.ctrl] : g.pts;
    let b = { x0: Math.min(...pts.map((p) => p.x)), y0: Math.min(...pts.map((p) => p.y)), x1: Math.max(...pts.map((p) => p.x)), y1: Math.max(...pts.map((p) => p.y)) };
    if (e.label) {
      const pill = around(g.label.x, g.label.y, ctx.measureText(e.label).width + 28 * k, 44 * k);
      labels.set(e, pill);
      b = union(b, pill);
    }
    boxes.set(e, b);
  }
  for (const g of d.groups) {
    const r = g.nodes.map(nodeBox).reduce(union);
    boxes.set(g, { x0: r.x0 - 36 * k, y0: r.y0 - 70 * k, x1: r.x1 + 36 * k, y1: r.y1 + 36 * k });
  }
  ctx.font = `700 ${Math.round(24 * k)}px "${F.body}"`;
  for (const b of d.badges) {
    let at;
    if (nodeById.has(b.on)) at = { x: pos.get(b.on).x, y: pos.get(b.on).y - geom.get(b.on).half.h };
    else {
      const g = edges.get(b.on);
      const e = d.edges.find((x) => `${x.from}>${x.to}` === b.on);
      at = { x: g.label.x, y: g.label.y - (e.label ? 48 * k : 0) };
    }
    if (b.offset) at = { x: at.x + (b.offset[0] * L.width) / 1920, y: at.y + (b.offset[1] * L.width) / 1920 };
    boxes.set(b, around(at.x, at.y, ctx.measureText(String(b.text).toUpperCase()).width + 32 * k, 40 * k));
  }
  return boxes;
}

// Room a node caption takes under its shape (28 px text and its gap).
const CAPTION_H = 48;

// The path an arrow takes: a polyline (or a quadratic for a bend), where its
// label sits, and the angle of its head.
export function edgeGeometry(e, nodeById, geom, pos, k = 1) {
  // a sketch3d block is its front face plus the top and side behind it: arrows
  // meet the whole block, from the centre of its outline
  const outline = (id) => {
    const c = pos.get(id);
    const g = geom.get(id);
    const dx = g.depth?.dx ?? 0;
    const dy = g.depth?.dy ?? 0;
    return [{ x: c.x + dx / 2, y: c.y - dy / 2 }, { w: g.half.w + dx / 2, h: g.half.h + dy / 2 }];
  };
  const [a, ha] = outline(e.from);
  const [b, hb] = outline(e.to);
  const na = nodeById.get(e.from);
  const nb = nodeById.get(e.to);
  const route = e.route ?? 'straight';
  if (route === 'below' || route === 'above') {
    const sg = route === 'below' ? 1 : -1;
    const off = (e.offset ?? 60) * k;
    // below a shape, a caption is part of it: the loop starts and ends under the caption
    const ea = sg > 0 && na.caption ? CAPTION_H * k : 0;
    const eb = sg > 0 && nb.caption ? CAPTION_H * k : 0;
    const y = sg > 0 ? Math.max(a.y + ha.h + ea, b.y + hb.h + eb) + off : Math.min(a.y - ha.h, b.y - hb.h) - off;
    const pts = [{ x: a.x, y: a.y + sg * (ha.h + ea + 12 * k) }, { x: a.x, y }, { x: b.x, y }, { x: b.x, y: b.y + sg * (hb.h + eb + 16 * k) }];
    return { pts, label: { x: (a.x + b.x) / 2, y } };
  }
  if (route === 'elbow' && Math.abs(b.x - a.x) > ha.w && Math.abs(b.y - a.y) > hb.h) {
    const corner = { x: b.x, y: a.y };
    const p0 = underCaption(exitPoint(a, ha, na.shape, corner.x, corner.y, 12 * k), a, ha, na, k);
    const p1 = underCaption(exitPoint(b, hb, nb.shape, corner.x, corner.y, 16 * k), b, hb, nb, k);
    const pts = [p0, corner, p1];
    // the label beside the longer leg
    const horiz = Math.abs(corner.x - p0.x) >= Math.abs(p1.y - corner.y);
    return { pts, label: horiz ? { x: (p0.x + corner.x) / 2, y: corner.y } : { x: corner.x, y: (corner.y + p1.y) / 2 } };
  }
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  // a bend moves the middle sideways, a quarter of the length at 1
  const mx = (a.x + b.x) / 2 + (-(b.y - a.y) / len) * e.bend * len * 0.25;
  const my = (a.y + b.y) / 2 + ((b.x - a.x) / len) * e.bend * len * 0.25;
  // in the icons look a sideways arrow runs between the icons' discs, not the
  // label boxes under them; one that goes up or down still clears the labels
  const discOf = (id) => {
    const g = geom.get(id);
    return g.disc ? [{ x: pos.get(id).x, y: pos.get(id).y - g.half.h + g.r }, { w: g.r, h: g.r }] : null;
  };
  const da = discOf(e.from);
  const db = discOf(e.to);
  if (!e.bend && (da || db) && Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)) {
    const [A, HA] = da ?? [a, ha];
    const [B, HB] = db ?? [b, hb];
    const q0 = exitPoint(A, HA, da ? 'circle' : na.shape, B.x, B.y, 14 * k);
    const q1 = exitPoint(B, HB, db ? 'circle' : nb.shape, A.x, A.y, 18 * k);
    // discs at nearly one height (labels of different lengths): one level line
    if (da && db && Math.abs(A.y - B.y) < 0.6 * Math.min(HA.h, HB.h)) q0.y = q1.y = (A.y + B.y) / 2;
    return { pts: [q0, q1], label: { x: (q0.x + q1.x) / 2, y: (q0.y + q1.y) / 2 } };
  }
  const p0 = exitPoint(a, ha, na.shape, e.bend ? mx : b.x, e.bend ? my : b.y, 12 * k);
  const p1 = exitPoint(b, hb, nb.shape, e.bend ? mx : a.x, e.bend ? my : a.y, 16 * k);
  if (!e.bend) {
    const q0 = underCaption(p0, a, ha, na, k);
    const q1 = underCaption(p1, b, hb, nb, k);
    return { pts: [q0, q1], label: { x: (q0.x + q1.x) / 2, y: (q0.y + q1.y) / 2 } };
  }
  return {
    pts: [p0, p1],
    ctrl: { x: mx, y: my },
    label: { x: (p0.x + 2 * mx + p1.x) / 4, y: (p0.y + 2 * my + p1.y) / 4 },
  };
}

// An arrow end on the bottom edge of a captioned shape moves below the caption.
function underCaption(p, c, half, node, k) {
  return node.caption && p.y >= c.y + half.h - 0.5 ? { x: p.x, y: p.y + CAPTION_H * k } : p;
}

// The first fraction p (0..1, by length) of a path, as a polyline.
export function partialPath(g, p) {
  let pts = g.pts;
  if (g.ctrl) {
    const [p0, p1] = g.pts;
    pts = Array.from({ length: 33 }, (_, i) => {
      const t = i / 32;
      const u = 1 - t;
      return { x: u * u * p0.x + 2 * u * t * g.ctrl.x + t * t * p1.x, y: u * u * p0.y + 2 * u * t * g.ctrl.y + t * t * p1.y };
    });
  }
  const segs = pts.slice(1).map((q, i) => Math.hypot(q.x - pts[i].x, q.y - pts[i].y));
  let left = clamp01(p) * segs.reduce((s, x) => s + x, 0);
  const out = [pts[0]];
  for (let i = 0; i < segs.length; i++) {
    if (left >= segs[i]) {
      out.push(pts[i + 1]);
      left -= segs[i];
      continue;
    }
    const f = segs[i] ? left / segs[i] : 0;
    out.push({ x: pts[i].x + (pts[i + 1].x - pts[i].x) * f, y: pts[i].y + (pts[i + 1].y - pts[i].y) * f });
    break;
  }
  return out;
}

// Draws one moment of a laid-out diagram onto ctx (the whole frame).
export function drawDiagram(ctx, d, L, reveal = byStep(d.steps), motion = null) {
  const { width, height, k0, style, F, heading, area } = L;
  const brand = d.theme === 'brand';
  const col = (c) => (c === 'blue' || !c ? style.blue : c === 'green' ? style.green : NAMED[c] ?? c);
  const ink = brand ? '#ffffff' : '#1f2937';
  const muted = brand ? mix('#ffffff', style.blue, 0.3) : '#64748b';

  ctx.save();
  ctx.globalAlpha = 1;
  if (brand) {
    const g = ctx.createLinearGradient(0, 0, width, height);
    g.addColorStop(0, style.blue);
    g.addColorStop(1, shade(style.blue, 0.72));
    ctx.fillStyle = g;
  } else ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, width, height);
  if (L.iconLook && !brand) {
    // a soft blue backdrop: a light diagonal wash and two glows
    const g = ctx.createLinearGradient(0, 0, width, height);
    g.addColorStop(0, mix(style.blue, '#ffffff', 0.8));
    g.addColorStop(0.55, mix(style.blue, '#ffffff', 0.9));
    g.addColorStop(1, mix(style.blue, '#ffffff', 0.83));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);
    for (const [x, y, r, c, a] of [[0.28, 0.25, 0.55, '#ffffff', 0.75], [0.9, 0.95, 0.5, mix(style.blue, '#ffffff', 0.55), 0.35]]) {
      const rg = ctx.createRadialGradient(x * width, y * height, 0, x * width, y * height, r * width);
      rg.addColorStop(0, c);
      rg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
    if (L.card) {
      const C = L.card;
      ctx.save();
      ctx.shadowColor = 'rgba(30,64,175,0.14)';
      ctx.shadowBlur = 60 * k0;
      ctx.shadowOffsetY = 18 * k0;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.roundRect(C.x0, C.y0, C.x1 - C.x0, C.y1 - C.y0, 40 * k0);
      ctx.fill();
      ctx.restore();
    }
  }

  if (d.title && L.iconLook) {
    ctx.font = `700 ${Math.round(64 * k0)}px "${F.head}"`;
    ctx.textBaseline = 'top';
    drawRichLine(ctx, richWrap(ctx, d.title, width * 2)[0], width / 2, heading.titleY, { ink: '#0f172a', accent: style.blue, align: 'center' });
  } else if (d.title) {
    ctx.fillStyle = ink;
    ctx.font = `700 ${Math.round(60 * k0)}px "${F.head}"`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(d.title, width / 2, heading.titleY);
    if (d.subtitle) {
      ctx.fillStyle = muted;
      ctx.font = `400 ${Math.round(34 * k0)}px "${F.body}"`;
      ctx.fillText(d.subtitle, width / 2, heading.subtitleY);
    }
  }

  // chart: bars grow as it arrives
  const cr = d.chart ? revealOf(reveal, d.chart) : { p: 0 };
  if (d.chart && cr.p > 0) {
    const k = k0;
    const grow = easeOut(cr.p);
    const data = d.chart.data;
    const max = Math.max(...data.map((x) => x.value), 1);
    const n = data.length;
    const slot = area.w / n;
    const barW = slot * 0.56;
    const base = area.y + area.h - Math.round(60 * k);
    const room = area.h - Math.round(130 * k);
    ctx.globalAlpha = cr.a;
    ctx.textAlign = 'center';
    data.forEach((x, i) => {
      const cx = area.x + slot * (i + 0.5);
      const h = (x.value / max) * room * grow;
      ctx.fillStyle = col(x.color ?? 'blue');
      ctx.beginPath();
      ctx.roundRect(cx - barW / 2, base - h, barW, h, [12 * k, 12 * k, 0, 0]);
      ctx.fill();
      ctx.fillStyle = ink;
      ctx.font = `700 ${Math.round(36 * k)}px "${F.head}"`;
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${x.value}${d.chart.suffix}`, cx, base - h - 10 * k);
      ctx.fillStyle = muted;
      ctx.font = `400 ${Math.round(30 * k)}px "${F.body}"`;
      ctx.textBaseline = 'top';
      ctx.fillText(x.label, cx, base + 14 * k);
    });
    ctx.globalAlpha = 1;
  }

  const INK = '#1f2937';
  if (!d.nodes.length) {
    if (d.split) drawPanel(ctx, d, L, reveal, { col, ink, muted });
    ctx.restore();
    return;
  }
  const { k, font, iconSize, geom, pos, nodeById, edges, sketch } = L;
  const nodeP = new Map(d.nodes.map((n) => [n.id, revealOf(reveal, n)]));

  // groups (under everything): the band takes in each member as it arrives
  for (const g of d.groups) {
    const gr = revealOf(reveal, g);
    if (gr.p <= 0) continue;
    const rectOf = (id) => {
      const c = pos.get(id);
      const s = geom.get(id);
      const hw = Math.max(s.half.w, (s.capW ?? 0) / 2);
      const cap = nodeById.get(id).caption ? CAPTION_H * k : 0;
      return { x0: c.x - hw - 36 * k, x1: c.x + hw + 36 * k, y0: c.y - s.half.h - 70 * k, y1: c.y + s.half.h + cap + 36 * k };
    };
    const union = (r, q) => ({ x0: Math.min(r.x0, q.x0), x1: Math.max(r.x1, q.x1), y0: Math.min(r.y0, q.y0), y1: Math.max(r.y1, q.y1) });
    const shown = g.nodes.filter((id) => nodeP.get(id).p > 0);
    if (!shown.length) continue;
    const full = shown.filter((id) => nodeP.get(id).p >= 1);
    let R = (full.length ? full : [shown[0]]).map(rectOf).reduce(union);
    for (const id of shown) {
      if (full.includes(id)) continue;
      const U = union(R, rectOf(id));
      const f = easeOut(nodeP.get(id).p);
      R = { x0: R.x0 + (U.x0 - R.x0) * f, x1: R.x1 + (U.x1 - R.x1) * f, y0: R.y0 + (U.y0 - R.y0) * f, y1: R.y1 + (U.y1 - R.y1) * f };
    }
    ctx.save();
    ctx.globalAlpha = easeOut(gr.p) * gr.a;
    ctx.setLineDash([14 * k, 10 * k]);
    ctx.strokeStyle = brand ? mix('#ffffff', style.blue, 0.4) : mix(col(g.color), '#ffffff', 0.35);
    ctx.fillStyle = brand ? 'rgba(255,255,255,0.06)' : mix(col(g.color), '#ffffff', 0.93);
    ctx.lineWidth = 3 * k;
    if (L.iconLook) {
      // a soft panel behind its members
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.strokeStyle = mix(col(g.color), '#ffffff', 0.65);
      ctx.lineWidth = 2 * k;
      ctx.beginPath();
      ctx.roundRect(R.x0, R.y0, R.x1 - R.x0, R.y1 - R.y0, 32 * k);
      ctx.fill();
      ctx.stroke();
    } else if (sketch) {
      const pts = [{ x: R.x0, y: R.y0 }, { x: R.x1, y: R.y0 }, { x: R.x1, y: R.y1 }, { x: R.x0, y: R.y1 }];
      sketchPolygon(ctx, pts, { seed: hashSeed(`group:${g.nodes.join()}`), amp: 3.5 * k, fill: ctx.fillStyle });
    } else {
      ctx.beginPath();
      ctx.roundRect(R.x0, R.y0, R.x1 - R.x0, R.y1 - R.y0, 24 * k);
      ctx.fill();
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (g.label) {
      ctx.fillStyle = muted;
      ctx.font = `600 ${Math.round(28 * k)}px "${F.body}"`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(g.label, R.x0 + 22 * k, R.y0 + 16 * k);
    }
    ctx.restore();
  }

  // edges: drawn along their path as they arrive, the head at the tip
  for (const e of d.edges) {
    const er = revealOf(reveal, e);
    if (er.p <= 0) continue;
    const g = edges.get(`${e.from}>${e.to}`);
    const color = brand ? '#ffffff' : L.iconLook ? '#94a3b8' : '#475569';
    ctx.save();
    ctx.globalAlpha = er.a;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = (L.iconLook ? 3.5 : 4) * k;
    if (e.dashed) ctx.setLineDash([16 * k, 12 * k]);
    ctx.beginPath();
    let angle;
    let tip;
    if (sketch) {
      // by hand: the path (a bend sampled), drawn in as far as it has arrived
      const pts = g.ctrl ? partialPath(g, 1) : g.pts;
      ({ tip, angle } = sketchStroke(ctx, pts, { seed: hashSeed(`edge:${e.from}>${e.to}`), amp: 3.2 * k, p: er.p >= 1 ? 1 : easeOut(er.p) }));
      ctx.setLineDash([]);
      if (er.p >= 1 || Math.hypot(tip.x - g.pts[0].x, tip.y - g.pts[0].y) > 8 * k) {
        const h = 22 * k;
        for (const sgn of [-1, 1]) {
          const a = angle + Math.PI - sgn * 0.5;
          sketchStroke(ctx, [{ x: tip.x + h * Math.cos(a), y: tip.y + h * Math.sin(a) }, tip], { seed: hashSeed(`head:${e.from}>${e.to}`) + sgn, amp: 0.8 * k, passes: 1 });
        }
      }
    } else if (er.p >= 1 && g.ctrl) {
      const [p0, p1] = g.pts;
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(g.ctrl.x, g.ctrl.y, p1.x, p1.y);
      angle = Math.atan2(p1.y - g.ctrl.y, p1.x - g.ctrl.x);
      tip = p1;
    } else {
      const pts = er.p >= 1 ? g.pts : partialPath(g, easeOut(er.p));
      ctx.moveTo(pts[0].x, pts[0].y);
      for (const q of pts.slice(1)) ctx.lineTo(q.x, q.y);
      tip = pts[pts.length - 1];
      const prev = pts[pts.length - 2] ?? pts[0];
      angle = Math.atan2(tip.y - prev.y, tip.x - prev.x);
    }
    if (!sketch) {
      ctx.stroke();
      ctx.setLineDash([]);
      if (er.p >= 1 || Math.hypot(tip.x - g.pts[0].x, tip.y - g.pts[0].y) > 8 * k) arrowHead(ctx, tip.x, tip.y, angle, 22 * k);
    }
    ctx.restore();
    const la = clamp01((er.p - 0.6) / 0.4) * er.a;
    if (e.label && la > 0) {
      const { x: lx, y: ly } = g.label;
      ctx.save();
      ctx.globalAlpha = la;
      ctx.font = `500 ${Math.round(28 * k)}px "${F.body}"`;
      const tw = ctx.measureText(e.label).width;
      const bw = tw + 28 * k;
      const bh = 44 * k;
      ctx.fillStyle = brand ? shade(style.blue, 0.35) : '#ffffff';
      ctx.strokeStyle = brand ? 'rgba(255,255,255,0.35)' : '#cbd5e1';
      ctx.lineWidth = 2 * k;
      ctx.beginPath();
      ctx.roundRect(lx - bw / 2, ly - bh / 2, bw, bh, bh / 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = ink;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(e.label, lx, ly + 1);
      ctx.restore();
    }
  }

  // nodes: pop in from 80% with a little overshoot
  // a node that moves (explainer "moves") is drawn where it has got to
  const at = (id) => {
    const p = pos.get(id);
    const m = motion?.(nodeById.get(id));
    return m ? { x: p.x + m.dx, y: p.y + m.dy } : p;
  };
  for (const n of d.nodes) {
    const nr = nodeP.get(n.id);
    if (nr.p <= 0) continue;
    const c = at(n.id);
    const s = geom.get(n.id);
    const color = col(n.color);
    const solid = !!n.emphasis;
    const scale = nr.p >= 1 ? 1 : 0.8 + 0.2 * outBack(nr.p);
    ctx.save();
    ctx.globalAlpha = clamp01(nr.p * 1.8) * nr.a;
    if (scale !== 1) {
      ctx.translate(c.x, c.y);
      ctx.scale(scale, scale);
      ctx.translate(-c.x, -c.y);
    }
    if (L.iconLook) {
      drawIconNode(ctx, n, c, s, { L, color, solid, font, k, muted });
      ctx.restore();
      continue;
    }
    if (sketch) {
      // an isometric block drawn by hand; its front face carries the label
      const faces = solid
        ? { front: color, top: mix(color, '#ffffff', 0.35), side: shade(color, 0.7) }
        : { front: mix(color, '#ffffff', 0.9), top: mix(color, '#ffffff', 0.72), side: mix(color, '#ffffff', 0.5) };
      ctx.strokeStyle = solid ? shade(color, 0.55) : INK;
      ctx.lineWidth = 2.6 * k;
      const seed = hashSeed(`node:${n.id}`);
      if (n.shape === 'circle') {
        const ring = (cx, cy) => Array.from({ length: 28 }, (_, i) => ({ x: cx + s.half.w * Math.cos((i / 28) * Math.PI * 2), y: cy + s.half.w * Math.sin((i / 28) * Math.PI * 2) }));
        sketchPolygon(ctx, ring(c.x + s.depth.dx * 0.7, c.y - s.depth.dy * 0.7), { seed: seed + 5, amp: 1.6 * k, fill: faces.side });
        sketchPolygon(ctx, ring(c.x, c.y), { seed, amp: 1.6 * k, fill: faces.front });
      } else {
        block(ctx, c.x - s.half.w, c.y - s.half.h, c.x + s.half.w, c.y + s.half.h, s.depth.dx, s.depth.dy, { ...faces, seed, amp: 2.4 * k });
      }
    } else {
      ctx.save();
      ctx.shadowColor = 'rgba(15,23,42,0.18)';
      ctx.shadowBlur = 24 * k;
      ctx.shadowOffsetY = 8 * k;
      ctx.fillStyle = solid ? color : brand ? '#ffffff' : mix(color, '#ffffff', 0.9);
      ctx.beginPath();
      if (n.shape === 'circle') ctx.arc(c.x, c.y, s.half.w, 0, Math.PI * 2);
      else ctx.roundRect(c.x - s.half.w, c.y - s.half.h, s.w, s.h, n.shape === 'pill' ? s.half.h : 20 * k);
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = color;
      ctx.lineWidth = 4 * k;
      ctx.stroke();
    }
    const pic = s.pic ?? (n.icon ? iconSize : 0);
    let y = c.y - (pic ? pic + 14 * k : 0) / 2 - (n.label ? s.textH : 0) / 2;
    const img = L.images?.get(n.id);
    if (n.image && !img) throw new Error(`diagram: node "${n.id}" image ${n.image} was not loaded: await preloadImages(spec) before drawing`);
    if (img) {
      // the image fits a pic x pic square, its proportions kept
      const r = Math.min(pic / img.width, pic / img.height);
      ctx.drawImage(img, c.x - (img.width * r) / 2, y + (pic - img.height * r) / 2, img.width * r, img.height * r);
      y += pic + 14 * k;
    } else if (n.icon) {
      drawIcon(ctx, n.icon, c.x, y + iconSize / 2, iconSize, solid ? '#ffffff' : color);
      y += iconSize + 14 * k;
    }
    ctx.fillStyle = solid ? '#ffffff' : '#1f2937';
    ctx.font = `600 ${font}px "${F.body}"`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const line of s.lines) {
      ctx.fillText(line, c.x, y + font * 0.1);
      y += font * 1.2;
    }
    if (n.caption) {
      ctx.fillStyle = muted;
      ctx.font = `600 ${Math.round(28 * k)}px "${F.body}"`;
      ctx.fillText(n.caption, c.x, c.y + s.half.h + 14 * k);
    }
    ctx.restore();
  }

  // badges: a small filled tag on a node's top edge or on an arrow
  for (const b of d.badges) {
    const br = revealOf(reveal, b);
    if (br.p <= 0) continue;
    let at;
    if (nodeById.has(b.on)) {
      const c = pos.get(b.on);
      const gg = geom.get(b.on);
      at = { x: c.x + (gg.depth?.dx ?? 0) / 2, y: c.y - gg.half.h - (gg.depth?.dy ?? 0) / 2 };
    } else {
      const g = edges.get(b.on);
      const e = d.edges.find((x) => `${x.from}>${x.to}` === b.on);
      at = { x: g.label.x, y: g.label.y - (e.label ? 48 * k : 0) };
    }
    if (b.offset) at = { x: at.x + (b.offset[0] * width) / 1920, y: at.y + (b.offset[1] * width) / 1920 };
    ctx.save();
    ctx.globalAlpha = clamp01(br.p * 1.8) * br.a;
    const scale = br.p >= 1 ? 1 : 0.6 + 0.4 * outBack(br.p);
    ctx.translate(at.x, at.y);
    ctx.scale(scale, scale);
    ctx.font = `700 ${Math.round(24 * k)}px "${F.body}"`;
    const text = String(b.text).toUpperCase();
    const bw = ctx.measureText(text).width + 32 * k;
    const bh = 40 * k;
    ctx.fillStyle = col(b.color);
    ctx.beginPath();
    ctx.roundRect(-bw / 2, -bh / 2, bw, bh, bh / 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 0, 1);
    ctx.restore();
  }

  // marks: a check or a cross drawn by hand over a node
  for (const m of d.marks) {
    const mr = revealOf(reveal, m);
    if (mr.p <= 0) continue;
    const c = at(m.on);
    if (L.iconLook) {
      const gg = geom.get(m.on);
      const r = gg.r ?? gg.half.h;
      const top = c.y - gg.half.h + (gg.r ?? 0);
      const bx = gg.chip ? c.x + gg.half.w - r * 0.2 : c.x + r * 0.72;
      const by = gg.chip ? c.y - gg.half.h : top - r * 0.72;
      ctx.save();
      ctx.globalAlpha = mr.a * clamp01(mr.p * 2);
      ctx.translate(bx, by);
      const sc = mr.p >= 1 ? 1 : 0.5 + 0.5 * outBack(mr.p);
      ctx.scale(sc, sc);
      checkBox(ctx, m.type, -r * 0.34, -r * 0.34, r * 0.68, { blue: style.blue });
      ctx.restore();
      continue;
    }
    const sz = Math.min(geom.get(m.on).w, geom.get(m.on).h) * 0.9;
    ctx.save();
    ctx.globalAlpha = mr.a;
    ctx.strokeStyle = m.type === 'cross' ? NAMED.red : style.green;
    ctx.lineWidth = 7 * k;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    drawMark(ctx, m.type, c.x, c.y, sz, { p: easeOut(mr.p), seed: hashSeed(`mark:${m.on}:${m.type}`) });
    ctx.restore();
  }
  if (d.split) drawPanel(ctx, d, L, reveal, { col, ink, muted });
  ctx.restore();
}

// A filled, rounded checkbox with a white tick (or, for a cross, a red one with
// a white X), as in the reference videos.
function checkBox(ctx, kind, x, y, size, { blue }) {
  ctx.save();
  ctx.fillStyle = kind === 'cross' ? NAMED.red : blue;
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, size * 0.22);
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = size * 0.11;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (kind === 'cross') {
    ctx.moveTo(x + size * 0.32, y + size * 0.32); ctx.lineTo(x + size * 0.68, y + size * 0.68);
    ctx.moveTo(x + size * 0.68, y + size * 0.32); ctx.lineTo(x + size * 0.32, y + size * 0.68);
  } else {
    ctx.moveTo(x + size * 0.27, y + size * 0.52); ctx.lineTo(x + size * 0.44, y + size * 0.68); ctx.lineTo(x + size * 0.74, y + size * 0.34);
  }
  ctx.stroke();
  ctx.restore();
}

// An icons-look node: an icon on a soft disc (a logo on its own), its label
// under it; a pill is a white chip with a small icon and its text.
function drawIconNode(ctx, n, c, s, { L, color, solid, font, k, muted }) {
  const ink = '#0f172a';
  if (s.chip) {
    ctx.save();
    ctx.shadowColor = 'rgba(30,64,175,0.16)';
    ctx.shadowBlur = 24 * k;
    ctx.shadowOffsetY = 6 * k;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(c.x - s.half.w, c.y - s.half.h, s.w, s.h, s.half.h);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = mix(color, '#ffffff', 0.55);
    ctx.lineWidth = 2.5 * k;
    ctx.stroke();
    let x = c.x - s.half.w + 30 * k;
    if (n.icon) {
      drawIcon(ctx, n.icon, x + s.pic / 2, c.y, s.pic, color);
      x += s.pic + 14 * k;
    }
    ctx.fillStyle = ink;
    ctx.font = `600 ${font}px "${L.F.body}"`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    s.lines.forEach((line, i) => ctx.fillText(line, x, c.y + (i - (s.lines.length - 1) / 2) * font * 1.2));
    return;
  }
  const top = c.y - s.half.h;
  const cy = top + s.r;
  const img = L.images?.get(n.id);
  if (n.image && !img) throw new Error(`diagram: node "${n.id}" image ${n.image} was not loaded: await preloadImages(spec) before drawing`);
  if (img) {
    const box = s.disc * 0.95;
    const r = Math.min(box / img.width, box / img.height);
    ctx.drawImage(img, c.x - (img.width * r) / 2, cy - (img.height * r) / 2, img.width * r, img.height * r);
  } else {
    ctx.save();
    if (solid) {
      ctx.shadowColor = 'rgba(30,64,175,0.25)';
      ctx.shadowBlur = 24 * k;
      ctx.shadowOffsetY = 8 * k;
    }
    ctx.fillStyle = solid ? color : mix(color, '#ffffff', 0.8);
    ctx.beginPath();
    ctx.arc(c.x, cy, s.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    if (n.icon) drawIcon(ctx, n.icon, c.x, cy, s.r * 1.05, solid ? '#ffffff' : color);
  }
  ctx.fillStyle = ink;
  ctx.font = `600 ${font}px "${L.F.body}"`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  let y = top + s.disc + 16 * k;
  for (const line of s.lines) {
    ctx.fillText(line, c.x, y + font * 0.1);
    y += font * 1.2;
  }
  if (n.caption) {
    ctx.fillStyle = muted;
    ctx.font = `500 ${Math.round(28 * k)}px "${L.F.body}"`;
    ctx.fillText(n.caption, c.x, top + s.h + 14 * k);
  }
}

// The icons-look panel, after the reference videos: on the open background,
// the logo, a big title with its accent words in the brand blue, and each item
// arriving with a filled checkbox (it fades in from pale) while its letters rise
// into place one after another.
function drawIconPanel(ctx, d, L, reveal) {
  const P = L.panel;
  const k = L.k0;
  const { style, F } = L;
  const ink = '#0f172a';
  ctx.save();
  const logo = L.images?.get('split:logo');
  if (logo) {
    const r = P.logoH / logo.height;
    ctx.drawImage(logo, P.x0, P.logoY, logo.width * r, P.logoH);
  }
  if (d.split.title) {
    ctx.font = `700 ${P.titleFont}px "${F.head}"`;
    ctx.textBaseline = 'top';
    P.titleLines.forEach((line, i) => drawRichLine(ctx, line, P.x0, P.titleY + i * P.titleFont * 1.15, { ink, accent: style.blue }));
  }
  d.split.items.forEach((it, i) => {
    const r = revealOf(reveal, it);
    if (r.p <= 0) return;
    const lay = P.items[i];
    const bx = P.x0;
    const by = lay.y + (P.font * 1.25 - P.boxS) / 2;
    ctx.save();
    ctx.globalAlpha = r.a * (0.3 + 0.7 * clamp01(r.p / 0.45));
    checkBox(ctx, it.mark, bx, by, P.boxS, { blue: style.blue });
    ctx.restore();
    ctx.save();
    ctx.fillStyle = ink;
    ctx.font = `500 ${P.font}px "${F.body}"`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const x0 = bx + P.boxS + 24 * k;
    const n = lay.lines.reduce((a, l) => a + l.length, 0) || 1;
    let idx = 0;
    lay.lines.forEach((line, j) => {
      const y = lay.y + j * P.font * 1.25 + P.font * 0.08;
      if (r.p >= 1) {
        ctx.globalAlpha = r.a;
        ctx.fillText(line, x0, y);
        idx += line.length;
        return;
      }
      for (let c = 0; c < line.length; c++, idx++) {
        // each letter rises and turns into place, a little after the one before
        const q = easeOut(clamp01((r.p - 0.1 - (idx / n) * 0.55) / 0.35));
        if (q <= 0) continue;
        const cx = x0 + ctx.measureText(line.slice(0, c)).width;
        ctx.save();
        ctx.globalAlpha = r.a * q;
        ctx.translate(cx, y + (1 - q) * P.font * 0.55);
        ctx.rotate((1 - q) * 0.28);
        ctx.fillText(line[c], 0, 0);
        ctx.restore();
      }
    });
    ctx.restore();
  });
  ctx.restore();
}

// The split's panel: a card with its title, and each item as it arrives: its
// box, its text, then the check or cross drawn into the box.
function drawPanel(ctx, d, L, reveal, { ink, muted }) {
  if (L.iconLook) return drawIconPanel(ctx, d, L, reveal);
  const P = L.panel;
  const k = L.k0;
  const sk = L.sketch;
  const { style, F } = L;
  ctx.save();
  const card = [{ x: P.x0, y: P.y0 }, { x: P.x0 + P.w, y: P.y0 }, { x: P.x0 + P.w, y: P.y0 + P.h }, { x: P.x0, y: P.y0 + P.h }];
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2.4 * k;
  if (sk) sketchPolygon(ctx, card, { seed: hashSeed('panel'), amp: 2 * k, fill: '#ffffff' });
  else {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(P.x0, P.y0, P.w, P.h, 20 * k);
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.stroke();
  }
  if (d.split.title) {
    ctx.fillStyle = ink;
    ctx.font = `700 ${P.titleFont}px "${F.head}"`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    P.titleLines.forEach((line, i) => ctx.fillText(line.map((w) => w.t).join(' '), P.x0 + P.pad, P.titleY + i * P.titleFont * 1.15));
  }
  d.split.items.forEach((it, i) => {
    const r = revealOf(reveal, it);
    if (r.p <= 0) return;
    const lay = P.items[i];
    const bx = P.x0 + P.pad;
    const by = lay.y + (P.font * 1.25 - P.boxS) / 2;
    ctx.save();
    ctx.globalAlpha = clamp01(r.p * 2.5) * r.a;
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2.4 * k;
    const sq = [{ x: bx, y: by }, { x: bx + P.boxS, y: by }, { x: bx + P.boxS, y: by + P.boxS }, { x: bx, y: by + P.boxS }];
    if (sk) sketchPolygon(ctx, sq, { seed: hashSeed(`box:${i}:${it.text}`), amp: 1.2 * k, fill: '#ffffff' });
    else { ctx.beginPath(); ctx.roundRect(bx, by, P.boxS, P.boxS, 6 * k); ctx.stroke(); }
    ctx.fillStyle = ink;
    ctx.font = `500 ${P.font}px "${F.body}"`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    lay.lines.forEach((line, j) => ctx.fillText(line, bx + P.boxS + 20 * k, lay.y + j * P.font * 1.25 + P.font * 0.08));
    // the mark goes in once the item is on screen
    const mp = clamp01((r.p - 0.35) / 0.65);
    if (mp > 0) {
      ctx.strokeStyle = it.mark === 'cross' ? NAMED.red : style.green;
      ctx.lineWidth = 6 * k;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      drawMark(ctx, it.mark, bx + P.boxS / 2, by + P.boxS / 2, P.boxS * 1.05, { p: mp, seed: hashSeed(`tick:${i}:${it.text}`) });
    }
    ctx.restore();
  });
  ctx.restore();
  void muted;
}

export function renderDiagram(spec, { width = 1920, height = 1080, step } = {}) {
  const d = normaliseDiagram(spec);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const L = layoutDiagram(d, ctx, { width, height });
  drawDiagram(ctx, d, L, byStep(step ?? d.steps));
  return { canvas, steps: d.steps };
}

// Writes <dir>/<name>-step-<n>.png for each step (all steps up to n), and
// <dir>/<name>.png with everything. Returns the files in step order.
export function writeDiagram(spec, { dir, name, width = 1920, height = 1080 }) {
  fs.mkdirSync(dir, { recursive: true });
  const { steps } = renderDiagram(spec, { width, height, step: 1 });
  const files = [];
  for (let s = 1; s <= steps; s++) {
    const f = path.join(dir, steps === 1 ? `${name}.png` : `${name}-step-${s}.png`);
    fs.writeFileSync(f, renderDiagram(spec, { width, height, step: s }).canvas.toBuffer('image/png'));
    files.push(f);
  }
  if (steps > 1) fs.copyFileSync(files[files.length - 1], path.join(dir, `${name}.png`));
  return files;
}

async function main(argv) {
  if (argv[0] === '--icons') {
    const hits = searchIcons(argv[1] ?? '');
    console.log(hits.length ? hits.join('\n') : 'no icon matches');
    return;
  }
  let file = null;
  let dir = null;
  let size = '1920x1080';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '-o') dir = argv[++i];
    else if (argv[i] === '--size') size = argv[++i];
    else if (!file) file = argv[i];
    else throw new Error(`unexpected argument ${argv[i]}`);
  }
  if (!file) throw new Error('usage: node diagram.mjs <spec.json> [-o <dir>] [--size 1920x1080]');
  const [width, height] = size.split('x').map(Number);
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  await preloadImages(spec);
  const name = path.basename(file).replace(/\.diagram\.json$|\.json$/, '');
  const files = writeDiagram(spec, { dir: dir ?? path.dirname(path.resolve(file)), name, width, height });
  for (const f of files) console.log(`diagram: ${f}`);
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
