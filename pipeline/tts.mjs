// Shared text-to-speech: provider selection plus a content-addressed cache.
// Used by narrate.mjs (in-video cues) and cards.mjs (intro/outro voiceover).
//
// Anthropic has no TTS API, so this calls a third party. Provider comes from
// DEMO_TTS, else whichever key is set:
//   ELEVENLABS_API_KEY -> elevenlabs   OPENAI_API_KEY -> openai
// Keys resolve via the shell or .env — never a committed file.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Shared by every take and output folder, so a line is never billed twice.
// TTS_CACHE_DIR moves it (the tests seed a temporary one).
const CACHE = process.env.TTS_CACHE_DIR ? path.resolve(process.env.TTS_CACHE_DIR) : path.join(HERE, '..', 'out', 'tts');
export const TTS_CACHE = CACHE;

// DEMO_AVATAR turns the presenter avatar on. Its clips voice the intro and
// outro (cards.mjs), so the narration has to be in the avatar's voice too, or
// the video changes speaker at the first join. While it is on,
// DEMO_AVATAR_VOICE (an ElevenLabs voice) takes precedence over DEMO_TTS and
// DEMO_TTS_VOICE; turning it off goes back to them untouched.
// `on` or `off` (empty is off). Anything else is refused rather than read as
// off, so a typo cannot quietly drop the presenter from a video.
export function avatarEnabled() {
  const v = (process.env.DEMO_AVATAR ?? '').trim().toLowerCase();
  if (v === 'on') return true;
  if (v === 'off' || v === '') return false;
  throw new Error(`DEMO_AVATAR must be on or off, got "${process.env.DEMO_AVATAR}"`);
}

// ---- delivery: the model and voice settings a line is spoken with ----
// ElevenLabs only. TTS_MODEL picks the model (eleven_multilingual_v2 by default;
// eleven_v3 is the expressive one); TTS_STABILITY (0-1, 0.5: lower is more
// emotional, higher more even), TTS_SIMILARITY (0-1, 0.75), TTS_STYLE (0-1, 0:
// more of the voice's own style) and TTS_SPEED (0.5-2, 1) shape the delivery.
// TTS_CONTEXT=on sends each line with the lines around it, so a sentence voiced
// on its own still sounds like part of one read. Set them per video in a
// manifest's env.
export const DELIVERY_DEFAULTS = Object.freeze({ model: 'eleven_multilingual_v2', stability: 0.5, similarity: 0.75, style: 0, speed: 1, context: false });

export function deliverySettings(env = process.env) {
  const num = (name, def, lo, hi) => {
    const raw = env[name];
    if (raw == null || String(raw).trim() === '') return def;
    const n = Number(raw);
    if (!(n >= lo && n <= hi)) throw new Error(`${name} must be a number from ${lo} to ${hi}, got "${raw}"`);
    return n;
  };
  const ctx = String(env.TTS_CONTEXT ?? '').trim().toLowerCase();
  if (!['', 'on', 'off'].includes(ctx)) throw new Error(`TTS_CONTEXT must be on or off, got "${env.TTS_CONTEXT}"`);
  return {
    model: String(env.TTS_MODEL ?? '').trim() || DELIVERY_DEFAULTS.model,
    stability: num('TTS_STABILITY', DELIVERY_DEFAULTS.stability, 0, 1),
    similarity: num('TTS_SIMILARITY', DELIVERY_DEFAULTS.similarity, 0, 1),
    style: num('TTS_STYLE', DELIVERY_DEFAULTS.style, 0, 1),
    speed: num('TTS_SPEED', DELIVERY_DEFAULTS.speed, 0.5, 2),
    context: ctx === 'on',
  };
}

// What sets a clip's sound apart beyond voice and text, for its cache key:
// nothing at the defaults (so every clip cached before these settings keeps its
// key), else the model and each setting.
export function deliveryKey(d) {
  const D = DELIVERY_DEFAULTS;
  if (d.model === D.model && d.stability === D.stability && d.similarity === D.similarity && d.style === D.style && d.speed === D.speed && !d.context) return '';
  return `|${d.model}|st${d.stability}|si${d.similarity}|sy${d.style}|sp${d.speed}${d.context ? '|ctx' : ''}`;
}

