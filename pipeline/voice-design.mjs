// Voice design (ElevenLabs): a more expressive voice for a video, made from a
// description. Remix keeps an existing voice and changes what you describe (its
// mood, energy, pace); design makes a new one. Either returns three previews
// reading the video's own script; listen, pick one, and create it to get a
// voice id for the manifest.
//
//   node voice-design.mjs remix  --description "<the changes>" (--script <script.md> [--sections a,b] | --text "<100-1000 chars>")
//                                [--voice <id>] [--seed <n>] [--guidance <n>] -o <dir>
//   node voice-design.mjs design --description "<the voice>" (--script ... | --text ...)
//                                [--model eleven_multilingual_ttv_v2|eleven_ttv_v3] [--seed <n>] [--guidance <n>] [--enhance] -o <dir>
//   node voice-design.mjs create <dir> --pick <1-3> --name "<voice name>"
//
// remix starts from --voice, else DEMO_TTS_VOICE. The previews land in <dir>
// (preview-1.mp3 ...) with previews.json, which records everything they were
// made from; create reads it and writes created.json with the new voice id.
// Then set the voice for a video in its manifest:
//   "env": { "DEMO_TTS_VOICE": "<voice id>" }
// and shape its delivery with TTS_STABILITY / TTS_STYLE / TTS_SPEED / TTS_MODEL
// (tts.mjs). Designing bills only the preview text's characters, once for all
// three previews (ElevenLabs' voice design guide).
//
// The description, per ElevenLabs' guide: "Native <Language>. <Gender>, <Age>.
// <Quality>. Persona: <2-5 words>. Emotion: <2-3 adjectives>." and a sentence
// on timbre, pacing and delivery. Say the language first, avoid effects words
// (reverb, phone), and say "intonation" rather than "accent" unless you mean one.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { elevenBase, spokenForm } from './tts.mjs';
import { parseScript } from './voiceover.mjs';
import { loadTarget } from './target.mjs';

export const TEXT_MIN = 100;
export const TEXT_MAX = 1000;
export const MODELS = ['eleven_multilingual_ttv_v2', 'eleven_ttv_v3'];

// The preview text from a script: its spoken sentences, from the sections asked
// for (else from the start), as many as fit in TEXT_MAX, at least TEXT_MIN.
export function scriptText(md, sections = null) {
  const parsed = parseScript(md);
  const pick = sections?.length ? parsed.filter((s) => sections.includes(s.name)) : parsed;
  if (sections?.length) for (const n of sections) if (!parsed.some((s) => s.name === n)) throw new Error(`voice-design: no section "${n}" in the script (sections: ${parsed.map((s) => s.name).join(', ')})`);
  let text = '';
  for (const sen of pick.flatMap((s) => s.sentences)) {
    const next = text ? `${text} ${spokenForm(sen.spoken)}` : spokenForm(sen.spoken);
    if (next.length > TEXT_MAX) break;
    text = next;
  }
  if (text.length < TEXT_MIN) throw new Error(`voice-design: the preview text is ${text.length} characters; ElevenLabs needs ${TEXT_MIN}-${TEXT_MAX} (add sections, or pass --text)`);
  return text;
}

export function checkText(text) {
  const n = String(text ?? '').length;
  if (n < TEXT_MIN || n > TEXT_MAX) throw new Error(`voice-design: the preview text must be ${TEXT_MIN}-${TEXT_MAX} characters, got ${n}`);
  return text;
}

// The request bodies, as the API reference gives them.
export function remixBody({ description, text, seed, guidance }) {
  if (!description) throw new Error('voice-design: remix needs --description (the changes to make)');
  return { voice_description: description, text: checkText(text), ...(seed != null ? { seed } : {}), ...(guidance != null ? { guidance_scale: guidance } : {}) };
}
export function designBody({ description, text, model, seed, guidance, enhance }) {
  if (!description) throw new Error('voice-design: design needs --description (the voice)');
  if (model && !MODELS.includes(model)) throw new Error(`voice-design: --model must be one of ${MODELS.join(', ')}`);
  return {
    voice_description: description,
    text: checkText(text),
    ...(model ? { model_id: model } : {}),
    ...(seed != null ? { seed } : {}),
    ...(guidance != null ? { guidance_scale: guidance } : {}),
    ...(enhance ? { should_enhance: true } : {}),
  };
}

async function call(urlPath, body) {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error('voice-design: ELEVENLABS_API_KEY is not set (shell or .env)');
  const res = await fetch(`${elevenBase()}${urlPath}`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`voice-design: ElevenLabs ${res.status}: ${(await res.text()).slice(0, 400)}`);
  return res.json();
}

const extOf = (media) => (/wav/.test(media ?? '') ? 'wav' : /pcm/.test(media ?? '') ? 'pcm' : /ogg|opus/.test(media ?? '') ? 'ogg' : 'mp3');

