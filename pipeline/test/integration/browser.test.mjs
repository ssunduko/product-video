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
import { frameContainer, forceRepaint, leaveUnsavedGuard, isCovered, settleBox, normaliseMocks, installMocks } from '../../target.mjs';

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

describe('a page that guards unsaved changes', { skip: !CHROME && 'Chrome not found' }, () => {
  // An editor's beforeunload handler raises the browser's "Leave site?" check
  // once the user has interacted with the page; the driver must leave, not hang.
  test('the driver leaves it for the next page instead of hanging', async () => {
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage();
      const seen = [];
      page.on('dialog', (d) => leaveUnsavedGuard(d, (m) => seen.push(m)));
      await page.setContent('<!doctype html><button id="edit">Edit</button><script>addEventListener("beforeunload", (e) => { e.preventDefault(); e.returnValue = ""; });</script>');
      await page.click('#edit'); // sticky activation: without it the check is skipped
      await page.goto('data:text/html,<title>next</title>', { timeout: 10000 });
      assert.equal(await page.title(), 'next');
      assert.equal(seen.length, 1, 'the leave-page check was raised and answered');
    } finally {
      await browser.close();
    }
  });
});

describe('an element covered by something else', { skip: !CHROME && 'Chrome not found' }, () => {
  // A conversation pane whose last rows sit under a message box drawn over the
  // pane's bottom: the driver must see them as covered and scroll them out from
  // under it (take 4 framed the message box instead of the row).
  test('a row under the message box is covered; scrolled into view, it is not', async () => {
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--force-device-scale-factor=1'] });
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 800, height: 600 });
      const rows = Array.from({ length: 30 }, (_, i) => `<div id="r${i}" style="height:40px">Row ${i}<svg id="icon${i}" width="10" height="10" style="pointer-events:none"></svg></div>`).join('');
      await page.setContent(`<!doctype html><body style="margin:0"><div id="pane" style="position:relative;height:600px;overflow:auto">${rows}</div><div id="composer" style="position:fixed;left:0;right:0;bottom:0;height:160px;background:#fff">Write a message</div></body>`);
      const covered = (id) => page.$eval(`#${id}`, isCovered);
      assert.equal(await covered('r2'), false, 'a row above the message box');
      assert.equal(await covered('r12'), true, 'a row under the message box (y 480-520)');
      assert.equal(await covered('r25'), false, 'off the screen is the other check, not this one');
      assert.equal(await covered('icon2'), false, 'an icon the pointer passes through is not covered');
      await page.$eval('#r12', (n) => n.scrollIntoView({ block: 'center' }));
      assert.equal(await covered('r12'), false, 'scrolled to the middle, it shows');
    } finally {
      await browser.close();
    }
  });
});

describe('an element the app is still scrolling', { skip: !CHROME && 'Chrome not found' }, () => {
  // The driver measures only once an element has stopped moving, so its own
  // scroll never fights a scroll the app is animating (two jolts in a take).
  test('settleBox waits out a smooth scroll and returns at once for a still element', async () => {
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--force-device-scale-factor=1'] });
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 800, height: 600 });
      const rows = Array.from({ length: 60 }, (_, i) => `<div id="r${i}" style="height:40px">Row ${i}</div>`).join('');
      await page.setContent(`<!doctype html><body style="margin:0"><div id="pane" style="height:600px;overflow:auto;scroll-behavior:smooth">${rows}</div></body>`);
      const still = await page.$eval('#r3', settleBox, 1000);
      assert.ok(still < 400, `a still element settles at once (${still} ms)`);
      const r = await page.$eval('#r40', (n, settle) => {
        document.getElementById('pane').scrollTop = 1200; // animated: scroll-behavior smooth
        const startTop = n.getBoundingClientRect().top;
        return new Function('return ' + settle)()(n, 3000).then((ms) => ({ ms, startTop, endTop: n.getBoundingClientRect().top, scrollTop: document.getElementById('pane').scrollTop }));
      }, settleBox.toString());
      assert.equal(r.scrollTop, 1200, 'measured after the scroll finished');
      assert.equal(Math.round(r.endTop), 400, 'row 40 ends 400px down (1600 - 1200)');
      assert.notEqual(Math.round(r.startTop), Math.round(r.endTop), 'it was still moving when the wait began');
    } finally {
      await browser.close();
    }
  });
});

describe('a request answered from a saved response', { skip: !CHROME && 'Chrome not found' }, () => {
  // mockResponses: an endpoint that is down on the day is answered in the
  // browser, after the delay the real server takes; every other request, and
  // the same URL with another method, goes on to the network.
  test('the page gets the saved answer, late; an unmatched request is not answered', async () => {
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage();
      const cdp = await page.createCDPSession();
      const log = [];
      await installMocks(cdp, normaliseMocks([
        { url: 'http://app.test/', body: '<!doctype html><title>app</title>', contentType: 'text/html' },
        { url: '*/api/v1/prompt/enhance', method: 'POST', body: { improved_prompt: 'Friendlier' }, delayMs: 400 },
      ]), (l) => log.push(l));
      await page.goto('http://app.test/');
      assert.equal(await page.title(), 'app', 'the page itself came from a mock');
      const r = await page.evaluate(async () => {
        const t = Date.now();
        const res = await fetch('/api/v1/prompt/enhance', { method: 'POST', body: '{}' });
        return { status: res.status, type: res.headers.get('content-type'), body: await res.json(), ms: Date.now() - t };
      });
      assert.equal(r.status, 200);
      assert.equal(r.type, 'application/json');
      assert.deepEqual(r.body, { improved_prompt: 'Friendlier' });
      assert.ok(r.ms >= 380, `answered after the delay (${r.ms} ms)`);
      const unmatched = await page.evaluate(() => fetch('/api/v1/prompt/enhance').then(() => 'answered', () => 'went to the network'));
      assert.equal(unmatched, 'went to the network', 'a GET is not the POST that was mocked (app.test does not resolve)');
      assert.ok(log.some((l) => /mocked: POST/.test(l)), log.join('\n'));
    } finally {
      await browser.close();
    }
  });
});
