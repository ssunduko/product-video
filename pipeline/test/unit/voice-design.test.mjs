// Expressive voices: the delivery settings and cache keys in tts.mjs, and the
// voice design helper (voice-design.mjs): preview text from a script, request
// bodies, saving previews, creating a voice. fetch is stubbed; nothing is billed.

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { deliverySettings, deliveryKey, elevenBody, clipKey, shownClipKey, pickProvider, DELIVERY_DEFAULTS } from '../../tts.mjs';
import { scriptText, checkText, remixBody, designBody, savePreviews, create, TEXT_MIN } from '../../voice-design.mjs';

const KEYS = ['DEMO_AVATAR', 'DEMO_AVATAR_VOICE', 'DEMO_TTS', 'DEMO_TTS_VOICE', 'ELEVENLABS_API_KEY', 'OPENAI_API_KEY', 'TTS_MODEL', 'TTS_STABILITY', 'TTS_SIMILARITY', 'TTS_STYLE', 'TTS_SPEED', 'TTS_CONTEXT', 'TTS_PRONOUNCE', 'ELEVENLABS_API_BASE'];
let saved;
let realFetch;
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  realFetch = globalThis.fetch;
});
afterEach(() => {
  for (const k of KEYS) (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]));
  globalThis.fetch = realFetch;
});

describe('delivery settings', () => {
  test('defaults, and each setting read from the environment', () => {
    assert.deepEqual(deliverySettings({}), { ...DELIVERY_DEFAULTS });
    const d = deliverySettings({ TTS_MODEL: 'eleven_v3', TTS_STABILITY: '0.35', TTS_STYLE: '0.3', TTS_SPEED: '1.05', TTS_CONTEXT: 'on' });
    assert.deepEqual(d, { model: 'eleven_v3', stability: 0.35, similarity: 0.75, style: 0.3, speed: 1.05, context: true });
  });

  test('a value out of range, or a typo, is refused rather than ignored', () => {
    assert.throws(() => deliverySettings({ TTS_STABILITY: '1.5' }), /TTS_STABILITY must be a number from 0 to 1, got "1.5"/);
    assert.throws(() => deliverySettings({ TTS_SPEED: 'fast' }), /TTS_SPEED must be a number/);
    assert.throws(() => deliverySettings({ TTS_CONTEXT: 'yes' }), /TTS_CONTEXT must be on or off/);
  });

  test('at the defaults the request body is the one always sent, and the key adds nothing', () => {
    assert.deepEqual(elevenBody('Hi.', DELIVERY_DEFAULTS), { text: 'Hi.', model_id: 'eleven_multilingual_v2', voice_settings: { stability: 0.5, similarity_boost: 0.75 } });
    assert.equal(deliveryKey(DELIVERY_DEFAULTS), '');
  });

  test('settings and neighbouring lines reach the body; only with TTS_CONTEXT are neighbours sent', () => {
    const d = { ...DELIVERY_DEFAULTS, model: 'eleven_v3', stability: 0.35, style: 0.3, speed: 1.1, context: true };
    assert.deepEqual(elevenBody('B.', d, { previous: 'A.', next: 'C.' }), {
      text: 'B.', model_id: 'eleven_v3', voice_settings: { stability: 0.35, similarity_boost: 0.75, style: 0.3, speed: 1.1 }, previous_text: 'A.', next_text: 'C.',
    });
    assert.equal(elevenBody('B.', DELIVERY_DEFAULTS, { previous: 'A.' }).previous_text, undefined);
  });
});

