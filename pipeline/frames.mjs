// The take's raw frames on their way into assemble.mjs: which frames a cut
// keeps, and patches painted over what must not reach the screen.
//
// Cut seams. The screencast sends a frame only when the page changes, so after
// a cut the next kept frame can be seconds away. Dropping every frame inside
// the cut then held the last frame *before* the cut across the seam and on
// until the page next changed (10 s on one take): a scroll made inside the cut
// never showed. seamFrames() keeps the newest frame inside each cut and puts it
// at the cut's end, so the picture resumes on the page as it stood there.
//
// Frame patches (FRAME_PATCHES=<spec.json>, repo-relative or absolute): paint
// invented values over real ones in a take that is already recorded (an
// avatar photo, a contact's number, an account-named item) instead of
// re-recording it. Patches go on the raw capture frames, before compose.mjs
// zooms and pans, so they move with the picture. A patch is painted only on
// frames whose box still looks like its reference frame there, so it follows
// the value on and off screen by itself (a page change, a scroll, a load).
//
//   { "fonts": { "Inter": "brand/fonts/Inter-Regular.ttf" },   // family -> file
//     "patches": [
//       { "refMs": 9970,                 // capture-clock ms of a frame showing the value
//         "box": [x, y, w, h],           // capture px: compared, and painted over
//         "maxDiff": 10,                 // optional: mean RGB difference that still matches
//         "fromMs": 0, "toMs": 20000,    // optional: only frames in this capture range
//         "draw": [                      // painted in order
//           { "rect": [x, y, w, h], "fill": "sample" },   // "sample": the frame's own pixel at the box's
//                                                         // top-left, or at "sampleAt": [x, y]
//           { "circle": [cx, cy, r], "fill": "#7c3aed" },
//           { "text": "NP", "at": [x, baseline], "font": "600 8px Inter", "color": "#fff", "align": "center" } ] } ] }
//
// Patched frames are written to <take>/patched/ and replace the originals in
// the frame list only; the take itself is never changed.

import fs from 'node:fs';
import path from 'node:path';

// ---- pure helpers (unit tested) ----

// Kept frames on the capture clock (vt, ms from t0), plus one frame per cut:
// the newest frame inside it, placed at the cut's end, unless a kept frame
// already sits there or another cut covers that point.
export function seamFrames(ordered, cuts, t0) {
  const vtOf = (f) => (f.ts - t0) * 1000;
  const inCut = (vt) => cuts.some(([a, b]) => vt >= a && vt < b);
  const kept = ordered.filter((f) => !inCut(vtOf(f))).map((f) => ({ ...f, vt: vtOf(f) }));
  for (const [a, b] of cuts) {
    const inside = ordered.filter((f) => vtOf(f) >= a && vtOf(f) < b);
    if (!inside.length || inCut(b) || kept.some((f) => f.vt === b)) continue;
    kept.push({ ...inside[inside.length - 1], vt: b, seam: true });
  }
  return kept.sort((x, y) => x.vt - y.vt);
}

// is a patch due on a frame at capture time vt (ms)?
export const patchDue = (p, vt) => (p.fromMs == null || vt >= p.fromMs) && (p.toMs == null || vt < p.toMs);

// mean absolute difference over RGB of two same-sized RGBA buffers
export function meanDiff(a, b) {
  if (a.length !== b.length) throw new Error('meanDiff: buffers differ in size');
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  return sum / ((a.length / 4) * 3);
}

export function checkSpec(spec) {
  const problems = [];
  const box4 = (v) => Array.isArray(v) && v.length === 4 && v.every(Number.isFinite) && v[2] > 0 && v[3] > 0;
  (spec.patches || []).forEach((p, i) => {
    if (!Number.isFinite(p.refMs)) problems.push(`patch ${i}: refMs must be a capture-clock ms`);
    if (!box4(p.box)) problems.push(`patch ${i}: box must be [x, y, w, h]`);
    if (!Array.isArray(p.draw) || !p.draw.length) problems.push(`patch ${i}: draw must list what to paint`);
    for (const op of p.draw || []) {
      if (!op.rect && !op.circle && op.text == null) problems.push(`patch ${i}: a draw op needs rect, circle or text`);
    }
  });
  if (!(spec.patches || []).length) problems.push('no patches');
  return problems;
}

