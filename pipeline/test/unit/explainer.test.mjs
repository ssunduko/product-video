// Explainers (explainer.mjs): the spec, when shots start and end, how "at" and
// "out" resolve (seconds, markers, spoken words), how far an element has
// arrived at a moment, and that frames really change while things arrive and
// stay the same while nothing moves. Also the diagram parts it relies on:
// routes, badges and partial paths (diagram.mjs).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { normaliseExplainer, shotSpans, resolveTime, shotTimes, progressAt, prepareExplainer, normWord, ENTER, fitRect, cameraAt, planCamera, CAMERA, checkLayout } from '../../explainer.mjs';
import { normaliseDiagram, partialPath, edgeGeometry, layoutDiagram } from '../../diagram.mjs';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

const TWO = {
  shots: [
    { id: 'a', duration: 2, nodes: [{ id: 'x', label: 'X', at: 0.5 }] },
    {
      id: 'b',
      duration: 3,
      layout: 'manual',
      nodes: [
        { id: 'p', label: 'P', x: 400, y: 300, at: -1 },
        { id: 'q', label: 'Q', x: 1200, y: 700, at: 1 },
      ],
      edges: [{ from: 'p', to: 'q', route: 'elbow', at: 1.2 }],
      badges: [{ on: 'q', text: 'Live', at: 2 }],
    },
  ],
};

const TIMING = {
  sections: { hook: { start: 0.4, end: 3 }, flow: { start: 3.5, end: 9 }, end: { start: 9.5, end: 12 } },
  marks: { review: 6.25 },
  words: [
    { text: 'It', start: 3.5, end: 3.6 },
    { text: 'registers', start: 4, end: 4.5 },
    { text: 'the', start: 4.5, end: 4.6 },
    { text: 'campaign,', start: 4.6, end: 5.1 },
    { text: 'then', start: 6, end: 6.2 },
    { text: 'registers', start: 7, end: 7.5 },
    { text: 'again', start: 7.5, end: 8 },
    { text: 'registers', start: 10, end: 10.5 },
  ],
  duration: 12.8,
};

describe('normaliseExplainer', () => {
  test('defaults and the shot diagrams', () => {
    const x = normaliseExplainer(TWO);
    assert.equal(x.transition, 0.5);
    assert.equal(x.shots.length, 2);
    assert.equal(x.shots[1].d.layout, 'manual');
    assert.equal(x.shots[1].d.badges[0].color, 'orange');
    assert.equal(x.shots[1].d.edges[0].route, 'elbow');
  });

  test('the theme passes down to every shot unless a shot sets its own', () => {
    const x = normaliseExplainer({ theme: 'brand', shots: [{ id: 'a', duration: 1, nodes: [{ id: 'n' }] }, { id: 'b', duration: 1, theme: 'light', nodes: [{ id: 'n' }] }] });
    assert.deepEqual(x.shots.map((s) => s.d.theme), ['brand', 'light']);
  });

  test('names the problem, and which shot', () => {
    assert.throws(() => normaliseExplainer({}), /needs "shots"/);
    assert.throws(() => normaliseExplainer({ shots: [{ duration: 1, nodes: [{ id: 'n' }] }] }), /shot 1 has no id/);
    assert.throws(() => normaliseExplainer({ shots: [{ id: 'a', nodes: [{ id: 'n' }] }, { id: 'a', nodes: [{ id: 'n' }] }] }), /two shots are called "a"/);
    assert.throws(() => normaliseExplainer({ shots: [{ id: 'a', duration: -2, nodes: [{ id: 'n' }] }] }), /duration must be > 0/);
    assert.throws(() => normaliseExplainer({ shots: [{ id: 'a', nodes: [{ id: 'n', icon: 'nope-nope' }] }] }), /shot "a": node "n" icon "nope-nope"/);
    assert.throws(() => normaliseExplainer({ transition: -1, shots: [{ id: 'a', nodes: [{ id: 'n' }] }] }), /transition/);
  });
});

