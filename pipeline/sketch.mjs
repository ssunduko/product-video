// Hand-drawn strokes for the "sketch3d" diagram look: lines that wobble a
// little and are drawn twice, like a pen going over them, plus the isometric
// blocks the look draws its shapes as. Every wobble comes from a seed (an
// element's id), so a shape looks the same in every frame of a video.

// A small seeded random generator (mulberry32) and a string hash for seeds.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function hashSeed(s) {
  let h = 2166136261;
  for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

// A polyline redrawn by hand: split into short steps, each point pushed off
// the line by a smooth wobble of up to amp pixels (zero at the ends, so joints
// still meet). Returns the new points.
export function wobble(pts, seed, amp = 2, step = 36) {
  const r = rng(seed);
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.round(len / step));
    const nx = len ? -(b.y - a.y) / len : 0;
    const ny = len ? (b.x - a.x) / len : 0;
    const phase = r() * Math.PI * 2;
    const turns = 0.5 + r();
    const bow = (r() - 0.5) * amp * 1.6; // a whole stroke bends a little
    for (let j = i === 0 ? 0 : 1; j <= n; j++) {
      const t = j / n;
      const edge = Math.sin(Math.PI * t); // 0 at both ends
      const off = edge * (bow + Math.sin(phase + t * Math.PI * 2 * turns) * amp * 0.6);
      out.push({ x: a.x + (b.x - a.x) * t + nx * off, y: a.y + (b.y - a.y) * t + ny * off });
    }
  }
  return out;
}

const lengthOf = (pts) => pts.slice(1).reduce((s, q, i) => s + Math.hypot(q.x - pts[i].x, q.y - pts[i].y), 0);

// The first fraction p (by length) of a polyline.
export function prefix(pts, p) {
  if (p >= 1) return pts;
  let left = Math.max(0, p) * lengthOf(pts);
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (left >= d) { out.push(pts[i]); left -= d; continue; }
    const f = d ? left / d : 0;
    out.push({ x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f });
    break;
  }
  return out;
}

const trace = (ctx, pts) => {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (const q of pts.slice(1)) ctx.lineTo(q.x, q.y);
};

// Strokes a polyline by hand: twice, the second pass a little off the first.
// p draws only the first part of it (an arrow growing). Returns the tip and
// the direction at it.
export function sketchStroke(ctx, pts, { seed = 1, amp = 2, p = 1, passes = 2 } = {}) {
  let tip = pts[pts.length - 1];
  let angle = 0;
  for (let k = 0; k < passes; k++) {
    const w = prefix(wobble(pts, seed + k * 7919, amp * (k ? 1.3 : 1)), p);
    if (w.length < 2) continue;
    trace(ctx, w);
    ctx.stroke();
    if (k === 0) {
      tip = w[w.length - 1];
      const prev = w[Math.max(0, w.length - 3)];
      angle = Math.atan2(tip.y - prev.y, tip.x - prev.x);
    }
  }
  return { tip, angle };
}

// A closed polygon: filled flat, outlined by hand.
export function sketchPolygon(ctx, pts, { seed = 1, amp = 2, fill = null, stroke = true } = {}) {
  if (fill) {
    ctx.save();
    ctx.fillStyle = fill;
    trace(ctx, pts);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  if (stroke) sketchStroke(ctx, [...pts, pts[0]], { seed, amp });
}

// An isometric block: the front face (x0..x1, y0..y1) with a top and a right
// side receding by (dx, -dy). Faces filled with the given colours, every edge
// drawn by hand. Returns nothing; the front face is where the label goes.
export function block(ctx, x0, y0, x1, y1, dx, dy, { front, top, side, seed = 1, amp = 1.6 }) {
  const topFace = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1 + dx, y: y0 - dy }, { x: x0 + dx, y: y0 - dy }];
  const sideFace = [{ x: x1, y: y0 }, { x: x1 + dx, y: y0 - dy }, { x: x1 + dx, y: y1 - dy }, { x: x1, y: y1 }];
  const frontFace = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  sketchPolygon(ctx, sideFace, { seed: seed + 1, amp, fill: side });
  sketchPolygon(ctx, topFace, { seed: seed + 2, amp, fill: top });
  sketchPolygon(ctx, frontFace, { seed: seed + 3, amp, fill: front });
}

// A check mark or a cross, drawn by hand inside a square of side s centred on
// (x, y); p draws it in, stroke by stroke.
export function mark(ctx, kind, x, y, s, { p = 1, seed = 1 } = {}) {
  const strokes = kind === 'cross'
    ? [[{ x: x - s * 0.4, y: y - s * 0.4 }, { x: x + s * 0.4, y: y + s * 0.4 }], [{ x: x + s * 0.4, y: y - s * 0.4 }, { x: x - s * 0.4, y: y + s * 0.4 }]]
    : [[{ x: x - s * 0.42, y: y + s * 0.02 }, { x: x - s * 0.1, y: y + s * 0.36 }, { x: x + s * 0.46, y: y - s * 0.42 }]];
  const n = strokes.length;
  strokes.forEach((pts, i) => {
    const q = Math.max(0, Math.min(1, p * n - i));
    if (q > 0) sketchStroke(ctx, pts, { seed: seed + i * 31, amp: s * 0.03, p: q, passes: 1 });
  });
}
