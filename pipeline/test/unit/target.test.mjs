// Target options that condition the page (target.mjs): replaceText and
// blurSelectors, and the in-page text replacer.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadTarget, textReplacer, leaveUnsavedGuard, normaliseMocks, mockFor, urlPatternRegex } from '../../target.mjs';

const writeTarget = (cfg) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'target-'));
  const file = path.join(dir, 'unit.json');
  fs.writeFileSync(file, JSON.stringify({ app: 'https://example.com', ...cfg }));
  return file;
};

describe('loadTarget', () => {
  test('reads replaceText and blurSelectors', () => {
    const t = loadTarget(writeTarget({
      blurSelectors: ['.avatar'],
      replaceText: [{ from: 'Real Name', to: 'Maya Brooks' }, { from: 'RN', to: 'MB', whole: true }],
    }));
    assert.deepEqual(t.blurSelectors, ['.avatar']);
    assert.deepEqual(t.replaceText, [
      { from: 'Real Name', to: 'Maya Brooks', whole: false },
      { from: 'RN', to: 'MB', whole: true },
    ]);
  });

  test('defaults both to empty', () => {
    const t = loadTarget(writeTarget({}));
    assert.deepEqual(t.blurSelectors, []);
    assert.deepEqual(t.replaceText, []);
  });

  test('refuses a pair without a from', () => {
    assert.throws(() => loadTarget(writeTarget({ replaceText: [{ to: 'x' }] })), /replaceText\[0\]/);
  });

  test('reads extra CSS styles, and refuses anything but non-empty strings', () => {
    const rule = '[aria-label="Avatar_Image"] { background-image: none !important; }';
    assert.deepEqual(loadTarget(writeTarget({ styles: [rule] })).styles, [rule]);
    assert.deepEqual(loadTarget(writeTarget({})).styles, []);
    assert.throws(() => loadTarget(writeTarget({ styles: [''] })), /styles/);
    assert.throws(() => loadTarget(writeTarget({ styles: 'a { }' })), /styles/);
  });

  test('reads a pattern pair, and refuses an invalid or empty one', () => {
    const t = loadTarget(writeTarget({ replaceText: [{ pattern: 'meet\\.google\\.com/\\S+', to: 'meet.google.com/rqx-hvbn-tpw' }] }));
    assert.deepEqual(t.replaceText, [{ pattern: 'meet\\.google\\.com/\\S+', to: 'meet.google.com/rqx-hvbn-tpw' }]);
    assert.throws(() => loadTarget(writeTarget({ replaceText: [{ pattern: '(', to: 'x' }] })), /not a valid regular expression/);
    assert.throws(() => loadTarget(writeTarget({ replaceText: [{ pattern: '', to: 'x' }] })), /empty "pattern"/);
  });
});

// A minimal DOM: text nodes under one element, walked in order.
function fakeDom(texts, inputs = []) {
  const root = { nodeType: 1, nodeName: 'DIV', children: [] };
  root.children = texts.map(([value, parent = 'SPAN']) => ({ nodeType: 3, nodeValue: value, parentNode: { nodeName: parent } }));
  const saved = {};
  for (const k of ['document', 'NodeFilter', 'MutationObserver', 'setInterval']) saved[k] = globalThis[k];
  globalThis.document = {
    documentElement: root,
    activeElement: null,
    addEventListener() {},
    querySelectorAll: (sel) => (sel === 'input' ? inputs : []),
    createTreeWalker(node) {
      const list = node === root ? root.children : [];
      let i = 0;
      return { nextNode: () => list[i++] ?? null };
    },
  };
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  globalThis.MutationObserver = class { observe() {} };
  globalThis.setInterval = () => 0; // the input re-check timer would keep the test alive
  return { nodes: root.children, inputs, restore: () => Object.assign(globalThis, saved) };
}

describe('textReplacer', () => {
  test('replaces longest first, whole-only pairs on exact text, and skips scripts', () => {
    const dom = fakeDom([['Call with Pat Lane'], ['Pat'], ['Patio'], ['PL'], ['Pat Lane', 'SCRIPT']]);
    try {
      textReplacer([
        { from: 'Pat', to: 'Maya', whole: true },
        { from: 'Pat Lane', to: 'Maya Brooks' },
        { from: 'PL', to: 'MB', whole: true },
      ]);
      assert.deepEqual(dom.nodes.map((n) => n.nodeValue), ['Call with Maya Brooks', 'Maya', 'Patio', 'MB', 'Pat Lane']);
    } finally {
      dom.restore();
    }
  });

  test('a pattern swaps a value only known during the take (a meeting link), before names', () => {
    const dom = fakeDom([['Join: https://meet.google.com/abc-defg-hij today'], ['meet.google.com/xyz-uvwx-rst'], ['no link']]);
    try {
      textReplacer([
        { from: 'abc', to: 'NOPE' },
        { pattern: 'meet\\.google\\.com/[a-z]+-[a-z]+-[a-z]+', to: 'meet.google.com/rqx-hvbn-tpw' },
      ]);
      assert.deepEqual(dom.nodes.map((n) => n.nodeValue), ['Join: https://meet.google.com/rqx-hvbn-tpw today', 'meet.google.com/rqx-hvbn-tpw', 'no link']);
    } finally {
      dom.restore();
    }
  });

  test('replaces input values too (a Phone field), but not passwords', () => {
    const dom = fakeDom([], [{ type: 'text', value: '+1 212 555 0100' }, { type: 'password', value: '+1 212 555 0100' }]);
    try {
      textReplacer([{ from: '+1 212 555 0100', to: '+1 805 555 0147' }]);
      assert.deepEqual(dom.inputs.map((i) => i.value), ['+1 805 555 0147', '+1 212 555 0100']);
    } finally {
      dom.restore();
    }
  });
});