describe('shotSpans', () => {
  test('without narration, durations one after another', () => {
    assert.deepEqual(shotSpans(normaliseExplainer(TWO)), [{ id: 'a', start: 0, end: 2 }, { id: 'b', start: 2, end: 5 }]);
  });

  test('without narration, a shot needs a duration', () => {
    assert.throws(() => shotSpans(normaliseExplainer({ shots: [{ id: 'a', nodes: [{ id: 'n' }] }] })), /needs a "duration"/);
  });

  test('with narration: from its sections, the first from 0, each to the next start, the last with its hold', () => {
    const x = normaliseExplainer({
      shots: [
        { id: 'one', sections: ['hook'], nodes: [{ id: 'n' }] },
        { id: 'two', sections: ['flow', 'end'], hold: 1.5, nodes: [{ id: 'n' }] },
      ],
    });
    assert.deepEqual(shotSpans(x, TIMING), [{ id: 'one', start: 0, end: 3.5 }, { id: 'two', start: 3.5, end: 13.5 }]);
  });

  test('with narration: an unknown section, a shot with none, shots out of order', () => {
    const one = (sections) => normaliseExplainer({ shots: [{ id: 's', sections, nodes: [{ id: 'n' }] }] });
    assert.throws(() => shotSpans(one(['nope']), TIMING), /section "nope" is not in the narration \(sections: hook, flow, end\)/);
    assert.throws(() => shotSpans(one([]), TIMING), /names no narration sections/);
    const swapped = normaliseExplainer({ shots: [{ id: 'a', sections: ['flow'], nodes: [{ id: 'n' }] }, { id: 'b', sections: ['hook'], nodes: [{ id: 'n' }] }] });
    assert.throws(() => shotSpans(swapped, TIMING), /starts before "a"/);
  });
});