describe('cache keys', () => {
  const legacy = (name, voice, text) => crypto.createHash('sha256').update(`${name}|${voice}|${text}`).digest('hex').slice(0, 16);

  test('at the defaults a key is exactly the one used before, so no cached clip is billed again', () => {
    process.env.ELEVENLABS_API_KEY = 'k';
    process.env.DEMO_TTS_VOICE = 'v1';
    const p = pickProvider();
    assert.equal(clipKey(p, 'Hello there.'), legacy('elevenlabs', 'v1', 'Hello there.'));
  });

  test('another model or setting gives another key; with context, so do the neighbours', () => {
    process.env.ELEVENLABS_API_KEY = 'k';
    process.env.DEMO_TTS_VOICE = 'v1';
    const base = clipKey(pickProvider(), 'Hello.');
    process.env.TTS_STABILITY = '0.35';
    assert.notEqual(clipKey(pickProvider(), 'Hello.'), base);
    process.env.TTS_CONTEXT = 'on';
    const p = pickProvider();
    assert.notEqual(clipKey(p, 'Hello.', { previous: 'A.' }), clipKey(p, 'Hello.', { previous: 'B.' }));
  });

  test('lookups by shown text find the clip cached under the spoken text (TTS_PRONOUNCE)', () => {
    process.env.ELEVENLABS_API_KEY = 'k';
    process.env.DEMO_TTS_VOICE = 'v1';
    process.env.TTS_PRONOUNCE = '{"Acmemsg": "Acme Message"}';
    const p = pickProvider();
    assert.equal(shownClipKey(p, 'Try Acmemsg today.'), clipKey(p, 'Try Acme Message today.'));
  });

  test('the provider sends its settings, to the API base it is given', async () => {
    process.env.ELEVENLABS_API_KEY = 'k';
    process.env.DEMO_TTS_VOICE = 'v1';
    process.env.TTS_STYLE = '0.4';
    process.env.ELEVENLABS_API_BASE = 'http://stub.test/';
    let asked;
    globalThis.fetch = async (url, init) => {
      asked = { url, body: JSON.parse(init.body) };
      return { ok: true, json: async () => ({ audio_base64: 'AA==', alignment: { characters: [], character_start_times_seconds: [], character_end_times_seconds: [] } }) };
    };
    await pickProvider().renderTimed('Hi.', {});
    assert.equal(asked.url, 'http://stub.test/v1/text-to-speech/v1/with-timestamps?output_format=mp3_44100_128');
    assert.equal(asked.body.voice_settings.style, 0.4);
  });
});

describe('voice-design.mjs', () => {
  const SCRIPT = `## one\n${'It starts here with a sentence that has a fair few words in it. '.repeat(1)}Second line of one.\n\n## two\nThe second section says something else entirely, at some length, to reach the minimum.\n\n## three\nShort.\n`;

  test('the preview text: the spoken sentences of the sections asked for, within 100-1000 characters', () => {
    const t = scriptText(SCRIPT, ['one', 'two']);
    assert.ok(t.length >= TEXT_MIN && t.length <= 1000);
    assert.match(t, /^It starts here/);
    assert.match(t, /second section/);
    assert.throws(() => scriptText(SCRIPT, ['three']), /needs 100-1000/);
    assert.throws(() => scriptText(SCRIPT, ['nope']), /no section "nope"/);
    assert.throws(() => checkText('too short'), /100-1000 characters, got 9/);
  });

  test('the request bodies, and what each refuses', () => {
    const text = 'x'.repeat(150);
    assert.deepEqual(remixBody({ description: 'warmer', text, seed: 7 }), { voice_description: 'warmer', text, seed: 7 });
    assert.deepEqual(designBody({ description: 'A voice', text, model: 'eleven_ttv_v3', guidance: 3, enhance: true }), { voice_description: 'A voice', text, model_id: 'eleven_ttv_v3', guidance_scale: 3, should_enhance: true });
    assert.throws(() => remixBody({ text }), /needs --description/);
    assert.throws(() => designBody({ description: 'x', text, model: 'eleven_v3' }), /--model must be one of/);
  });

  test('previews are saved with what made them; create picks one and records the new voice', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-voices-'));
    const reply = { text: 'the text', previews: [1, 2, 3].map((i) => ({ audio_base_64: Buffer.from(`audio${i}`).toString('base64'), generated_voice_id: `g${i}`, media_type: 'audio/mpeg', duration_secs: i })) };
    const rec = savePreviews(dir, reply, { mode: 'design', description: 'A voice', text: 'the text', seed: 7 });
    assert.deepEqual(rec.previews.map((p) => p.file), ['preview-1.mp3', 'preview-2.mp3', 'preview-3.mp3']);
    assert.equal(fs.readFileSync(path.join(dir, 'preview-2.mp3'), 'utf8'), 'audio2');
    process.env.ELEVENLABS_API_KEY = 'k';
    let asked;
    globalThis.fetch = async (url, init) => {
      asked = { url, body: JSON.parse(init.body) };
      return { ok: true, json: async () => ({ voice_id: 'new-voice' }) };
    };
    const out = await create(dir, { pick: 2, name: 'Warm educator' });
    assert.equal(out.voice_id, 'new-voice');
    assert.match(asked.url, /\/v1\/text-to-voice$/);
    assert.deepEqual(asked.body, { voice_name: 'Warm educator', voice_description: 'A voice', generated_voice_id: 'g2', played_not_selected_voice_ids: ['g1', 'g3'] });
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'created.json'), 'utf8')).voice_id, 'new-voice');
    await assert.rejects(create(dir, { pick: 9, name: 'x' }), /--pick must be one of 1, 2, 3/);
  });
});

