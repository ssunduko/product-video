// The icons look (diagram.mjs) and node motion (explainer.mjs): accent titles,
// icon discs and chips, arrows between discs, the split panel's title fitting
// its panel, nodes that glide to new places with their marks, and the gate's
// overlap exemption.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { normaliseDiagram, layoutDiagram, richWrap } from '../../diagram.mjs';
import { prepareExplainer, checkLayout } from '../../explainer.mjs';

const ctx = () => createCanvas(10, 10).getContext('2d');

describe('richWrap', () => {
  test('starred words are accents, one word or several', () => {
    const c = ctx();
    c.font = '40px sans-serif';
    assert.deepEqual(richWrap(c, 'Inbox as a *bucket*', 5000), [[{ t: 'Inbox', accent: false }, { t: 'as', accent: false }, { t: 'a', accent: false }, { t: 'bucket', accent: true }]]);
    const many = richWrap(c, 'Special *use cases* here', 5000)[0];
    assert.deepEqual(many.map((w) => w.accent), [false, true, true, false]);
  });

  test('wraps to the width given', () => {
    const c = ctx();
    c.font = '40px sans-serif';
    assert.ok(richWrap(c, 'one two three four five six seven', 200).length > 1);
  });
});

describe('icons-look geometry', () => {
  const lay = (spec) => layoutDiagram(normaliseDiagram({ layout: 'manual', look: 'icons', ...spec }), ctx());

  test('a node is a disc with its label under it; "size" scales the disc; a pill is a chip', () => {
    const L = lay({ nodes: [{ id: 'a', label: 'A', icon: 'store', x: 400, y: 500 }, { id: 'b', label: 'B', icon: 'store', size: 2, x: 900, y: 500 }, { id: 'c', label: 'A chip', shape: 'pill', x: 1400, y: 500 }] });
    const a = L.geom.get('a');
    assert.equal(a.disc, 2 * a.r);
    assert.ok(a.h > a.disc, 'room for the label');
    assert.ok(Math.abs(L.geom.get('b').r - 2 * a.r) <= 1);
    assert.equal(L.geom.get('c').chip, true);
    assert.equal(L.geom.get('c').disc, undefined);
  });

  test('x, y is the centre of the icon: icons in a row line up, and the arrow between them runs level, however their labels wrap', () => {
    const L = lay({ nodes: [{ id: 'a', label: 'Short', icon: 'store', x: 400, y: 500 }, { id: 'b', label: 'A much longer label that wraps onto several lines of text here', icon: 'store', x: 1200, y: 500 }], edges: [{ from: 'a', to: 'b' }] });
    assert.ok(L.geom.get('b').lines.length > L.geom.get('a').lines.length, 'the labels do differ');
    const [p0, p1] = L.edges.get('a>b').pts;
    assert.equal(p0.y, p1.y, 'level');
    for (const id of ['a', 'b']) {
      const g = L.geom.get(id);
      assert.ok(Math.abs(L.pos.get(id).y - g.half.h + g.r - 500) < 1e-9, `${id}: its disc is centred on y 500`);
    }
    assert.ok(Math.abs(p0.y - 500) < 1e-9, 'at the discs, not the label boxes');
    assert.ok(p0.x < 400 + L.geom.get('a').r + 20, 'starting at the first disc');
  });

  test('the split title wraps and shrinks to fit its panel; a word that cannot fit fails the gate', () => {
    const L = lay({ nodes: [{ id: 'a', label: 'A', icon: 'store', x: 1400, y: 540 }], split: { side: 'left', title: 'A rather long title that would never fit on one line of the panel', items: [{ text: 'One' }] } });
    assert.ok(L.panel.titleLines.length <= 2);
    assert.ok(L.panel.titleMaxW <= L.panel.inner + 1);
    const E = prepareExplainer({ look: 'icons', shots: [{ id: 's', duration: 3, layout: 'manual', nodes: [{ id: 'a', label: 'A', icon: 'store', x: 1600, y: 540 }], split: { side: 'left', width: 0.25, title: 'Supercalifragilisticexpialidociousandthensome', items: [{ text: 'One' }] } }] });
    assert.deepEqual(checkLayout(E).findings.map((f) => `${f.level} ${f.check}`), ['FAIL split']);
  });

  test('a split logo must be a file', () => {
    assert.throws(() => normaliseDiagram({ layout: 'manual', nodes: [{ id: 'a', x: 1, y: 1 }], split: { logo: 'no/logo.png', items: [{ text: 'x' }] } }), /split logo "no\/logo.png" is not a file/);
  });
});