describe('resolveTime', () => {
  const shot = { start: 3.5, end: 9.5, marks: TIMING.marks, words: TIMING.words };

  test('seconds, and -1 for already there', () => {
    assert.equal(resolveTime(2.5, shot), 2.5);
    assert.equal(resolveTime(-1, shot), -1);
    assert.throws(() => resolveTime(-3, shot), /must be -1 or >= 0/);
  });

  test('a marker, from the shot start', () => {
    assert.equal(resolveTime('#review', shot), 2.75);
    assert.throws(() => resolveTime('#later', shot), /no \[#later\] marker in the narration \(markers: #review\)/);
  });

  test('a spoken word: the first time in this shot, or the n-th; case and punctuation ignored', () => {
    assert.equal(resolveTime('registers', shot), 0.5);
    assert.equal(resolveTime('Registers#2', shot), 3.5);
    near(resolveTime('campaign', shot), 1.1);
    assert.equal(resolveTime('the campaign', shot), 1);
  });

  test('a word from another shot, or not said enough times, is refused with what was said', () => {
    assert.throws(() => resolveTime('registers#3', shot), /not spoken 3 times in this shot \(closest: registers\)/);
    assert.throws(() => resolveTime('vetting', { ...shot, words: [] }), /no word timing/);
  });

  test('normWord drops case and punctuation', () => {
    assert.equal(normWord('Campaign,'), 'campaign');
    assert.equal(normWord("Reviewer's"), 'reviewers');
  });
});

describe('shotTimes and progressAt', () => {
  test('every element gets its time and its kind of entrance', () => {
    const x = normaliseExplainer(TWO);
    const times = shotTimes(x.shots[1], { start: 2, end: 5 });
    const [p, q] = x.shots[1].d.nodes;
    assert.deepEqual(times.get(p), { at: -1, out: null, dur: ENTER.node });
    assert.deepEqual(times.get(x.shots[1].d.edges[0]), { at: 1.2, out: null, dur: ENTER.edge });
    assert.deepEqual(times.get(x.shots[1].d.badges[0]), { at: 2, out: null, dur: ENTER.badge });
    assert.equal(times.get(q).at, 1);
  });

  test('leaving before arriving is refused', () => {
    const x = normaliseExplainer({ shots: [{ id: 's', duration: 3, nodes: [{ id: 'n', at: 2, out: 1 }] }] });
    assert.throws(() => shotTimes(x.shots[0], { start: 0, end: 3 }), /node "n" leaves \(1.00s\) before it arrives \(2.00s\)/);
  });

  test('progress: nothing before, part way during, all after; -1 is all from the start; out fades', () => {
    const tm = { at: 1, out: 3, dur: 0.5 };
    assert.deepEqual(progressAt(tm, 0.5), { p: 0, a: 1 });
    assert.deepEqual(progressAt(tm, 1.25), { p: 0.5, a: 1 });
    assert.deepEqual(progressAt(tm, 2), { p: 1, a: 1 });
    near(progressAt(tm, 3 + 0.45 / 2).a, 0.5);
    assert.equal(progressAt(tm, 4).a, 0);
    assert.deepEqual(progressAt({ at: -1, out: null, dur: 0.5 }, 0), { p: 1, a: 1 });
  });
});

describe('prepareExplainer', () => {
  const W = 480;
  const H = 270;
  const inkAt = (E, T) => {
    const c = createCanvas(W, H);
    E.draw(c.getContext('2d'), T);
    const px = c.getContext('2d').getImageData(0, 0, W, H).data;
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] < 200 || px[i + 1] < 200) n++;
    return n;
  };

  test('more is drawn as elements arrive; the duration is the shots', () => {
    const E = prepareExplainer(TWO, { width: W, height: H });
    assert.equal(E.duration, 5);
    assert.ok(inkAt(E, 0.1) < inkAt(E, 1.5), 'the first node arrives');
    assert.ok(inkAt(E, 3.05) < inkAt(E, 4.9), 'the second shot builds up');
  });

  test('the key is the same while nothing moves and changes while something does', () => {
    const E = prepareExplainer(TWO, { width: W, height: H });
    assert.equal(E.key(1.2), E.key(1.9), 'shot a is still');
    assert.notEqual(E.key(0.6), E.key(0.7), 'node x is arriving');
    assert.notEqual(E.key(2.1), E.key(2.2), 'the dissolve into shot b');
    assert.notEqual(E.key(1.9), E.key(2.1));
  });

  test('timing errors come out before any frame is drawn', () => {
    const spec = { shots: [{ id: 's', sections: ['hook'], nodes: [{ id: 'n', at: '#nope' }] }] };
    assert.throws(() => prepareExplainer(spec, { timing: TIMING, width: W, height: H }), /shot "s" node "n" "at" "#nope": no \[#nope\] marker/);
  });
});

describe('diagram routes, badges and partial paths', () => {
  const d = normaliseDiagram({
    layout: 'manual',
    nodes: [{ id: 'a', x: 100, y: 100 }, { id: 'b', x: 600, y: 500 }],
    edges: [{ from: 'a', to: 'b', route: 'elbow' }, { from: 'b', to: 'a', route: 'below', offset: 50 }],
  });
  const geom = new Map([['a', { half: { w: 50, h: 40 } }], ['b', { half: { w: 50, h: 40 } }]]);
  const pos = new Map([['a', { x: 100, y: 100 }], ['b', { x: 600, y: 500 }]]);
  const byId = new Map(d.nodes.map((n) => [n.id, n]));

  test('an elbow goes across from the source, then down into the target', () => {
    const g = edgeGeometry(d.edges[0], byId, geom, pos, 1);
    assert.deepEqual(g.pts.map((p) => [Math.round(p.x), Math.round(p.y)]), [[162, 100], [600, 100], [600, 444]]);
  });

  test('below loops under both shapes, offset past the lower one', () => {
    const g = edgeGeometry(d.edges[1], byId, geom, pos, 1);
    assert.deepEqual(g.pts.map((p) => [p.x, p.y]), [[600, 552], [600, 590], [100, 590], [100, 156]]);
    assert.deepEqual(g.label, { x: 350, y: 590 });
  });

  test('a loop below a captioned shape starts under its caption', () => {
    const cd = normaliseDiagram({
      layout: 'manual',
      nodes: [{ id: 'a', x: 100, y: 100, caption: 'Customer' }, { id: 'b', x: 600, y: 100 }],
      edges: [{ from: 'b', to: 'a', route: 'below', offset: 50 }],
    });
    const g = edgeGeometry(cd.edges[0], new Map(cd.nodes.map((n) => [n.id, n])), geom, new Map([['a', { x: 100, y: 100 }], ['b', { x: 600, y: 100 }]]), 1);
    assert.deepEqual(g.pts.map((p) => [p.x, p.y]), [[600, 152], [600, 238], [100, 238], [100, 204]]);
  });

  test('a straight arrow leaving a captioned shape downwards starts under the caption', () => {
    const cd = normaliseDiagram({
      layout: 'manual',
      nodes: [{ id: 'a', x: 100, y: 100, caption: 'Partner' }, { id: 'b', x: 100, y: 500 }],
      edges: [{ from: 'a', to: 'b' }],
    });
    const g = edgeGeometry(cd.edges[0], new Map(cd.nodes.map((n) => [n.id, n])), geom, new Map([['a', { x: 100, y: 100 }], ['b', { x: 100, y: 500 }]]), 1);
    assert.deepEqual(g.pts.map((p) => [p.x, p.y]), [[100, 200], [100, 444]]);
  });

  test('partialPath stops part way along by length', () => {
    const g = { pts: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }] };
    assert.deepEqual(partialPath(g, 0.25), [{ x: 0, y: 0 }, { x: 50, y: 0 }]);
    assert.deepEqual(partialPath(g, 0.75), [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }]);
    assert.deepEqual(partialPath(g, 1), g.pts);
  });

  test('badges and routes are checked', () => {
    const base = { nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b' }] };
    assert.throws(() => normaliseDiagram({ ...base, badges: [{ on: 'z', text: 'x' }] }), /badge 1 is on "z", which is neither a node nor an edge/);
    assert.throws(() => normaliseDiagram({ ...base, badges: [{ on: 'a' }] }), /badge 1 has no text/);
    assert.doesNotThrow(() => normaliseDiagram({ ...base, badges: [{ on: 'a>b', text: 'ok' }] }));
    assert.throws(() => normaliseDiagram({ ...base, edges: [{ from: 'a', to: 'b', route: 'zigzag' }] }), /route must be one of straight, elbow, below, above/);
    assert.equal(normaliseDiagram({ ...base, badges: [{ on: 'a', text: 'x', step: 4 }] }).steps, 4);
  });
});