// Writes the previews and previews.json; returns what was written.
export function savePreviews(dir, reply, meta) {
  if (!Array.isArray(reply?.previews) || !reply.previews.length) throw new Error('voice-design: the reply has no previews');
  fs.mkdirSync(dir, { recursive: true });
  const previews = reply.previews.map((p, i) => {
    const file = `preview-${i + 1}.${extOf(p.media_type)}`;
    fs.writeFileSync(path.join(dir, file), Buffer.from(p.audio_base_64, 'base64'));
    return { n: i + 1, file, generated_voice_id: p.generated_voice_id, duration_secs: p.duration_secs ?? null };
  });
  const record = { ...meta, text: reply.text ?? meta.text, previews, madeAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, 'previews.json'), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

export async function remix(opts) {
  const voice = opts.voice || process.env.DEMO_TTS_VOICE;
  if (!voice) throw new Error('voice-design: remix needs --voice, or DEMO_TTS_VOICE set');
  const body = remixBody(opts);
  const reply = await call(`/v1/text-to-voice/${voice}/remix?output_format=mp3_44100_128`, body);
  return savePreviews(opts.out, reply, { mode: 'remix', baseVoice: voice, description: body.voice_description, text: body.text, seed: body.seed ?? null, guidance: body.guidance_scale ?? null });
}

export async function design(opts) {
  const body = designBody(opts);
  const reply = await call('/v1/text-to-voice/design?output_format=mp3_44100_128', body);
  return savePreviews(opts.out, reply, { mode: 'design', model: body.model_id ?? MODELS[0], description: body.voice_description, text: body.text, seed: body.seed ?? null, guidance: body.guidance_scale ?? null });
}

export async function create(dir, { pick, name }) {
  const file = path.join(dir, 'previews.json');
  if (!fs.existsSync(file)) throw new Error(`voice-design: no previews.json in ${dir}; run remix or design first`);
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  const chosen = rec.previews.find((p) => p.n === Number(pick));
  if (!chosen) throw new Error(`voice-design: --pick must be one of ${rec.previews.map((p) => p.n).join(', ')}`);
  if (!name) throw new Error('voice-design: create needs --name');
  const reply = await call('/v1/text-to-voice', {
    voice_name: name,
    voice_description: rec.description,
    generated_voice_id: chosen.generated_voice_id,
    // the previews heard but not chosen help ElevenLabs learn what was wanted
    played_not_selected_voice_ids: rec.previews.filter((p) => p !== chosen).map((p) => p.generated_voice_id),
  });
  if (!reply.voice_id) throw new Error('voice-design: the reply has no voice_id');
  const out = { voice_id: reply.voice_id, name, from: chosen, previews: 'previews.json', createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, 'created.json'), `${JSON.stringify(out, null, 2)}\n`);
  return out;
}

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o') o.out = argv[++i];
    else if (a === '--enhance') o.enhance = true;
    else if (a.startsWith('--')) o[a.slice(2)] = argv[++i];
    else o._.push(a);
  }
  return o;
}

async function main(argv) {
  loadTarget(undefined); // .env, for the key and DEMO_TTS_VOICE
  const [cmd, ...rest] = argv;
  const o = parseArgs(rest);
  if (cmd === 'create') {
    const dir = o._[0];
    if (!dir) throw new Error('usage: node voice-design.mjs create <dir> --pick <1-3> --name "<voice name>"');
    const r = await create(dir, { pick: o.pick, name: o.name });
    console.log(`voice-design: created "${r.name}" from preview ${r.from.n}: voice id ${r.voice_id}`);
    console.log(`  in a manifest: "env": { "DEMO_TTS_VOICE": "${r.voice_id}" }`);
    return;
  }
  if (cmd !== 'remix' && cmd !== 'design') {
    throw new Error('usage: node voice-design.mjs remix|design --description "..." (--script <script.md> [--sections a,b] | --text "...") -o <dir> | create <dir> --pick <n> --name "..."');
  }
  if (!o.out) throw new Error('voice-design: give -o <dir> for the previews');
  const text = o.text ?? (o.script ? scriptText(fs.readFileSync(o.script, 'utf8'), o.sections ? o.sections.split(',').map((s) => s.trim()) : null) : null);
  if (!text) throw new Error('voice-design: give --script <script.md> or --text "..." for the previews to read');
  const opts = { ...o, text, seed: o.seed != null ? Number(o.seed) : undefined, guidance: o.guidance != null ? Number(o.guidance) : undefined };
  const r = cmd === 'remix' ? await remix(opts) : await design(opts);
  console.log(`voice-design: ${r.previews.length} previews (${r.text.length} characters read) in ${o.out}`);
  for (const p of r.previews) console.log(`  ${p.file}${p.duration_secs ? `  ${p.duration_secs.toFixed(1)}s` : ''}`);
  console.log(`then: node voice-design.mjs create ${o.out} --pick <1-${r.previews.length}> --name "<voice name>"`);
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