describe('per-step tone', () => {
  test('a tone is its settings over the base ones; an undefined tone or a bad pair is refused', async () => {
    const { toneEnv } = await import('../../tts.mjs');
    const env = { TTS_TONE_HIGHLIGHT: 'stability=0.35, style=0.35,speed=1.04', TTS_TONE_SETUP: 'stability=0.55' };
    assert.deepEqual(toneEnv('highlight', env), { TTS_STABILITY: '0.35', TTS_STYLE: '0.35', TTS_SPEED: '1.04' });
    assert.deepEqual(toneEnv(null, env), {});
    assert.throws(() => toneEnv('calm', env), /tone "calm" is not defined: set TTS_TONE_CALM/);
    assert.throws(() => toneEnv('setup', { TTS_TONE_SETUP: 'pitch=2' }), /key=value with a key from model, stability/);
    assert.throws(() => toneEnv('setup', { TTS_TONE_SETUP: 'stability=3' }), /TTS_STABILITY must be a number from 0 to 1/);
  });

  test('a provider takes its settings from the environment it is given', () => {
    process.env.ELEVENLABS_API_KEY = 'k';
    process.env.DEMO_TTS_VOICE = 'v1';
    const flat = pickProvider();
    const lifted = pickProvider({ ...process.env, TTS_STABILITY: '0.35' });
    assert.equal(lifted.delivery.stability, 0.35);
    assert.equal(lifted.voice, flat.voice);
    assert.notEqual(clipKey(lifted, 'Hi.'), clipKey(flat, 'Hi.'));
  });

  test('a script section takes a tone, alongside a hold', async () => {
    const { parseScript } = await import('../../voiceover.mjs');
    const s = parseScript('## a {tone=setup}\nOne line here.\n\n## b {hold=1 tone=highlight}\nAnother.\n');
    assert.deepEqual(s.map((x) => [x.name, x.tone, x.hold]), [['a', 'setup', 0], ['b', 'highlight', 1]]);
    assert.throws(() => parseScript('## a {tone=Loud!}\nx.\n'), /hold=seconds or tone=name/);
  });

  test('a storyboard section tone reaches the generated script', async () => {
    const { generate } = await import('../../explainer-author.mjs');
    const sb = { name: 'd', flow: 'f', sections: [{ id: 'one', say: 'Hi [#m] there.', tone: 'setup', sources: ['x'] }, { id: 'two', say: 'Bye.', hold: 1, tone: 'highlight', sources: ['x'] }], shots: [{ id: 's', sections: ['one', 'two'], nodes: [{ id: 'n', label: 'N', at: '#m' }] }] };
    const out = generate(sb);
    assert.match(out.script, /^## one \{tone=setup\}$/m);
    assert.match(out.script, /^## two \{hold=1 tone=highlight\}$/m);
    assert.throws(() => generate({ ...sb, sections: [{ ...sb.sections[0], tone: 'Bright!' }, sb.sections[1]] }), /tone must be a lowercase name/);
  });
});