describe('camera', () => {
  const W = 1920;
  const H = 1080;
  const full = { x0: 0, y0: 0, x1: W, y1: H };
  const box = (x, y, w = 200, h = 150) => ({ x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 });
  const zoom = (r) => W / (r.x1 - r.x0);

  test('fitRect: padded, no closer than maxZoom, frame-shaped, inside the frame', () => {
    const r = fitRect(box(1800, 1000), W, H, { maxZoom: 1.5, pad: 90 });
    near(zoom(r), 1.5);
    near((r.x1 - r.x0) / (r.y1 - r.y0), W / H);
    assert.ok(r.x1 <= W + 1e-9 && r.y1 <= H + 1e-9, 'kept inside the frame');
    assert.ok(r.x0 <= 1700 - 90 && r.y0 <= 925 - 90);
    assert.deepEqual(fitRect({ x0: 0, y0: 0, x1: 1900, y1: 100 }, W, H), full, 'too wide to zoom: the whole frame');
  });

  test('cameraAt eases from one view to the next and holds after', () => {
    const to = { x0: 100, y0: 100, x1: 1060, y1: 640 };
    const moves = [{ t0: 1, t1: 2, from: full, to }];
    assert.deepEqual(cameraAt(moves, 0.5, W, H), full);
    near(cameraAt(moves, 1.5, W, H).x0, 50);
    assert.deepEqual(cameraAt(moves, 5, W, H), to);
  });

  test('a beat that stays moves in on it; the shot ends wide, before its end', () => {
    const moves = planCamera([{ at: 1, box: box(400, 300) }], 10, W, H);
    assert.equal(moves.length, 2);
    near(moves[0].t0, 1 - CAMERA.leadS);
    assert.ok(zoom(moves[0].to) > 1.15);
    assert.deepEqual(moves[1].to, full);
    assert.ok(moves[1].t1 <= 10 - CAMERA.settleS + 1e-9);
    assert.deepEqual(cameraAt(moves, 10, W, H), full);
  });

  test('a short shot, or a beat too short to hold, does not move', () => {
    assert.deepEqual(planCamera([{ at: 0.5, box: box(400, 300) }], 3, W, H), []);
    // the first beat holds 1.5 s and does not fit with the next: no move for it
    const moves = planCamera([{ at: 1, box: box(150, 100) }, { at: 2.3, box: box(1700, 950) }], 6, W, H);
    near(moves[0].t0, 2.3 - CAMERA.leadS);
    assert.ok(moves[0].to.x1 >= 1600, 'the move is to the second beat');
  });

  test('a view takes in the beats of the next seconds when they fit, so they land in it', () => {
    const moves = planCamera([{ at: 1, box: box(500, 400) }, { at: 3, box: box(900, 400) }], 12, W, H);
    assert.equal(moves.length, 2, 'one move in, one pull back');
    const v = moves[0].to;
    assert.ok(v.x0 <= 400 && v.x1 >= 1000, 'both beats framed');
  });

  test('a view never cuts what is on screen: it grows to take it in whole', () => {
    const present = { at: -1, out: null, box: box(1150, 300, 400, 150) };
    const moves = planCamera([{ at: 1, box: box(700, 300) }], 10, W, H, {}, [present]);
    const v = moves[0].to;
    assert.ok(v.x1 >= 1350 + 45, 'the shape already there is inside, with room');
    const without = planCamera([{ at: 1, box: box(700, 300) }], 10, W, H);
    assert.ok(without[0].to.x1 < 1350, 'and it would have been cut without the rule');
  });

  test('camera: false for the video or a shot, maxZoom checked', () => {
    assert.equal(normaliseExplainer({ camera: false, shots: [{ id: 'a', nodes: [{ id: 'n' }] }] }).camera, null);
    assert.equal(normaliseExplainer({ shots: [{ id: 'a', camera: false, nodes: [{ id: 'n' }] }] }).shots[0].camera, false);
    assert.equal(normaliseExplainer({ camera: { maxZoom: 2 }, shots: [{ id: 'a', nodes: [{ id: 'n' }] }] }).camera.maxZoom, 2);
    assert.throws(() => normaliseExplainer({ camera: { maxZoom: 5 }, shots: [{ id: 'a', nodes: [{ id: 'n' }] }] }), /maxZoom must be between 1 and 3/);
    const E = prepareExplainer({ camera: false, shots: [{ id: 'a', duration: 10, nodes: [{ id: 'n', label: 'N', at: 1 }] }] }, { width: 480, height: 270 });
    assert.deepEqual(E.shots[0].moves, []);
  });

  test('element boxes: a node with its caption, a badge on its top edge', () => {
    const d = normaliseDiagram({ layout: 'manual', nodes: [{ id: 'a', label: 'A', caption: 'A long caption here', x: 960, y: 540 }], badges: [{ on: 'a', text: 'Live' }] });
    const L = layoutDiagram(d, createCanvas(10, 10).getContext('2d'), { width: W, height: H });
    const n = L.boxes.get(d.nodes[0]);
    const g = L.geom.get('a');
    assert.ok(n.y1 > 540 + g.half.h + 20, 'the caption is inside the node box');
    assert.ok(n.x1 - n.x0 >= g.capW - 1e-9, 'as wide as the caption');
    const b = L.boxes.get(d.badges[0]);
    near((b.y0 + b.y1) / 2, 540 - g.half.h);
  });
});

