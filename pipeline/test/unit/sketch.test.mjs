// The sketch3d look: hand-drawn strokes (sketch.mjs) and what diagram.mjs and
// explainer.mjs build on them: blocks, node images, marks, the split panel,
// cue offsets, and the layout gate's split and caption rules.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { rng, hashSeed, wobble, prefix } from '../../sketch.mjs';
import { normaliseDiagram, layoutDiagram, drawDiagram, preloadImages, edgeGeometry, byStep } from '../../diagram.mjs';
import { prepareExplainer, checkLayout, resolveTime, shotTimes, normaliseExplainer } from '../../explainer.mjs';

const ctx = () => createCanvas(10, 10).getContext('2d');
const lengthOf = (pts) => pts.slice(1).reduce((s, q, i) => s + Math.hypot(q.x - pts[i].x, q.y - pts[i].y), 0);

describe('sketch.mjs', () => {
  test('the same seed gives the same wobble; another seed another', () => {
    assert.equal(rng(7)(), rng(7)());
    assert.notEqual(rng(7)(), rng(8)());
    assert.equal(hashSeed('node:a'), hashSeed('node:a'));
    const line = [{ x: 0, y: 0 }, { x: 400, y: 0 }];
    assert.deepEqual(wobble(line, 3, 4), wobble(line, 3, 4));
    assert.notDeepEqual(wobble(line, 3, 4), wobble(line, 4, 4));
  });

  test('a wobbled line keeps its ends and stays near the line', () => {
    const w = wobble([{ x: 0, y: 0 }, { x: 400, y: 0 }], 11, 4);
    assert.deepEqual(w[0], { x: 0, y: 0 });
    assert.ok(Math.abs(w[w.length - 1].x - 400) < 1e-9 && Math.abs(w[w.length - 1].y) < 1e-9);
    assert.ok(w.every((p) => Math.abs(p.y) <= 4 * 1.4 + 1e-9), 'within the amplitude');
  });

  test('prefix draws the first part of a path by length', () => {
    const pts = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
    assert.ok(Math.abs(lengthOf(prefix(pts, 0.25)) - 50) < 1e-9);
    assert.deepEqual(prefix(pts, 1), pts);
  });
});

describe('the sketch3d spec', () => {
  const base = { layout: 'manual', nodes: [{ id: 'a', label: 'A', x: 400, y: 400 }] };

  test('look, marks and split are checked', () => {
    assert.throws(() => normaliseDiagram({ ...base, look: 'chalk' }), /look must be one of flat, sketch3d/);
    assert.throws(() => normaliseDiagram({ ...base, marks: [{ on: 'z' }] }), /mark 1 is on "z"/);
    assert.throws(() => normaliseDiagram({ ...base, marks: [{ on: 'a', type: 'star' }] }), /check or cross/);
    assert.throws(() => normaliseDiagram({ ...base, split: { items: [] } }), /a split needs items/);
    assert.throws(() => normaliseDiagram({ ...base, split: { items: [{ text: 'x' }], width: 0.9 } }), /between 0.25 and 0.6/);
    assert.throws(() => normaliseDiagram({ ...base, split: { items: [{}] } }), /item 1 has no text/);
    assert.throws(() => normaliseDiagram({ layout: 'manual', nodes: [{ id: 'a', image: 'no/such.png', x: 1, y: 1 }] }), /image "no\/such.png" is not a file/);
    const d = normaliseDiagram({ ...base, look: 'sketch3d', marks: [{ on: 'a' }], split: { items: [{ text: 'x', step: 2 }] } });
    assert.equal(d.marks[0].type, 'cross');
    assert.equal(d.split.items[0].mark, 'check');
    assert.equal(d.split.side, 'right');
    assert.equal(d.steps, 2);
  });

  test('a block is its front face plus its top and side: its box and its arrows take them in', () => {
    const flat = layoutDiagram(normaliseDiagram({ ...base, nodes: [...base.nodes, { id: 'b', label: 'B', x: 900, y: 400 }], edges: [{ from: 'a', to: 'b' }] }), ctx());
    const sk = layoutDiagram(normaliseDiagram({ ...base, look: 'sketch3d', nodes: [...base.nodes, { id: 'b', label: 'B', x: 900, y: 400 }], edges: [{ from: 'a', to: 'b' }] }), ctx());
    const { dx, dy } = sk.geom.get('a').depth;
    assert.ok(dx > 0 && dy > 0);
    const fb = flat.boxes.get(flat.nodeById.get('a'));
    const sb = sk.boxes.get(sk.nodeById.get('a'));
    assert.ok(Math.abs(sb.x1 - fb.x1 - dx) < 1e-9 && Math.abs(fb.y0 - sb.y0 - dy) < 1e-9);
    // the arrow leaves from the block's side face, not its front
    assert.ok(sk.edges.get('a>b').pts[0].x > flat.edges.get('a>b').pts[0].x + dx / 2 - 1e-9);
  });

  test('a split gives its side of the frame to the panel; the diagram keeps the rest', () => {
    const L = layoutDiagram(normaliseDiagram({ ...base, split: { items: [{ text: 'One' }, { text: 'Two' }] } }), ctx());
    assert.ok(L.panel.x0 > 960 && L.panel.x0 + L.panel.w <= 1920);
    assert.ok(L.area.x + L.area.w < L.panel.x0, 'the diagram area ends before the panel');
    assert.equal(L.panel.items.length, 2);
    assert.ok(L.panel.items[1].y > L.panel.items[0].y);
    const left = layoutDiagram(normaliseDiagram({ ...base, split: { side: 'left', items: [{ text: 'One' }] } }), ctx());
    assert.ok(left.panel.x0 < 200 && left.area.x > left.panel.x0 + left.panel.w);
  });

  test('a long list gets smaller type, never below 24 px', () => {
    const items = Array.from({ length: 14 }, (_, i) => ({ text: `Item number ${i} with quite a lot of words in it to wrap` }));
    const L = layoutDiagram(normaliseDiagram({ ...base, split: { items } }), ctx());
    assert.ok(L.panel.font >= 24 && L.panel.font < 44);
  });

  test('an image must be preloaded before it is drawn, and is drawn after', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-img-'));
    const png = path.join(dir, 'red.png');
    const c = createCanvas(64, 64);
    c.getContext('2d').fillStyle = '#ff0000';
    c.getContext('2d').fillRect(0, 0, 64, 64);
    fs.writeFileSync(png, c.toBuffer('image/png'));
    const spec = { layout: 'manual', look: 'sketch3d', nodes: [{ id: 'logo', label: 'Logo', image: png, x: 320, y: 180 }] };
    const draw = () => {
      const canvas = createCanvas(640, 360);
      const d = normaliseDiagram(spec);
      const g = canvas.getContext('2d');
      drawDiagram(g, d, layoutDiagram(d, g, { width: 640, height: 360 }), byStep(1));
      return canvas;
    };
    assert.throws(draw, /image .* was not loaded: await preloadImages/);
    await preloadImages(spec);
    const px = draw().getContext('2d').getImageData(0, 0, 640, 360).data;
    let red = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] > 220 && px[i + 1] < 40 && px[i + 2] < 40) red++;
    assert.ok(red > 200, `the image is drawn (${red} red pixels)`);
  });
});

