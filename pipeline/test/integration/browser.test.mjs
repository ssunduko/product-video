// The driver's in-page code in a real (headless) Chrome: which box a red frame
// draws round (frameContainer, target.mjs), and the repaint after a wait that
// makes the screencast send a fresh frame (forceRepaint: that it changes the
// page every time; the screencast itself is not reliable headless). Both ran only in
// takes before, where a frame cutting through text was found in visual review.
// Needs Chrome (CHROME_PATH, or where driver.mjs looks); no network.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import { CHROME } from './helpers.mjs';
import { frameContainer, forceRepaint } from '../../target.mjs';

const PAGE = `<!doctype html><html><body style="margin:0;font:16px sans-serif">
  <ul style="list-style:none;margin:0;padding:0;width:400px">
    <li id="row" style="padding:10px 16px"><span id="name">Maya Brooks</span></li>
  </ul>
  <div id="field" style="border:1px solid #ccc;padding:8px;width:300px;margin:20px"><span id="label">Email</span></div>
  <button id="btn" style="margin:20px">Save</button>
  <span id="bare">Plain text</span>
  <div id="wide" style="background:#eee;width:100%"><span id="wideText">Across the whole page</span></div>
  <div id="tall" style="background:#eef;height:400px;width:300px"><span id="tallText">In a tall panel</span></div>
  <div role="option" id="opt" style="padding:6px;width:200px"><div><span id="optText">An option</span></div></div>
</body></html>`;

describe('the driver in a real browser', { skip: !CHROME && 'Chrome not found' }, () => {
  let browser;
  let page;

  before(async () => {
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--force-device-scale-factor=1'] });
    page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 900 });
    await page.setContent(PAGE);
  });
  after(async () => browser?.close());

  const frameOf = (id) => page.$eval(`#${id}`, frameContainer);
  const boxOf = (id) => page.$eval(`#${id}`, (n) => { const r = n.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; });

  test('bare text in a list row, a bordered field or a role=option frames its container', async () => {
    for (const [text, box] of [['name', 'row'], ['label', 'field'], ['optText', 'opt']]) {
      const f = await frameOf(text);
      assert.ok(f, `${text}: no container found`);
      const b = await boxOf(box);
      assert.deepEqual({ l: f.l, t: f.t, w: f.w, h: f.h }, b, `${text} should frame #${box}`);
    }
  });

  test('a button, or text with no box round it, is framed as it is', async () => {
    assert.equal(await frameOf('btn'), null);
    assert.equal(await frameOf('bare'), null);
  });

  test('a container across the page or many lines tall is too big: the text is framed as it is', async () => {
    assert.equal(await frameOf('wideText'), null);
    assert.equal(await frameOf('tallText'), null);
  });

  // Whether the screencast then sends a frame cannot be tested here: a headless
  // Chrome sends screencast frames on repaint or not, per launch, whatever the
  // page does (measured: the same repaint 10/10 in one launch, 0/10 in the
  // next), and takes record in a visible window. What is checked is what makes
  // a frame necessary: every call leaves the page different from before.
  test('forceRepaint leaves the page different on every call, with one invisible pixel', async () => {
    const shades = [];
    for (let k = 0; k < 4; k++) {
      await page.evaluate(forceRepaint);
      shades.push(await page.$eval('#__pv_repaint', (n) => getComputedStyle(n).backgroundColor));
    }
    for (let k = 1; k < shades.length; k++) assert.notEqual(shades[k], shades[k - 1], shades.join(' | '));
    for (const c of shades) assert.ok(['rgba(0, 0, 0, 0.01)', 'rgba(0, 0, 0, 0.02)'].includes(c), `all but transparent: ${c}`);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#__pv_repaint').length), 1, 'one pixel, reused');
    const box = await page.$eval('#__pv_repaint', (n) => { const r = n.getBoundingClientRect(); return [r.width, r.height, r.right, r.bottom, getComputedStyle(n).pointerEvents]; });
    assert.deepEqual(box, [1, 1, 1200, 900, 'none'], '1px in the bottom-right corner, never in the way of a click');
  });
});