describe('checkLayout', () => {
  const E = (shot) => prepareExplainer({ shots: [{ id: 's', duration: 6, layout: 'manual', ...shot }] }, { width: 1920, height: 1080 });
  const checks = (shot) => checkLayout(E(shot)).findings.map((f) => `${f.level} ${f.check}`);

  test('a clean shot passes', () => {
    const r = checkLayout(E({ nodes: [{ id: 'a', label: 'A', x: 400, y: 500 }, { id: 'b', label: 'B', x: 1400, y: 500 }], edges: [{ from: 'a', to: 'b', label: 'go' }] }));
    assert.deepEqual(r, { verdict: 'PASS', findings: [] });
  });

  test('overlapping shapes and a shape off the frame fail', () => {
    assert.deepEqual(checks({ nodes: [{ id: 'a', label: 'A', x: 400, y: 500 }, { id: 'b', label: 'B', x: 450, y: 520 }] }), ['FAIL overlap']);
    assert.deepEqual(checks({ nodes: [{ id: 'a', label: 'Edge', x: 1900, y: 500 }] }), ['FAIL frame']);
  });

  test('shapes that are never on screen together do not overlap', () => {
    assert.deepEqual(checks({ nodes: [{ id: 'a', label: 'A', x: 400, y: 500, at: 0, out: 2 }, { id: 'b', label: 'B', x: 450, y: 520, at: 3 }] }), []);
  });

  test('a badge on another shape fails; a label on a shape and a stranger on a band warn', () => {
    assert.deepEqual(checks({ nodes: [{ id: 'a', label: 'A', x: 400, y: 500 }, { id: 'b', label: 'B', x: 560, y: 450 }], badges: [{ on: 'a', text: 'A long badge text' }] }), ['FAIL badge']);
    assert.deepEqual(checks({ nodes: [{ id: 'a', label: 'A', x: 400, y: 500 }, { id: 'b', label: 'B', x: 640, y: 500 }], edges: [{ from: 'a', to: 'b', label: 'a rather long label' }] }).every((c) => c === 'WARN label'), true);
    assert.deepEqual(checks({ nodes: [{ id: 'a', label: 'A', x: 400, y: 500 }, { id: 'b', label: 'B', x: 900, y: 500 }, { id: 'c', label: 'C', x: 650, y: 500 }], groups: [{ nodes: ['a', 'b'] }] }), ['WARN band']);
  });
});