describe('explainer: offsets, marks, lists and the gate', () => {
  test('a cue may be offset: "#marker+0.4" and "word+1"', () => {
    assert.ok(Math.abs(resolveTime('#a+0.4', { start: 1, marks: { a: 3 } }) - 2.4) < 1e-9);
    assert.equal(resolveTime('hi+1', { start: 0, words: [{ text: 'Hi', start: 2, end: 2.2 }] }), 3);
    assert.equal(resolveTime('register#2', { start: 0, words: [{ text: 'register', start: 1 }, { text: 'register', start: 4 }] }), 4);
  });

  test('marks and list items are timed elements with their own entrances', () => {
    const x = normaliseExplainer({ look: 'sketch3d', shots: [{ id: 's', duration: 5, layout: 'manual', nodes: [{ id: 'a', label: 'A', x: 300, y: 500 }], marks: [{ on: 'a', at: 1 }], split: { items: [{ text: 'One', at: 2 }] } }] });
    assert.equal(x.shots[0].d.look, 'sketch3d', 'the look passes down');
    const t = shotTimes(x.shots[0], { start: 0, end: 5 });
    assert.equal(t.get(x.shots[0].d.marks[0]).at, 1);
    assert.equal(t.get(x.shots[0].d.split.items[0]).at, 2);
  });

  test('a split shot keeps the camera still', () => {
    const E = prepareExplainer({ shots: [{ id: 's', duration: 10, layout: 'manual', nodes: [{ id: 'a', label: 'A', x: 300, y: 500, at: 1 }], split: { items: [{ text: 'One', at: 2 }] } }] }, { width: 480, height: 270 });
    assert.deepEqual(E.shots[0].moves, []);
  });

  test('the gate fails a shape on the panel, and judges labels against a shape and its caption apart', () => {
    const on = checkLayout(prepareExplainer({ shots: [{ id: 's', duration: 3, layout: 'manual', nodes: [{ id: 'a', label: 'A', x: 1400, y: 500 }], split: { items: [{ text: 'One' }] } }] }));
    assert.deepEqual(on.findings.map((f) => `${f.level} ${f.check}`), ['FAIL split']);
    // a caption much wider than its shape: a label beside the shape, above the caption, is fine
    const wide = checkLayout(prepareExplainer({ shots: [{ id: 's', duration: 3, layout: 'manual', look: 'sketch3d',
      nodes: [{ id: 'a', label: 'A', x: 400, y: 400 }, { id: 'b', label: 'B', caption: 'A very very long caption under it', x: 800, y: 400 }],
      edges: [{ from: 'a', to: 'b', label: 'go' }] }] }));
    assert.deepEqual(wide.findings, []);
  });
});