// The JSON body of an ElevenLabs text-to-speech call. At the defaults it is the
// body this pipeline always sent.
export function elevenBody(text, d, ctx = {}) {
  const voice_settings = { stability: d.stability, similarity_boost: d.similarity };
  if (d.style !== 0) voice_settings.style = d.style;
  if (d.speed !== 1) voice_settings.speed = d.speed;
  const body = { text, model_id: d.model, voice_settings };
  if (d.context && ctx.previous) body.previous_text = ctx.previous;
  if (d.context && ctx.next) body.next_text = ctx.next;
  return body;
}

// ---- tone: a named set of delivery settings for one kind of step ----
// A script section marked {tone=highlight} is read with TTS_TONE_HIGHLIGHT over
// the base settings: comma-separated key=value pairs, keys model, stability,
// similarity, style and speed, e.g. "stability=0.35,style=0.35,speed=1.04".
// Returns the environment overrides; an undefined tone is an error, never a
// silently flat read.
const TONE_KEYS = { model: 'TTS_MODEL', stability: 'TTS_STABILITY', similarity: 'TTS_SIMILARITY', style: 'TTS_STYLE', speed: 'TTS_SPEED' };
export function toneEnv(tone, env = process.env) {
  if (!tone) return {};
  const name = `TTS_TONE_${String(tone).toUpperCase().replace(/-/g, '_')}`;
  const raw = String(env[name] ?? '').trim();
  if (!raw) throw new Error(`tone "${tone}" is not defined: set ${name} (e.g. "stability=0.35,style=0.35,speed=1.04") in .env or the manifest env`);
  const out = {};
  for (const pair of raw.split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = pair.match(/^([a-z]+)\s*=\s*(\S+)$/);
    if (!m || !TONE_KEYS[m[1]]) throw new Error(`${name}: "${pair}" must be key=value with a key from ${Object.keys(TONE_KEYS).join(', ')}`);
    out[TONE_KEYS[m[1]]] = m[2];
  }
  deliverySettings({ ...env, ...out }); // checks the values now
  return out;
}

// The ElevenLabs API, or a stand-in (ELEVENLABS_API_BASE, for the tests).
export const elevenBase = () => (process.env.ELEVENLABS_API_BASE || 'https://api.elevenlabs.io').replace(/\/$/, '');

