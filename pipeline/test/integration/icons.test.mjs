// The icons look from the command line: a split shot rendered to a real still
// has the soft blue backdrop, the logo and the filled checkboxes on the left,
// and the picture's white card on the right. No network.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { tempDir, runStage } from './helpers.mjs';

describe('explainer.mjs, icons look', () => {
  let dir;
  let spec;

  before(() => {
    dir = tempDir('icons');
    // a red block stands in for the logo, to find it in the frame
    const logo = path.join(dir, 'logo.png');
    const c = createCanvas(300, 80);
    c.getContext('2d').fillStyle = '#ff0000';
    c.getContext('2d').fillRect(0, 0, 300, 80);
    fs.writeFileSync(logo, c.toBuffer('image/png'));
    spec = path.join(dir, 'icons.explainer.json');
    fs.writeFileSync(spec, JSON.stringify({
      look: 'icons',
      shots: [{
        id: 's', duration: 4, layout: 'manual',
        nodes: [{ id: 'a', label: 'Brand', icon: 'store', size: 2, x: 1370, y: 540, at: 0.2 }],
        split: { side: 'left', logo, title: 'Your *brand*', items: [{ text: 'Business name', at: 0.4 }, { text: 'Website', at: 0.8 }, { text: 'Never this', mark: 'cross', at: 1.2 }] },
      }],
    }));
  });

  test('a split still: backdrop, logo and filled checkboxes left, the white card right', async () => {
    const png = path.join(dir, 'still.png');
    const r = runStage('explainer.mjs', [spec, '--frame', '3.9', '-o', png]);
    assert.equal(r.code, 0, r.out);
    const img = createCanvas(1920, 1080).getContext('2d');
    img.drawImage(await loadImage(fs.readFileSync(png)), 0, 0);
    const count = (x0, y0, x1, y1, ok) => {
      const px = img.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (ok(px[i], px[i + 1], px[i + 2])) n++;
      return n;
    };
    const [r0, g0, b0] = img.getImageData(20, 1060, 1, 1).data;
    assert.ok(b0 > r0 && b0 > 200, `a soft blue backdrop (${r0},${g0},${b0})`);
    assert.ok(count(0, 0, 900, 400, (r1, g, b) => r1 > 230 && g < 40 && b < 40) > 5000, 'the logo, top left');
    assert.ok(count(0, 400, 120, 1080, (r1, g, b) => b > 180 && r1 < 120 && g < 200 && g > 80) > 1500, 'filled blue checkboxes');
    assert.ok(count(0, 400, 120, 1080, (r1, g, b) => r1 > 180 && g < 80 && b < 80) > 300, 'a red cross box');
    assert.ok(count(1000, 150, 1800, 950, (r1, g, b) => r1 === 255 && g === 255 && b === 255) > 200000, 'the white card on the right');
  });

  test('stills of the same moment are the same picture', () => {
    const a = path.join(dir, 'a.png');
    const b = path.join(dir, 'b.png');
    assert.equal(runStage('explainer.mjs', [spec, '--frame', '1.0', '-o', a]).code, 0);
    assert.equal(runStage('explainer.mjs', [spec, '--frame', '1.0', '-o', b]).code, 0);
    assert.ok(fs.readFileSync(a).equals(fs.readFileSync(b)));
  });
});
