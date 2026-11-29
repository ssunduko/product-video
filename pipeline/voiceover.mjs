// Voiceover for an explainer: script.md -> one narration track and the time of
// every section, marker and spoken word, which explainer.mjs cues its shots on.
// Each sentence is voiced on its own (cached in out/tts, never billed twice),
// placed on a timeline with a pause between sentences and a longer one between
// sections, levelled clip by clip and normalised as a track like narrate.mjs.
//
//   node voiceover.mjs <script.md> -o <dir>             # <dir>/narration.m4a, timing.json, narration.json
//   node voiceover.mjs <script.md> -o <dir> --estimate  # timing only, no voice and no cost
//
// Script (explainers/<name>/script.md):
//   # Title                       (ignored)
//   > a note                      (ignored)
//   ## brand {hold=1.5}           a section: its name, and seconds held after it
//   ## partners {tone=highlight}  read with the TTS_TONE_HIGHLIGHT settings (tts.mjs)
//   It starts with you, [#brand] the brand.
//   You give them to {Acmemsg|Acme Message}.
//
//   [#name]          a marker: the time of the next spoken word (or the end of
//                    the section, at its end)
//   {shown|spoken}   what the subtitles show and what the voice says
//
// Word timing comes from the voice provider when it gives it (ElevenLabs);
// otherwise each sentence's words share its length by their number of letters.
//
// timing.json: { "sections": { name: { start, end } }, "marks": { name: s },
//   "words": [ { text, start, end } ], "sentences": [ { section, shown, spoken,
//   start, end } ], "duration": s, "voice": "elevenlabs/<voice>" | "estimate" }
//
// narration.json: [ { atMs, text } ], one per sentence as shown, the cue format
// publish.mjs builds subtitles from.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { pickProvider, speakTimed, audioDuration, toneEnv } from './tts.mjs';
import { loadTarget } from './target.mjs';

const FFMPEG = process.env.FFMPEG || 'ffmpeg';

export const LEAD_S = 0.3; // silence before the first word
export const SENTENCE_GAP_S = 0.3; // between sentences of a section
export const SECTION_GAP_S = 0.7; // between sections
export const ESTIMATE_WPS = 2.6; // spoken words per second, for --estimate
const PREMIX_LUFS = -20;
const TRACK_FILTER = process.env.NARRATION_FILTER ?? 'speechnorm=e=3:r=0.0008:l=1,loudnorm=I=-16:TP=-1.5:LRA=11';

// ---- the script ----
export function parseScript(md) {
  const text = String(md).replace(/\r\n/g, '\n');
  const sections = [];
  const names = new Set();
  for (const block of text.split(/^## /m).slice(1)) {
    const [head, ...body] = block.split('\n');
    const m = head.match(/^([\w-]+)\s*(?:\{([^}]*)\})?\s*$/);
    if (!m) throw new Error(`voiceover: section heading "## ${head}" must be a name, optionally {hold=seconds}`);
    const name = m[1];
    if (names.has(name)) throw new Error(`voiceover: two sections are called "${name}"`);
    names.add(name);
    let hold = 0;
    let tone = null;
    for (const opt of (m[2] ?? '').split(/[,\s]+/).filter(Boolean)) {
      const o = opt.match(/^hold=([\d.]+)$/);
      const t = opt.match(/^tone=([a-z][\w-]*)$/);
      if (o) hold = Number(o[1]);
      else if (t) tone = t[1];
      else throw new Error(`voiceover: section "${name}" option "${opt}" (hold=seconds or tone=name)`);
    }
    const line = body.filter((l) => !l.trimStart().startsWith('>')).join(' ').trim();
    sections.push({ name, hold, tone, ...tokenise(line, name) });
  }
  if (!sections.length) throw new Error('voiceover: the script has no "## section"');
  const marks = new Set();
  for (const s of sections) for (const mk of s.markers) {
    if (marks.has(mk.name)) throw new Error(`voiceover: marker [#${mk.name}] is used twice`);
    marks.add(mk.name);
  }
  return sections;
}