// env: where the delivery settings come from (a tone's overrides on top of
// process.env); the voice and keys always come from process.env.
export function pickProvider(env = process.env) {
  const avatar = avatarEnabled();
  const avatarVoice = process.env.DEMO_AVATAR_VOICE || null;
  if (avatar && !avatarVoice) {
    throw new Error('DEMO_AVATAR is on but DEMO_AVATAR_VOICE is not set: give the avatar\'s ElevenLabs voice ID');
  }

  const forced = avatar ? 'elevenlabs' : process.env.DEMO_TTS;
  const voiceOverride = (avatar ? avatarVoice : process.env.DEMO_TTS_VOICE) || null;

  const name =
    forced ||
    (process.env.ELEVENLABS_API_KEY ? 'elevenlabs' : process.env.OPENAI_API_KEY ? 'openai' : null);

  if (!name) {
    throw new Error(
      'no text-to-speech key found. Set ELEVENLABS_API_KEY or OPENAI_API_KEY ' +
        '(shell or .env).',
    );
  }

  if (name === 'elevenlabs') {
    const key = process.env.ELEVENLABS_API_KEY;
    if (!key) {
      throw new Error(`${avatar ? 'DEMO_AVATAR is on' : 'DEMO_TTS=elevenlabs'} but ELEVENLABS_API_KEY is not set`);
    }
    const voice = voiceOverride || '21m00Tcm4TlvDq8ikWAM';
    const delivery = deliverySettings(env);
    return {
      name,
      voice,
      delivery,
      deliveryKey: deliveryKey(delivery),
      async render(text, ctx = {}) {
        const res = await fetch(
          `${elevenBase()}/v1/text-to-speech/${voice}?output_format=mp3_44100_128`,
          {
            method: 'POST',
            headers: { 'xi-api-key': key, 'content-type': 'application/json' },
            body: JSON.stringify(elevenBody(text, delivery, ctx)),
          },
        );
        if (!res.ok) {
          const body = (await res.text()).slice(0, 300);
          throw new Error(
            `ElevenLabs ${res.status}: ${body}` +
              (res.status === 402
                ? '\n(402 means the key is valid but the plan disallows this voice — ' +
                  'free tier cannot use library voices via the API.)'
                : ''),
          );
        }
        return Buffer.from(await res.arrayBuffer());
      },
      // The same voice and settings, with the time of every character, so a
      // stage can cue on a spoken word. Returns { audio, alignment }.
      async renderTimed(text, ctx = {}) {
        const res = await fetch(
          `${elevenBase()}/v1/text-to-speech/${voice}/with-timestamps?output_format=mp3_44100_128`,
          {
            method: 'POST',
            headers: { 'xi-api-key': key, 'content-type': 'application/json' },
            body: JSON.stringify(elevenBody(text, delivery, ctx)),
          },
        );
        if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 300)}`);
        const body = await res.json();
        if (!body.audio_base64 || !body.alignment) throw new Error('ElevenLabs: the timed reply has no audio or no alignment');
        return { audio: Buffer.from(body.audio_base64, 'base64'), alignment: body.alignment };
      },
    };
  }

  if (name === 'openai') {
    const key = process.env.OPENAI_API_KEY;
    if (!key) throw new Error('DEMO_TTS=openai but OPENAI_API_KEY is not set');
    const voice = voiceOverride || 'alloy';
    return {
      name,
      voice,
      async render(text) {
        const res = await fetch('https://api.openai.com/v1/audio/speech', {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice, input: text }),
        });
        if (!res.ok) {
          throw new Error(`OpenAI TTS ${res.status}: ${(await res.text()).slice(0, 300)}`);
        }
        return Buffer.from(await res.arrayBuffer());
      },
    };
  }

  throw new Error(`unknown DEMO_TTS "${name}" (use elevenlabs or openai)`);
}

// ---- clip onset ----
// Text-to-speech does not start on the word. It starts on a breath: 100-160ms
// at -50 to -85 dB before the voice arrives, on every line that does not open
// with a vowel or a plosive. Cued at its file start, the line therefore begins
// with something barely audible and only then speaks, which is heard as the
// narration fading up — and it survives any amount of loudness normalisation,
// because normalising a breath just gives you a louder breath.
//
// So the head is measured and removed, and the line is cued on its first word.
//
// This is done by measuring rather than with `silenceremove`, which decides on
// peaks: a -55 dB breath carries brief peaks above a -45 dB gate and is kept,
// which is exactly the case that matters here. Measuring RMS in 20ms windows
// sees it for what it is.
const ONSET_DB = Number(process.env.TTS_ONSET_DB ?? -34); // level that counts as "speaking"
const ONSET_KEEP_MS = 40; // left in front, so the first consonant is not clipped
const ONSET_MAX_MS = 400; // never trim more than this, whatever the measurement says

const FFMPEG = process.env.FFMPEG || 'ffmpeg';

function headSilenceMs(file) {
  const res = spawnSync(
    FFMPEG,
    [
      '-hide_banner', '-nostats',
      '-t', '1.5',
      '-i', file,
      '-af',
      'aresample=8000,asetnsamples=160,astats=metadata=1:reset=1,' +
        'ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-',
      '-f', 'null', '-',
    ],
    { encoding: 'utf8' },
  );

  if (res.status !== 0) return 0;

  const levels = [];
  for (const line of (res.stdout ?? '').split(/\r?\n/)) {
    const m = /RMS_level=(-?[\d.]+|-?inf)/.exec(line);
    if (m) levels.push(m[1].includes('inf') ? -91 : Number(m[1]));
  }

  const first = levels.findIndex((v) => v > ONSET_DB);
  if (first <= 0) return 0; // already starts on the word, or nothing loud enough

  const ms = first * 20 - ONSET_KEEP_MS;
  return Math.max(0, Math.min(ms, ONSET_MAX_MS));
}

// Derived from the cached render, never in place of it: the .mp3 stays exactly
// as the provider returned it, so changing ONSET_DB re-derives from disk and
// re-bills nothing.
function trimHead(file) {
  const trimmed = file.replace(/\.mp3$/, '.lead.mp3');

  if (fs.existsSync(trimmed) && fs.statSync(trimmed).mtimeMs >= fs.statSync(file).mtimeMs) {
    return trimmed;
  }

  const ms = headSilenceMs(file);
  if (ms <= 0) return file;

  const res = spawnSync(
    FFMPEG,
    ['-y', '-v', 'error', '-ss', (ms / 1000).toFixed(3), '-i', file, '-c:a', 'libmp3lame', '-q:a', '2', trimmed],
    { encoding: 'utf8' },
  );

  if (res.status !== 0 || !fs.existsSync(trimmed)) return file;
  return trimmed;
}

// TTS_PRONOUNCE = {"Shown": "Spoken", ...}: words the voice should say
// differently from how they are written (a card shows "Acmemsg", the voice
// says "Acme Message"). Whole words only; applies to every line and card.
export function spokenForm(text, map = process.env.TTS_PRONOUNCE) {
  if (!map) return text;
  let pairs;
  try {
    pairs = Object.entries(JSON.parse(map));
  } catch {
    throw new Error(`TTS_PRONOUNCE must be a JSON object of {"shown": "spoken"}, got ${map}`);
  }
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [shown, said] of pairs.sort((a, b) => b[0].length - a[0].length)) {
    text = text.replace(new RegExp(`\\b${esc(shown)}\\b`, 'g'), said);
  }
  return text;
}

// Renders text to an mp3, cached by provider+voice+text so nothing is billed
// twice. Returns { file, cached, trimmedMs }.
export async function speak(provider, shownText) {
  fs.mkdirSync(CACHE, { recursive: true });
  const text = spokenForm(shownText);
  const hash = clipKey(provider, text);

  const raw = path.join(CACHE, `${hash}.mp3`);
  const cached = fs.existsSync(raw);

  if (!cached) fs.writeFileSync(raw, await provider.render(text));

  const file = trimHead(raw);
  const trimmedMs =
    file === raw ? 0 : Math.round((audioDuration(raw) - audioDuration(file)) * 1000);

  return { file, cached, trimmedMs };
}

// The cache key of a line: provider, voice and the spoken text, plus the
// delivery when it is not the default, and the lines around it when they are
// sent with it (TTS_CONTEXT). Every stage that looks a clip up uses this.
export function clipKey(provider, spokenText, ctx = {}) {
  const around = provider.delivery?.context ? `|<${ctx.previous ?? ''}|${ctx.next ?? ''}>` : '';
  return crypto.createHash('sha256').update(`${provider.name}|${provider.voice}|${spokenText}${provider.deliveryKey ?? ''}${around}`).digest('hex').slice(0, 16);
}

// The cache key of a line as it is shown (TTS_PRONOUNCE applied first), for the
// stages that only look clips up.
export const shownClipKey = (provider, shownText) => clipKey(provider, spokenForm(shownText));

// The measured length of a line's cached clip, in seconds, or null when it was
// never rendered (or no voice is set up). The head-trimmed clip narrate.mjs plays
// wins over the raw one. Only looks: never calls a TTS API.
export function cachedLineSeconds(shownText, provider = null) {
  try {
    const key = shownClipKey(provider ?? pickProvider(), shownText);
    const file = [`${key}.lead.mp3`, `${key}.mp3`].map((f) => path.join(CACHE, f)).find((f) => fs.existsSync(f));
    if (!file) return null;
    const s = audioDuration(file);
    return s > 0 ? s : null;
  } catch {
    return null;
  }
}

// Like speak(), with the time of every character of the spoken text when the
// provider gives it (ElevenLabs), saved beside the clip as <key>.align.json and
// shifted to the trimmed head. A line already cached without its alignment is
// rendered once more, timed. Returns { file, cached, trimmedMs, text, alignment }:
// alignment is { characters, starts, ends } in seconds of the trimmed file, or
// null when the provider has no timing.
export async function speakTimed(provider, shownText, around = {}) {
  fs.mkdirSync(CACHE, { recursive: true });
  const text = spokenForm(shownText);
  // the lines around it, spoken (only sent and keyed with TTS_CONTEXT=on)
  const ctx = { previous: around.previous && spokenForm(around.previous), next: around.next && spokenForm(around.next) };
  const key = clipKey(provider, text, ctx);
  const raw = path.join(CACHE, `${key}.mp3`);
  const alignFile = path.join(CACHE, `${key}.align.json`);
  let cached = fs.existsSync(raw) && (fs.existsSync(alignFile) || !provider.renderTimed);
  if (!cached) {
    if (provider.renderTimed) {
      const { audio, alignment } = await provider.renderTimed(text, ctx);
      fs.writeFileSync(raw, audio);
      fs.writeFileSync(alignFile, JSON.stringify(alignment));
    } else fs.writeFileSync(raw, await provider.render(text, ctx));
  }
  const file = trimHead(raw);
  const trimmedMs = file === raw ? 0 : Math.round((audioDuration(raw) - audioDuration(file)) * 1000);
  let alignment = null;
  if (fs.existsSync(alignFile)) {
    const a = JSON.parse(fs.readFileSync(alignFile, 'utf8'));
    const shift = trimmedMs / 1000;
    alignment = {
      characters: a.characters,
      starts: a.character_start_times_seconds.map((t) => Math.max(0, t - shift)),
      ends: a.character_end_times_seconds.map((t) => Math.max(0, t - shift)),
    };
  }
  return { file, cached, trimmedMs, text, alignment };
}

// Integrated loudness of a clip in LUFS, optionally after `filter` (an ffmpeg
// audio filter chain), or null when it cannot be measured. ebur128 reports on
// stderr and exits 0, hence spawnSync. Audio only (-vn: an avatar clip is a
// video), and never more than a minute: a measurement that cannot finish
// returns null, and the caller falls back to its unmeasured filter.
export function loudnessOf(file, filter = null) {
  const res = spawnSync(
    process.env.FFMPEG || 'ffmpeg',
    ['-hide_banner', '-nostats', '-nostdin', '-i', file, '-vn', '-af', filter ? `${filter},ebur128` : 'ebur128', '-f', 'null', '-'],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60000 },
  );
  if (res.status !== 0) return null;
  const found = [...(res.stderr ?? '').matchAll(/I:\s*(-?[\d.]+) LUFS/g)].pop();
  const lufs = found ? Number(found[1]) : NaN;
  return Number.isFinite(lufs) && lufs > -70 ? lufs : null;
}

// How cards.mjs levels a card voice to the narration (see there): the speech
// expansion narrate.mjs uses, then a static gain from one measurement, then a
// limiter. Returns [filter, gain in dB or null].
export const SPEECH_NORM = 'speechnorm=e=3:r=0.0008:l=1';
export const CARD_LUFS = -16;
const CARD_MAX_DB = 12; // never trust a measurement enough to swing further
const LIMIT = 'alimiter=limit=0.84:attack=5:release=50:level=disabled'; // 0.84 ~ -1.5 dBFS

// the audio filter a card voice gets: [filter, the gain it applies (dB) or null]
export function cardVoiceFilter(measuredLufs, custom = process.env.NARRATION_FILTER) {
  if (custom) return [custom, null];
  if (measuredLufs == null) return [`${SPEECH_NORM},loudnorm=I=${CARD_LUFS}:TP=-1.5:LRA=11`, null];
  const gainDb = Math.max(-CARD_MAX_DB, Math.min(CARD_MAX_DB, CARD_LUFS - measuredLufs));
  return [`${SPEECH_NORM},volume=${gainDb.toFixed(2)}dB,${LIMIT}`, gainDb];
}


// ffprobe: FFPROBE, else the one beside FFMPEG, else on the PATH (as qa.mjs finds it)
const FFPROBE =
  process.env.FFPROBE ||
  (process.env.FFMPEG
    ? path.join(path.dirname(process.env.FFMPEG), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
    : 'ffprobe');

export function audioDuration(file) {
  try {
    return Number(
      execFileSync(
        FFPROBE,
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      )
        .toString()
        .trim(),
    );
  } catch {
    return 0;
  }
}