describe('badge offset', () => {
  test('a badge moves by its offset, in 1920-wide pixels', () => {
    const L0 = layoutDiagram(normaliseDiagram({ layout: 'manual', look: 'icons', nodes: [{ id: 'a', label: 'A', icon: 'store', x: 500, y: 500 }], badges: [{ on: 'a', text: 'Tag' }] }), ctx(), { width: 960, height: 540 });
    const L1 = layoutDiagram(normaliseDiagram({ layout: 'manual', look: 'icons', nodes: [{ id: 'a', label: 'A', icon: 'store', x: 500, y: 500 }], badges: [{ on: 'a', text: 'Tag', offset: [200, -40] }] }), ctx(), { width: 960, height: 540 });
    const b0 = [...L0.boxes.entries()].find(([el]) => el.text)[1];
    const b1 = [...L1.boxes.entries()].find(([el]) => el.text)[1];
    assert.ok(Math.abs(b1.x0 - b0.x0 - 100) < 1e-9 && Math.abs(b1.y0 - b0.y0 + 20) < 1e-9);
    assert.throws(() => normaliseDiagram({ nodes: [{ id: 'a' }], badges: [{ on: 'a', text: 'x', offset: [1] }] }), /offset must be \[dx, dy\]/);
  });
});

describe('moving nodes', () => {
  const spec = {
    look: 'flat',
    camera: false,
    shots: [{ id: 's', duration: 6, layout: 'manual', nodes: [
      { id: 'tag', label: 'Tag', color: 'red', emphasis: true, x: 400, y: 540, at: 0.1, moves: [{ x: 1500, y: 540, at: 2 }] },
    ], marks: [{ on: 'tag', type: 'check', at: 0.5 }] }],
  };
  // the centre of the red the node is filled with
  const redX = (E, t) => {
    const c = createCanvas(480, 270);
    E.draw(c.getContext('2d'), t);
    const px = c.getContext('2d').getImageData(0, 0, 480, 270).data;
    let sx = 0;
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] > 200 && px[i + 1] < 60 && px[i + 2] < 60) { sx += (i / 4) % 480; n++; }
    return sx / n;
  };

  test('a node glides to its move, eased, and stays there', () => {
    const E = prepareExplainer(spec, { width: 480, height: 270 });
    const before = redX(E, 1.5);
    const mid = redX(E, 2.4);
    const after = redX(E, 4);
    assert.ok(Math.abs(before - 100) < 15, `starts at x 400/1920 (${before})`);
    assert.ok(mid > before + 20 && mid < after - 20, `on its way (${mid})`);
    assert.ok(Math.abs(after - 375) < 15, `ends at x 1500/1920 (${after})`);
  });

  test('a move needs x and y; a move is a timed element', () => {
    assert.throws(() => normaliseDiagram({ layout: 'manual', nodes: [{ id: 'a', x: 1, y: 1, moves: [{ x: 3 }] }] }), /node "a" move 1 needs x and y/);
    const E = prepareExplainer(spec, { width: 480, height: 270 });
    assert.notEqual(E.key(2.2), E.key(2.4), 'frames during a move are drawn, not reused');
    assert.equal(E.key(4), E.key(5));
  });

  test('a node marked overlap may sit on another; others still fail', () => {
    const shot = (overlap) => ({ shots: [{ id: 's', duration: 3, layout: 'manual', nodes: [{ id: 'a', label: 'A', x: 400, y: 500 }, { id: 'b', label: 'B', x: 420, y: 510, overlap }] }] });
    assert.deepEqual(checkLayout(prepareExplainer(shot(true))).findings, []);
    assert.equal(checkLayout(prepareExplainer(shot(false))).verdict, 'FAIL');
  });
});