// ---- painting ----

export async function patchFrames(frames, spec, { t0, all = frames, outDir, root = process.cwd(), log = console.log }) {
  const problems = checkSpec(spec);
  if (problems.length) throw new Error(`FRAME_PATCHES: ${problems.join('; ')}`);
  const { createCanvas, loadImage, GlobalFonts } = await import('@napi-rs/canvas');
  for (const [family, file] of Object.entries(spec.fonts || {})) {
    const abs = path.resolve(root, file);
    if (!fs.existsSync(abs)) throw new Error(`FRAME_PATCHES: font ${family} not found at ${abs}`);
    GlobalFonts.registerFromPath(abs, family);
  }

  const decode = async (file) => {
    const img = await loadImage(fs.readFileSync(file));
    const c = createCanvas(img.width, img.height);
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    return { c, g };
  };
  const region = (g, [x, y, w, h]) => g.getImageData(x, y, w, h).data;
  const vtOf = (f) => (f.vt != null ? f.vt : (f.ts - t0) * 1000);

  // each patch's reference pixels, from the frame nearest its refMs
  const patches = [];
  for (const p of spec.patches) {
    const ref = all.reduce((best, f) => (Math.abs((f.ts - t0) * 1000 - p.refMs) < Math.abs((best.ts - t0) * 1000 - p.refMs) ? f : best));
    const { g } = await decode(ref.file);
    patches.push({ ...p, ref: region(g, p.box), maxDiff: p.maxDiff ?? 10, hits: 0 });
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const done = new Map(); // source file -> patched file (or itself)
  const out = [];
  for (const f of frames) {
    const vt = vtOf(f);
    const due = patches.filter((p) => patchDue(p, vt));
    if (!due.length) {
      out.push(f);
      continue;
    }
    const key = `${f.file}|${due.map((p) => patches.indexOf(p)).join(',')}`;
    if (!done.has(key)) {
      const { c, g } = await decode(f.file);
      const hit = due.filter((p) => meanDiff(region(g, p.box), p.ref) <= p.maxDiff);
      if (!hit.length) done.set(key, f.file);
      else {
        for (const p of hit) {
          p.hits++;
          paint(g, p);
        }
        const file = path.join(outDir, `${done.size}-${path.basename(f.file)}`);
        fs.writeFileSync(file, c.toBuffer('image/jpeg', 95));
        done.set(key, file);
      }
    }
    out.push({ ...f, file: done.get(key) });
  }
  log(`frame patches: ${patches.map((p, i) => `#${i} ${p.hits}`).join(', ')} frame(s) painted`);
  for (const [i, p] of patches.entries()) if (!p.hits) log(`frame patches: #${i} matched no frame - check its box and refMs`);
  return out;
}

function paint(g, p) {
  const [bx, by] = p.box;
  for (const op of p.draw) {
    let fill = op.fill || op.color || '#000';
    if (fill === 'sample') {
      const [sx, sy] = op.sampleAt || [bx, by];
      const [r, gr, b] = g.getImageData(sx, sy, 1, 1).data;
      fill = `rgb(${r},${gr},${b})`;
    }
    g.fillStyle = fill;
    if (op.rect) g.fillRect(...op.rect);
    else if (op.circle) {
      const [cx, cy, r] = op.circle;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fill();
    } else if (op.text != null) {
      g.font = op.font || '13px sans-serif';
      g.textAlign = op.align || 'left';
      g.textBaseline = 'alphabetic';
      g.fillText(op.text, ...op.at);
    }
  }
}
