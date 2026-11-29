// voice-design.mjs from the command line, against a local stand-in for the
// ElevenLabs API (ELEVENLABS_API_BASE): remix and design save three playable
// previews and what made them, create records the voice, and a refusal comes
// through with ElevenLabs' reason. Then voiceover.mjs with expressive settings
// (TTS_STABILITY, TTS_STYLE, TTS_CONTEXT) voices a script entirely from a cache
// seeded under the keys those settings make: the stages agree on the keys, and
// nothing is billed. Needs ffmpeg; no network.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { hasFfmpeg, tempDir, ff, PIPELINE, durationS, runStage } from './helpers.mjs';

// a CLI run that lets this process keep serving the stub
function run(args, env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(PIPELINE, 'voice-design.mjs'), ...args], {
      cwd: PIPELINE,
      env: { ...process.env, DEMO_TTS: '', OPENAI_API_KEY: '', ...env },
    });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => resolve({ code, out }));
  });
}

describe('voice-design.mjs', { skip: !hasFfmpeg && 'ffmpeg not found' }, () => {
  let dir;
  let server;
  let base;
  let mp3;
  const asked = [];

  before(async () => {
    dir = tempDir('voice-design');
    ff(['-f', 'lavfi', '-i', 'sine=f=300:d=1.2', '-c:a', 'libmp3lame', '-q:a', '4', path.join(dir, 'tone.mp3')]);
    mp3 = fs.readFileSync(path.join(dir, 'tone.mp3'));
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        asked.push({ url: req.url, key: req.headers['xi-api-key'], body: body ? JSON.parse(body) : null });
        res.setHeader('content-type', 'application/json');
        if (req.url.startsWith('/v1/text-to-voice/library-voice/remix')) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ detail: { message: 'Only your own custom voices can be remixed.' } }));
        }
        if (/\/remix|\/design/.test(req.url)) {
          return res.end(JSON.stringify({ text: JSON.parse(body).text, previews: [1, 2, 3].map((i) => ({ audio_base_64: mp3.toString('base64'), generated_voice_id: `gen-${i}`, media_type: 'audio/mpeg', duration_secs: 1.2 })) }));
        }
        if (req.url === '/v1/text-to-voice') return res.end(JSON.stringify({ voice_id: 'made-voice' }));
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
    fs.writeFileSync(path.join(dir, 'script.md'), '## one\nThis is the first section of a script, long enough to read as a preview of a voice.\n\n## two\nAnd this is the second one, which says a little more about it.\n');
  });
  after(() => server.close());

  const env = () => ({ ELEVENLABS_API_KEY: 'test-key', ELEVENLABS_API_BASE: base, DEMO_TTS_VOICE: 'my-voice' });

  test('remix: three playable previews of the script, and what made them', async () => {
    const out = path.join(dir, 'remix');
    const r = await run(['remix', '--script', path.join(dir, 'script.md'), '--description', 'warmer and livelier', '--seed', '7', '-o', out], env());
    assert.equal(r.code, 0, r.out);
    const call = asked.find((a) => a.url.startsWith('/v1/text-to-voice/my-voice/remix'));
    assert.ok(call, 'remixes DEMO_TTS_VOICE');
    assert.equal(call.key, 'test-key');
    assert.deepEqual(Object.keys(call.body).sort(), ['seed', 'text', 'voice_description']);
    assert.match(call.body.text, /^This is the first section/);
    for (const f of ['preview-1.mp3', 'preview-2.mp3', 'preview-3.mp3']) assert.ok(Math.abs(durationS(path.join(out, f)) - 1.2) < 0.15, f);
    const rec = JSON.parse(fs.readFileSync(path.join(out, 'previews.json'), 'utf8'));
    assert.equal(rec.mode, 'remix');
    assert.equal(rec.baseVoice, 'my-voice');
    assert.equal(rec.seed, 7);
  });

  test('design with a model; create picks a preview and records the voice id', async () => {
    const out = path.join(dir, 'design');
    const r = await run(['design', '--text', 'x'.repeat(120), '--description', 'Native American English. Female, 20s.', '--model', 'eleven_ttv_v3', '-o', out], env());
    assert.equal(r.code, 0, r.out);
    assert.equal(asked.find((a) => a.url.startsWith('/v1/text-to-voice/design')).body.model_id, 'eleven_ttv_v3');
    const c = await run(['create', out, '--pick', '3', '--name', 'Test voice'], env());
    assert.equal(c.code, 0, c.out);
    assert.match(c.out, /"DEMO_TTS_VOICE": "made-voice"/);
    const made = asked.find((a) => a.url === '/v1/text-to-voice').body;
    assert.equal(made.generated_voice_id, 'gen-3');
    assert.deepEqual(made.played_not_selected_voice_ids, ['gen-1', 'gen-2']);
  });

  test('a refusal comes through with the reason, and no previews are written', async () => {
    const out = path.join(dir, 'refused');
    const r = await run(['remix', '--voice', 'library-voice', '--text', 'y'.repeat(120), '--description', 'warmer', '-o', out], env());
    assert.notEqual(r.code, 0);
    assert.match(r.out, /ElevenLabs 400: .*Only your own custom voices can be remixed/);
    assert.equal(fs.existsSync(path.join(out, 'previews.json')), false);
  });

  test('voiceover with expressive settings voices a script from the cache those settings key', async () => {
    const { clipKey, pickProvider } = await import('../../tts.mjs');
    const { parseScript } = await import('../../voiceover.mjs');
    const cache = path.join(dir, 'tts');
    fs.mkdirSync(cache);
    const settings = { ELEVENLABS_API_KEY: 'test-key', DEMO_TTS: 'elevenlabs', DEMO_TTS_VOICE: 'my-voice', TTS_STABILITY: '0.35', TTS_STYLE: '0.3', TTS_CONTEXT: 'on' };
    // the keys as voiceover.mjs makes them: settings and both neighbours
    const savedEnv = { ...process.env };
    Object.assign(process.env, settings);
    const provider = pickProvider();
    Object.assign(process.env, savedEnv);
    for (const k of Object.keys(settings)) if (!(k in savedEnv)) delete process.env[k];
    const order = parseScript(fs.readFileSync(path.join(dir, 'script.md'), 'utf8')).flatMap((s) => s.sentences);
    order.forEach((sen, i) => {
      const key = clipKey(provider, sen.spoken, { previous: order[i - 1]?.spoken, next: order[i + 1]?.spoken });
      fs.copyFileSync(path.join(dir, 'tone.mp3'), path.join(cache, `${key}.mp3`));
      const chars = [...sen.spoken];
      fs.writeFileSync(path.join(cache, `${key}.align.json`), JSON.stringify({ characters: chars, character_start_times_seconds: chars.map((_, j) => j * 0.01), character_end_times_seconds: chars.map((_, j) => j * 0.01 + 0.01) }));
    });
    // the stub knows no TTS calls: any line not found in the cache would fail
    const r = runStage('voiceover.mjs', [path.join(dir, 'script.md'), '-o', path.join(dir, 'voice')], { ...settings, TTS_CACHE_DIR: cache, ELEVENLABS_API_BASE: 'http://127.0.0.1:9' });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`${order.length} sentences \\(0 new, ${order.length} cached\\)`));
  });

  test('a toned script: each section voiced with its tone, found under that tone\x27s keys', async () => {
    const { clipKey, pickProvider, toneEnv } = await import('../../tts.mjs');
    const { parseScript } = await import('../../voiceover.mjs');
    const script = path.join(dir, 'toned.md');
    fs.writeFileSync(script, '## setup {tone=setup}\nFirst, the steady part of the walkthrough.\n\n## feature {tone=highlight}\nThen the feature that saves you time!\n');
    const cache = path.join(dir, 'tts-toned');
    fs.mkdirSync(cache);
    const settings = { ELEVENLABS_API_KEY: 'test-key', DEMO_TTS: 'elevenlabs', DEMO_TTS_VOICE: 'my-voice', TTS_TONE_SETUP: 'stability=0.55,speed=0.97', TTS_TONE_HIGHLIGHT: 'stability=0.35,style=0.35' };
    const keep = { ...process.env };
    Object.assign(process.env, settings);
    const sections = parseScript(fs.readFileSync(script, 'utf8'));
    const keys = sections.map((sec) => clipKey(pickProvider({ ...process.env, ...toneEnv(sec.tone) }), sec.sentences[0].spoken));
    for (const k of Object.keys(settings)) if (!(k in keep)) delete process.env[k]; else process.env[k] = keep[k];
    assert.notEqual(keys[0], keys[1]);
    sections.forEach((sec, i) => {
      fs.copyFileSync(path.join(dir, 'tone.mp3'), path.join(cache, `${keys[i]}.mp3`));
      const chars = [...sec.sentences[0].spoken];
      fs.writeFileSync(path.join(cache, `${keys[i]}.align.json`), JSON.stringify({ characters: chars, character_start_times_seconds: chars.map((_, j) => j * 0.01), character_end_times_seconds: chars.map((_, j) => j * 0.01 + 0.01) }));
    });
    const out = path.join(dir, 'toned');
    const r = runStage('voiceover.mjs', [script, '-o', out], { ...settings, TTS_CACHE_DIR: cache, ELEVENLABS_API_BASE: 'http://127.0.0.1:9' });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /2 sentences \(0 new, 2 cached\).*tones: setup, highlight/);
    assert.deepEqual(Object.values(JSON.parse(fs.readFileSync(path.join(out, 'timing.json'), 'utf8')).sections).map((s) => s.tone), ['setup', 'highlight']);
    // a tone the environment does not define stops the voicing before any call
    const bad = runStage('voiceover.mjs', [script, '-o', path.join(dir, 'bad')], { ...settings, TTS_TONE_HIGHLIGHT: '', TTS_CACHE_DIR: cache, ELEVENLABS_API_BASE: 'http://127.0.0.1:9' });
    assert.notEqual(bad.code, 0);
    assert.match(bad.out, /tone "highlight" is not defined/);
  });
});
