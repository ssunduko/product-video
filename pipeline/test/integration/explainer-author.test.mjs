// explainer-author.mjs from the command line, in a temp folder: generating
// from a storyboard and its flow, then --check catching a hand edit, a flow
// changed after generation, and a missing sidecar; the committed example
// passing; and the generated sketch3d shots, timed by voiceover.mjs --estimate,
// drawn into a real frame (panel, ticks, a cross, an image).

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { hasFfmpeg, tempDir, runStage, ROOT } from './helpers.mjs';

const SB = (flow) => ({
  name: 'demo',
  flow,
  title: 'A demo',
  look: 'sketch3d',
  sections: [
    { id: 'one', say: 'It starts [#start] here.', sources: ['a page'] },
    { id: 'two', say: 'Then [#then] it is done.', hold: 1, sources: ['a page'] },
  ],
  shots: [
    { id: 'a', sections: ['one'], duration: 3, nodes: [{ id: 'n', label: 'Start', icon: 'play', at: '#start' }] },
    { id: 'b', sections: ['two'], duration: 3, layout: 'manual', nodes: [{ id: 'n', label: 'Done', x: 400, y: 540, at: -1 }], split: { title: 'Checked', items: [{ text: 'It ran', at: 0.3 }, { text: 'Nothing broke', mark: 'cross', at: 0.6 }] } },
  ],
});

describe('explainer-author.mjs', () => {
  let dir;
  let flow;
  let board;

  before(() => {
    dir = tempDir('author');
    flow = path.join(dir, 'demo.flow');
    fs.writeFileSync(flow, 'name: demo\nScenes:\n1. Start\n');
    board = path.join(dir, 'storyboard.json');
    fs.writeFileSync(board, JSON.stringify(SB(flow)));
  });

  test('generates the script, the shots and the sidecar; --check passes', () => {
    const r = runStage('explainer-author.mjs', [board]);
    assert.equal(r.code, 0, r.out);
    for (const f of ['script.md', 'explainer.json', 'explainer.provenance.json']) assert.ok(fs.existsSync(path.join(dir, f)), f);
    const c = runStage('explainer-author.mjs', ['--check', board]);
    assert.equal(c.code, 0, c.out);
    assert.match(c.out, /1 storyboard\(s\) checked, all generated files match/);
  });

  test('a hand edit to a generated file fails the check, and says so', () => {
    const script = path.join(dir, 'script.md');
    const was = fs.readFileSync(script, 'utf8');
    fs.writeFileSync(script, was.replace('It starts', 'It begins'));
    const c = runStage('explainer-author.mjs', ['--check', board]);
    assert.notEqual(c.code, 0);
    assert.match(c.out, /script\.md: edited by hand/);
    fs.writeFileSync(script, was);
  });

  test('a flow changed after generation fails the check', () => {
    const was = fs.readFileSync(flow, 'utf8');
    fs.writeFileSync(flow, `${was}2. Something new\n`);
    const c = runStage('explainer-author.mjs', ['--check', board]);
    assert.notEqual(c.code, 0);
    assert.match(c.out, /changed after the storyboard was generated/);
    fs.writeFileSync(flow, was);
    assert.equal(runStage('explainer-author.mjs', ['--check', board]).code, 0, 'restored');
  });

  test('a missing sidecar fails the check', () => {
    const side = path.join(dir, 'explainer.provenance.json');
    const was = fs.readFileSync(side, 'utf8');
    fs.rmSync(side);
    const c = runStage('explainer-author.mjs', ['--check', board]);
    assert.notEqual(c.code, 0);
    assert.match(c.out, /no explainer\.provenance\.json/);
    fs.writeFileSync(side, was);
  });

  test('the committed example matches its storyboard', () => {
    const c = runStage('explainer-author.mjs', ['--check', path.join(ROOT, 'explainers', 'example-review', 'storyboard.json')]);
    assert.equal(c.code, 0, c.out);
  });

  test('the generated sketch3d shots draw a panel with ticks and a cross, and an image', { skip: !hasFfmpeg && 'ffmpeg not found' }, () => {
    // a blue square as the image, to find in the frame
    const png = path.join(dir, 'blue.png');
    const c = createCanvas(64, 64);
    c.getContext('2d').fillStyle = '#0000ff';
    c.getContext('2d').fillRect(0, 0, 64, 64);
    fs.writeFileSync(png, c.toBuffer('image/png'));
    const spec = JSON.parse(fs.readFileSync(path.join(dir, 'explainer.json'), 'utf8'));
    spec.shots[1].nodes[0].image = png;
    const withImage = path.join(dir, 'image.explainer.json');
    fs.writeFileSync(withImage, JSON.stringify(spec));
    // the shots cue on spoken markers: time the generated script, for free
    const est = path.join(dir, 'est');
    assert.equal(runStage('voiceover.mjs', [path.join(dir, 'script.md'), '-o', est, '--estimate']).code, 0);
    const timing = path.join(est, 'timing.json');
    const at = JSON.parse(fs.readFileSync(timing, 'utf8')).sections.two.end - 0.1;
    const still = path.join(dir, 'split.png');
    const r = runStage('explainer.mjs', [withImage, '--timing', timing, '--frame', String(at), '-o', still]);
    assert.equal(r.code, 0, r.out);
    const img = createCanvas(1920, 1080).getContext('2d');
    // read the PNG back through a canvas
    return import('@napi-rs/canvas').then(async ({ loadImage }) => {
      img.drawImage(await loadImage(fs.readFileSync(still)), 0, 0);
      const count = (x0, x1, test) => {
        const px = img.getImageData(x0, 0, x1 - x0, 1080).data;
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (test(px[i], px[i + 1], px[i + 2])) n++;
        return n;
      };
      assert.ok(count(1000, 1920, (r2, g, b) => r2 > 250 && g > 250 && b > 250) > 100000, 'the white panel on the right');
      assert.ok(count(1000, 1920, (r2, g, b) => g > 150 && r2 < 120 && b < 150) > 200, 'green ticks');
      assert.ok(count(1000, 1920, (r2, g, b) => r2 > 180 && g < 80 && b < 80) > 100, 'a red cross');
      assert.ok(count(0, 960, (r2, g, b) => b > 220 && r2 < 40 && g < 40) > 500, 'the image on the left');
    });
  });
});