describe('textReplacer input setter', () => {
  test('a value the app sets is swapped as it is set, with no frame of the real one', () => {
    const dom = fakeDom([]);
    const saved = globalThis.HTMLInputElement;
    // a stand-in input whose `value` lives on the prototype, as in a browser
    class FakeInput { constructor(type = 'text') { this.type = type; this._v = ''; } }
    Object.defineProperty(FakeInput.prototype, 'value', {
      configurable: true, enumerable: true,
      get() { return this._v; }, set(v) { this._v = v; },
    });
    globalThis.HTMLInputElement = FakeInput;
    try {
      textReplacer([{ from: '+1 212 555 0100', to: '+1 805 555 0147' }]);
      const phone = new FakeInput();
      phone.value = '+1 212 555 0100';
      assert.equal(phone._v, '+1 805 555 0147', 'the stored value was never the real one');
      const pw = new FakeInput('password');
      pw.value = '+1 212 555 0100';
      assert.equal(pw._v, '+1 212 555 0100');
    } finally {
      globalThis.HTMLInputElement = saved;
      dom.restore();
    }
  });
});

describe('textReplacer attributes', () => {
  test('initials drawn by CSS from data-name are swapped like text', () => {
    const avatar = {
      nodeType: 1, nodeName: 'DIV', attrs: { 'data-name': 'PL' },
      getAttribute(a) { return this.attrs[a] ?? null; },
      setAttribute(a, v) { this.attrs[a] = v; },
    };
    const dom = fakeDom([]);
    document.documentElement.querySelectorAll = (sel) => (sel === '[data-name]' ? [avatar] : []);
    try {
      textReplacer([{ from: 'PL', to: 'MB', whole: true }]);
      assert.equal(avatar.attrs['data-name'], 'MB');
    } finally {
      dom.restore();
    }
  });
});

describe('leaveUnsavedGuard', () => {
  const fake = (type) => {
    const calls = [];
    return { calls, type: () => type, accept: async () => calls.push('accept'), dismiss: async () => calls.push('dismiss') };
  };

  test('answers the browser leave-page check with Leave', async () => {
    const d = fake('beforeunload');
    assert.equal(await leaveUnsavedGuard(d), true);
    assert.deepEqual(d.calls, ['accept']);
  });

  test('leaves an alert, a confirm and a prompt alone', async () => {
    for (const type of ['alert', 'confirm', 'prompt']) {
      const d = fake(type);
      assert.equal(await leaveUnsavedGuard(d), false, type);
      assert.deepEqual(d.calls, [], type);
    }
  });
});

describe('mockResponses', () => {
  test('reads a body inline or from a file, with defaults', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-'));
    fs.writeFileSync(path.join(dir, 'answer.json'), '{"improved_prompt":"Hi"}');
    const [a, b] = normaliseMocks([
      { url: '*prompt/enhance*', method: 'post', bodyFile: 'answer.json', delayMs: 3000 },
      { url: '*ping*', body: 'pong', status: 201 },
    ], dir);
    assert.deepEqual(a, { url: '*prompt/enhance*', method: 'POST', status: 200, body: '{"improved_prompt":"Hi"}', contentType: 'application/json', delayMs: 3000, source: 'answer.json' });
    assert.deepEqual(b, { url: '*ping*', method: null, status: 201, body: 'pong', contentType: 'text/plain', delayMs: 0, source: 'inline' });
    assert.equal(JSON.parse(normaliseMocks([{ url: '*x*', body: { a: 1 } }])[0].body).a, 1, 'an object body is sent as JSON');
  });

  test('refuses a mock it cannot serve', () => {
    for (const [m, why] of [
      [{ body: 'x' }, /"url"/],
      [{ url: '*x*' }, /exactly one/],
      [{ url: '*x*', body: 'x', bodyFile: 'y.json' }, /exactly one/],
      [{ url: '*x*', bodyFile: 'no-such-file.json' }, /not found/],
      [{ url: '*x*', body: 'x', status: 42 }, /status/],
      [{ url: '*x*', body: 'x', delayMs: -1 }, /delayMs/],
    ]) assert.throws(() => normaliseMocks([m]), why, JSON.stringify(m));
    assert.throws(() => normaliseMocks({}), /array/);
  });

  test('a target lists its mocks; none by default', () => {
    assert.deepEqual(loadTarget(writeTarget({})).mockResponses, []);
    assert.equal(loadTarget(writeTarget({ mockResponses: [{ url: '*a*', body: 'b' }] })).mockResponses[0].body, 'b');
  });

  test('matches a URL by CDP pattern and the method when one is given', () => {
    const mocks = normaliseMocks([{ url: '*calling-agent/*/prompt/enhance', method: 'POST', body: 'x' }]);
    const url = 'https://api.example.com/prod/v5/calling-agent/auth/api/v1/prompt/enhance';
    assert.ok(mockFor(mocks, url, 'post'));
    assert.equal(mockFor(mocks, url, 'OPTIONS'), null, 'a CORS preflight goes through');
    assert.equal(mockFor(mocks, url + '/validate', 'POST'), null);
    assert.ok(urlPatternRegex('https://a.b/c?d').test('https://a.b/cxd'), '? is one character');
    assert.ok(!urlPatternRegex('https://a.b/c').test('https://aXb/c'), 'a dot is a dot');
  });
});