// Words (spoken), markers (at the index of the next word) and sentences.
function tokenise(line, section) {
  const words = [];
  const markers = [];
  const sentences = [];
  let cur = null;
  const open = () => (cur ??= { shown: [], spoken: [], first: words.length });
  for (const tok of line.match(/\[#[\w-]+\]|\{[^}]*\}\S*|\S+/g) ?? []) {
    const mk = tok.match(/^\[#([\w-]+)\]$/);
    if (mk) {
      markers.push({ name: mk[1], word: words.length });
      continue;
    }
    let shown = tok;
    let spoken = tok;
    if (tok.startsWith('{')) {
      const b = tok.match(/^\{([^|}]*)\|([^}]*)\}(.*)$/);
      if (!b) throw new Error(`voiceover: section "${section}": "${tok}" must be {shown|spoken}`);
      shown = b[1] + b[3];
      spoken = b[2] + b[3];
    }
    open();
    cur.shown.push(shown);
    for (const w of spoken.split(/\s+/).filter(Boolean)) {
      cur.spoken.push(w);
      words.push(w);
    }
    if (/[.!?]["')\]]*$/.test(spoken)) {
      sentences.push({ shown: cur.shown.join(' '), spoken: cur.spoken.join(' '), first: cur.first, count: cur.spoken.length });
      cur = null;
    }
  }
  if (cur?.spoken.length) sentences.push({ shown: cur.shown.join(' '), spoken: cur.spoken.join(' '), first: cur.first, count: cur.spoken.length });
  return { words, markers, sentences };
}

// ---- word timing within a sentence ----
// Character times -> words: each word from its first letter's start to its last's end.
export function wordsFromAlignment(al) {
  const out = [];
  let w = null;
  al.characters.forEach((ch, i) => {
    if (/\s/.test(ch)) {
      if (w) out.push(w);
      w = null;
      return;
    }
    if (!w) w = { text: '', start: al.starts[i], end: al.ends[i] };
    w.text += ch;
    w.end = al.ends[i];
  });
  if (w) out.push(w);
  return out;
}

// Words sharing [from, to] by their number of letters (plus one for the gap).
export function spreadWords(tokens, from, to) {
  const weights = tokens.map((t) => t.length + 1);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let t = from;
  return tokens.map((text, i) => {
    const d = ((to - from) * weights[i]) / total;
    const w = { text, start: t, end: t + d * 0.92 };
    t += d;
    return w;
  });
}

// The script's words with times: the provider's own when they line up one to
// one, else spread over the span it spoke, else over the whole clip.
export function timeWords(tokens, aligned, duration) {
  if (aligned?.length === tokens.length) return tokens.map((text, i) => ({ text, start: aligned[i].start, end: aligned[i].end }));
  if (aligned?.length) return spreadWords(tokens, aligned[0].start, aligned[aligned.length - 1].end);
  return spreadWords(tokens, 0, duration);
}

// ---- the timeline ----
// clips[s][k] = { duration, words: [{text, start, end}] (relative) } for sentence
// k of section s. Returns the timing plus where each clip starts.
export function planTimeline(sections, clips) {
  const timing = { sections: {}, marks: {}, words: [], sentences: [] };
  const placed = [];
  let t = LEAD_S;
  sections.forEach((sec, si) => {
    const start = t;
    const secWords = [];
    sec.sentences.forEach((sen, k) => {
      if (k > 0) t += SENTENCE_GAP_S;
      const c = clips[si][k];
      placed.push({ section: si, sentence: k, at: t, clip: c });
      for (const w of c.words) secWords.push({ text: w.text, start: t + w.start, end: t + w.end });
      timing.sentences.push({ section: sec.name, shown: sen.shown, spoken: sen.spoken, start: t, end: t + c.duration });
      t += c.duration;
    });
    const speechEnd = t;
    for (const mk of sec.markers) timing.marks[mk.name] = mk.word < secWords.length ? secWords[mk.word].start : speechEnd;
    timing.words.push(...secWords);
    t += sec.hold;
    timing.sections[sec.name] = { start, end: t };
    if (si < sections.length - 1) t += SECTION_GAP_S;
  });
  timing.duration = t;
  return { timing, placed };
}

// Timing with no voice: every sentence at ESTIMATE_WPS.
export function estimateTiming(sections) {
  const clips = sections.map((sec) => sec.sentences.map((sen) => {
    const tokens = sec.words.slice(sen.first, sen.first + sen.count);
    const duration = tokens.length / ESTIMATE_WPS;
    return { duration, words: spreadWords(tokens, 0, duration) };
  }));
  const { timing } = planTimeline(sections, clips);
  return { ...timing, voice: 'estimate' };
}

// ---- audio ----
function loudnessOf(file) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128', '-f', 'null', '-'], { encoding: 'utf8' });
  const m = [...(r.stderr ?? '').matchAll(/I:\s*(-?[\d.]+) LUFS/g)].pop();
  return m ? Number(m[1]) : null;
}

function mixTrack(placed, duration, out) {
  const args = ['-y', '-v', 'error'];
  const chains = [];
  placed.forEach((p, i) => {
    args.push('-i', p.clip.file);
    const lufs = loudnessOf(p.clip.file);
    const gain = lufs == null || lufs < -70 ? 0 : PREMIX_LUFS - lufs;
    const ms = Math.round(p.at * 1000);
    chains.push(`[${i}:a]aresample=44100,aformat=channel_layouts=mono,volume=${gain.toFixed(2)}dB,adelay=${ms}|${ms}[c${i}]`);
  });
  const mix = `${placed.map((_, i) => `[c${i}]`).join('')}amix=inputs=${placed.length}:normalize=0:dropout_transition=0,apad=whole_dur=${duration.toFixed(3)},atrim=0:${duration.toFixed(3)},${TRACK_FILTER}[out]`;
  args.push('-filter_complex', [...chains, mix].join(';'), '-map', '[out]', '-ar', '48000', '-c:a', 'aac', '-b:a', '192k', out);
  const r = spawnSync(FFMPEG, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`voiceover: ffmpeg could not mix the track: ${(r.stderr ?? '').trim().slice(-400)}`);
}

// Subtitle cues ({ atMs, text }) from the timing: each sentence in its shown form.
export function narrationCues(timing) {
  return timing.sentences.map((s) => ({ atMs: Math.round(s.start * 1000), text: s.shown }));
}

// Voices every sentence, places them, writes narration.m4a and timing.json.
export async function voiceScript(sections, dir, { log = console.log } = {}) {
  // one provider per tone, every tone checked before anything is voiced
  const providers = new Map();
  for (const t of new Set(sections.map((s) => s.tone ?? ''))) providers.set(t, pickProvider({ ...process.env, ...toneEnv(t) }));
  const provider = providers.get('') ?? pickProvider();
  const clips = [];
  let billed = 0;
  // every sentence in reading order, so each can be voiced with its neighbours
  const order = sections.flatMap((s) => s.sentences);
  for (const sec of sections) {
    const row = [];
    for (const sen of sec.sentences) {
      const i = order.indexOf(sen);
      const r = await speakTimed(providers.get(sec.tone ?? ''), sen.spoken, { previous: order[i - 1]?.spoken, next: order[i + 1]?.spoken });
      if (!r.cached) billed++;
      const duration = audioDuration(r.file);
      const tokens = sec.words.slice(sen.first, sen.first + sen.count);
      const aligned = r.alignment ? wordsFromAlignment(r.alignment) : null;
      row.push({ file: r.file, duration, words: timeWords(tokens, aligned, duration), aligned: !!aligned && aligned.length === tokens.length });
    }
    clips.push(row);
  }
  const { timing, placed } = planTimeline(sections, clips);
  for (const sec of sections) if (sec.tone) timing.sections[sec.name].tone = sec.tone;
  fs.mkdirSync(dir, { recursive: true });
  const audio = path.join(dir, 'narration.m4a');
  mixTrack(placed, timing.duration, audio);
  const all = clips.flat();
  const exact = all.filter((c) => c.aligned).length;
  const out = { ...timing, voice: `${provider.name}/${provider.voice}` };
  fs.writeFileSync(path.join(dir, 'timing.json'), JSON.stringify(out, null, 1));
  // the cues publish.mjs times subtitles from, as narrate.mjs writes them: each
  // sentence as it is shown, at the time it starts
  fs.writeFileSync(path.join(dir, 'narration.json'), JSON.stringify(narrationCues(out), null, 1));
  const tones = [...providers.keys()].filter(Boolean);
  log(`voiceover: ${all.length} sentences (${billed} new, ${all.length - billed} cached), word times from the voice on ${exact}, spread on ${all.length - exact}${tones.length ? `; tones: ${tones.join(', ')}` : ''}`);
  return { audio, timing: out };
}

async function main(argv) {
  let file = null;
  let dir = null;
  let estimate = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '-o') dir = argv[++i];
    else if (argv[i] === '--estimate') estimate = true;
    else if (!file) file = argv[i];
    else throw new Error(`unexpected argument ${argv[i]}`);
  }
  if (!file || !dir) throw new Error('usage: node voiceover.mjs <script.md> -o <dir> [--estimate]');
  const sections = parseScript(fs.readFileSync(file, 'utf8'));
  let timing;
  if (estimate) {
    timing = estimateTiming(sections);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'timing.json'), JSON.stringify(timing, null, 1));
  } else {
    loadTarget(undefined); // .env, so the voice key can live there
    ({ timing } = await voiceScript(sections, dir));
    console.log(`voiceover: ${path.join(dir, 'narration.m4a')}`);
  }
  console.log(`voiceover: ${path.join(dir, 'timing.json')} (${Object.keys(timing.sections).length} sections, ${Object.keys(timing.marks).length} markers, ${timing.words.length} words, ${timing.duration.toFixed(2)}s${estimate ? ', estimated' : ''})`);
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
