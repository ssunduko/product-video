import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUT, projectPath as projectFile } from './paths.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// usage: node project.mjs [cursorJsonPath] — defaults to cut.mp4 then raw.mp4
const cursorPath =
  process.argv[2] ??
  [path.join(OUT, 'cut.mp4.cursor.json'), path.join(OUT, 'raw.mp4.cursor.json')].find((p) =>
    fs.existsSync(p),
  );

if (!cursorPath) throw new Error('no cursor.json found; run assemble.mjs first');

const videoPath = path.resolve(cursorPath.replace(/\.cursor\.json$/, ''));
const telemetry = JSON.parse(fs.readFileSync(cursorPath, 'utf8'));

// a script's `zoom` step logs a 'zoom' sample: the camera treats it as a click
// (nothing was clicked in the app, and compose draws no ripple for it)
const clicks = telemetry.filter((s) => s.interactionType === 'click' || s.interactionType === 'zoom');
if (!clicks.length) throw new Error('no clicks in telemetry');

// merge clicks close together (e.g. open menu + pick item) into one region.
// Every click's position is kept, not just the last: a merged region can span
// clicks far apart on screen, and the compositor pans across them rather than
// framing only the final one (which would leave the earlier clicks off screen).
// ZOOM_MERGE_MS widens the gap for a flow whose steps sit a few seconds apart
// on one panel (tick, Stop, Resume), so the view stays zoomed and pans
// instead of zooming in and out at every click.
const MERGE_GAP_MS = Number(process.env.ZOOM_MERGE_MS || 2500);
// Page opens (assemble.mjs writes <video>.opens.json): a zoom never spans one,
// however close the clicks on either side are. Takes assembled before it
// existed have no file and merge on time alone.
const opensPath = `${videoPath}.opens.json`;
const openTimes = fs.existsSync(opensPath)
  ? JSON.parse(fs.readFileSync(opensPath, 'utf8')).map((o) => o.atMs)
  : [];
const openBetween = (a, b) => openTimes.some((t) => t > a && t < b);
const groups = [];

for (const c of clicks) {
  const point = { atMs: c.timeMs, cx: c.cx, cy: c.cy };
  const g = groups.at(-1);

  if (g && c.timeMs - g.last <= MERGE_GAP_MS && !openBetween(g.last, c.timeMs)) {
    g.last = c.timeMs;
    g.points.push(point);
  } else {
    groups.push({ first: c.timeMs, last: c.timeMs, points: [point] });
  }
}

// avoid zoom flutter: if two regions would sit <800ms apart, hold one zoom
const MIN_REGION_GAP_MS = 800;
for (let i = groups.length - 2; i >= 0; i--) {
  const a = groups[i];
  const b = groups[i + 1];
  if (b.first - 1200 - (a.last + 1600) < MIN_REGION_GAP_MS && !openBetween(a.last, b.first)) {
    a.last = b.last;
    a.points.push(...b.points);
    groups.splice(i + 1, 1);
  }
}

const clamp = (v) => Math.min(0.92, Math.max(0.08, v));
const lastTelemetryMs = telemetry[telemetry.length - 1].timeMs;

const zoomRegions = groups.map((g, i) => ({
  id: `z${i + 1}`,
  startMs: Math.max(0, g.first - 1200),
  endMs: Math.min(g.last + 1600, lastTelemetryMs + 1500),
  // 3 = 1.75x (compose.mjs DEPTH_SCALE). Dense settings pages want 2 (1.5x):
  // at 1.75x a click on a right-hand checkbox crops away the row's label.
  depth: Number(process.env.ZOOM_DEPTH ?? 3),
  // `focus` is the region's framing when nothing pans; `focusTrack` is what the
  // compositor follows when a merged region covers several click positions
  focus: { cx: clamp(g.points[0].cx), cy: clamp(g.points[0].cy) },
  focusTrack: g.points.map((p) => ({
    atMs: p.atMs,
    cx: clamp(p.cx),
    cy: clamp(p.cy),
  })),
  mode: 'manual',
}));

// ZOOM_RAMP_MS / ZOOM_PAN_MS: how long the camera takes to zoom in or out and
// to pan between points (compose.mjs reads them from the project's frame;
// 500 and 700 when unset). Longer reads calmer: a zoom no longer snaps.
const num = (k) => (process.env[k] == null || process.env[k] === '' ? null : Number(process.env[k]));
const frame = Object.fromEntries(
  [['rampMs', num('ZOOM_RAMP_MS')], ['panMs', num('ZOOM_PAN_MS')]].filter(([, v]) => v != null && v > 0),
);
const frameOrNull = Object.keys(frame).length ? frame : null;

const projectPath = projectFile();
fs.writeFileSync(
  projectPath,
  JSON.stringify({ version: 1, videoPath, editor: { zoomRegions, ...(frameOrNull ? { frame: frameOrNull } : {}) } }, null, 1),
);

console.log(projectPath);
console.log(
  zoomRegions
    .map((z) => {
      const pts = z.focusTrack
        .map((p) => `(${p.cx.toFixed(2)},${p.cy.toFixed(2)})@${p.atMs}ms`)
        .join(' -> ');
      return ` ${z.id}: ${z.startMs}..${z.endMs}ms  ${pts}`;
    })
    .join('\n'),
);

console.log('\nnext: node compose.mjs');