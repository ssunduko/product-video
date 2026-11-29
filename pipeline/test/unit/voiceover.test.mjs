// Voiceover (voiceover.mjs): the script language (sections, holds, markers,
// {shown|spoken}, sentences), character times to words, spreading words over
// a span, the timeline of sentences and sections, estimated timing; and the
// timed ElevenLabs call in tts.mjs, with fetch stubbed.

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseScript, wordsFromAlignment, spreadWords, timeWords, planTimeline, estimateTiming, narrationCues, LEAD_S, SENTENCE_GAP_S, SECTION_GAP_S, ESTIMATE_WPS } from '../../voiceover.mjs';
import { pickProvider, clipKey } from '../../tts.mjs';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

const SCRIPT = `# A title
> a note that is not spoken

## hook
Before you text, [#register] register. Then wait!

## brand {hold=1.5}
You give it to [#csp] {Acmemsg|Acme Message}, a provider. [#end]

## outro {hold=3}
`;

describe('parseScript', () => {
  const s = parseScript(SCRIPT);

  test('sections with their holds, in order; notes and the title are not spoken', () => {
    assert.deepEqual(s.map((x) => [x.name, x.hold]), [['hook', 0], ['brand', 1.5], ['outro', 3]]);
    assert.ok(!s[0].words.includes('note'));
  });

  test('sentences end on . ! or ?; spoken and shown forms differ only where asked', () => {
    assert.deepEqual(s[0].sentences.map((x) => x.spoken), ['Before you text, register.', 'Then wait!']);
    assert.deepEqual(s[1].sentences[0], { shown: 'You give it to Acmemsg, a provider.', spoken: 'You give it to Acme Message, a provider.', first: 0, count: 8 });
  });

  test('a marker points at the next spoken word, or past the last at the end of a section', () => {
    assert.deepEqual(s[0].markers, [{ name: 'register', word: 3 }]);
    assert.deepEqual(s[1].markers, [{ name: 'csp', word: 4 }, { name: 'end', word: 8 }]);
    assert.equal(s[1].words[4], 'Acme');
    assert.deepEqual(s[2].sentences, []);
  });

  test('names the problem', () => {
    assert.throws(() => parseScript('no sections'), /no "## section"/);
    assert.throws(() => parseScript('## a\nx.\n## a\ny.'), /two sections are called "a"/);
    assert.throws(() => parseScript('## a {speed=2}\nx.'), /option "speed=2"/);
    assert.throws(() => parseScript('## a\n[#m] x.\n## b\n[#m] y.'), /marker \[#m\] is used twice/);
    assert.throws(() => parseScript('## a\nsay {this} now.'), /must be \{shown\|spoken\}/);
  });
});

describe('word timing', () => {
  test('character times become words, spaces split them', () => {
    const chars = [...'Hi there'];
    const al = { characters: chars, starts: chars.map((_, i) => i * 0.1), ends: chars.map((_, i) => i * 0.1 + 0.08) };
    const w = wordsFromAlignment(al);
    assert.deepEqual(w.map((x) => x.text), ['Hi', 'there']);
    near(w[0].start, 0);
    near(w[0].end, 0.18);
    near(w[1].start, 0.3);
    near(w[1].end, 0.78);
  });

  test('spreadWords shares the span by letters, in order, inside it', () => {
    const w = spreadWords(['a', 'bbb'], 1, 3);
    near(w[0].start, 1);
    near(w[1].start, 1 + 2 * (2 / 6));
    assert.ok(w[1].end <= 3);
  });

  test('timeWords: the voice\'s own times when they line up, else spread over what it spoke, else the clip', () => {
    const aligned = [{ text: 'A', start: 0.1, end: 0.3 }, { text: 'B', start: 0.4, end: 0.9 }];
    assert.deepEqual(timeWords(['A', 'B'], aligned, 2), [{ text: 'A', start: 0.1, end: 0.3 }, { text: 'B', start: 0.4, end: 0.9 }]);
    const spread = timeWords(['A', 'B', 'C'], aligned, 2);
    near(spread[0].start, 0.1);
    assert.ok(spread[2].end <= 0.9);
    near(timeWords(['A'], null, 2)[0].start, 0);
  });
});

describe('planTimeline', () => {
  const s = parseScript(SCRIPT);
  const clip = (duration, n) => ({ duration, words: spreadWords(Array.from({ length: n }, (_, i) => `w${i}`), 0, duration) });
  const clips = [[clip(2, 4), clip(1, 2)], [clip(3, 8)], []];
  const { timing, placed } = planTimeline(s, clips);

  test('a lead, a gap between sentences and a longer one between sections, holds after', () => {
    near(timing.sections.hook.start, LEAD_S);
    near(placed[1].at, LEAD_S + 2 + SENTENCE_GAP_S);
    near(timing.sections.hook.end, LEAD_S + 2 + SENTENCE_GAP_S + 1);
    near(timing.sections.brand.start, timing.sections.hook.end + SECTION_GAP_S);
    near(timing.sections.brand.end, timing.sections.brand.start + 3 + 1.5);
    near(timing.sections.outro.end - timing.sections.outro.start, 3);
    near(timing.duration, timing.sections.outro.end);
  });

  test('markers land on their word; one at the end of a section on its last word\'s end, before the hold', () => {
    near(timing.marks.register, placed[0].at + clips[0][0].words[3].start);
    near(timing.marks.csp, timing.sections.brand.start + clips[1][0].words[4].start);
    near(timing.marks.end, timing.sections.brand.start + 3);
  });

  test('every word and sentence is on the video clock', () => {
    assert.equal(timing.words.length, 14);
    assert.ok(timing.words.every((w, i) => i === 0 || w.start >= timing.words[i - 1].start));
    assert.deepEqual(timing.sentences.map((x) => x.section), ['hook', 'hook', 'brand']);
    assert.equal(timing.sentences[2].shown, 'You give it to Acmemsg, a provider.');
  });

  test('narrationCues: each sentence as shown, at its start in ms, for the subtitles', () => {
    const cues = narrationCues(timing);
    assert.equal(cues.length, 3);
    assert.deepEqual(cues[2], { atMs: Math.round(timing.sentences[2].start * 1000), text: 'You give it to Acmemsg, a provider.' });
  });

  test('estimateTiming speaks at the estimate pace and says so', () => {
    const e = estimateTiming(s);
    assert.equal(e.voice, 'estimate');
    near(e.sentences[0].end - e.sentences[0].start, 4 / ESTIMATE_WPS);
  });
});

describe('timed ElevenLabs voice (tts.mjs)', () => {
  const KEYS = ['DEMO_AVATAR', 'DEMO_AVATAR_VOICE', 'DEMO_TTS', 'DEMO_TTS_VOICE', 'ELEVENLABS_API_KEY', 'OPENAI_API_KEY'];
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

  test('asks the with-timestamps endpoint and decodes the audio and the alignment', async () => {
    process.env.ELEVENLABS_API_KEY = 'k';
    process.env.DEMO_TTS_VOICE = 'v1';
    let asked;
    globalThis.fetch = async (url, init) => {
      asked = { url, init };
      return { ok: true, json: async () => ({ audio_base64: Buffer.from('mp3!').toString('base64'), alignment: { characters: ['a'], character_start_times_seconds: [0], character_end_times_seconds: [0.1] } }) };
    };
    const p = pickProvider();
    const r = await p.renderTimed('a');
    assert.match(asked.url, /\/v1\/text-to-speech\/v1\/with-timestamps\?output_format=mp3_44100_128$/);
    assert.equal(JSON.parse(asked.init.body).text, 'a');
    assert.equal(r.audio.toString(), 'mp3!');
    assert.deepEqual(r.alignment.characters, ['a']);
  });

  test('a reply without alignment is an error, not a silent guess', async () => {
    process.env.ELEVENLABS_API_KEY = 'k';
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ audio_base64: 'AA==' }) });
    await assert.rejects(pickProvider().renderTimed('a'), /no audio or no alignment/);
  });

  test('OpenAI has no timed render; the cache key depends on provider, voice and text', () => {
    process.env.OPENAI_API_KEY = 'k';
    assert.equal(pickProvider().renderTimed, undefined);
    const a = clipKey({ name: 'elevenlabs', voice: 'v' }, 'hi');
    assert.equal(a, clipKey({ name: 'elevenlabs', voice: 'v' }, 'hi'));
    assert.notEqual(a, clipKey({ name: 'elevenlabs', voice: 'w' }, 'hi'));
    assert.match(a, /^[0-9a-f]{16}$/);
  });
});
