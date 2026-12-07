// publish.mjs: which destinations .env names (PUBLISH_DEST, PUBLISH_YOUTUBE_CHANNEL),
// the YouTube metadata built from the manifest and the video's cards, the
// thumbnail template, and the channel check that keeps uploads off the wrong channel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDestinations, youtubeMeta, channelMatches, chapters, timestamp, thumbnailPath, problemLines, studioChecklist, partPlacement } from '../../publish.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const conf = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/destinations.json'), 'utf8'));

test('destinations come from generic variables, each with its kind', () => {
  const d = readDestinations({ PUBLISH_DEST: 'https://drive.google.com/drive/u/0/folders/abc_123', PUBLISH_YOUTUBE_CHANNEL: 'https://www.youtube.com/@Acme.Videos/videos' }, conf);
  assert.deepEqual(d.map((x) => [x.kind, x.env, x.id]), [['google-drive-folder', 'PUBLISH_DEST', 'abc_123'], ['youtube-channel', 'PUBLISH_YOUTUBE_CHANNEL', '@Acme.Videos']]);
  assert.equal(readDestinations({ PUBLISH_YOUTUBE_CHANNEL: '@acme' }, conf)[0].id, '@acme');
  assert.equal(readDestinations({ PUBLISH_YOUTUBE_CHANNEL: 'https://www.youtube.com/channel/UCabc-DEF_1' }, conf)[0].id, 'UCabc-DEF_1');
  assert.deepEqual(readDestinations({}, conf), []);
  assert.equal(readDestinations({ PUBLISH_DEST: 'https://example.com/videos' }, conf)[0].id, null);
  assert.ok(Object.values(conf.destinations).every((x) => !/_[A-Z]+_?<APP>|<APP>/.test(x.env)), 'no app in a variable name');
});

test('timestamps and chapters: 0:00 first, three or more, each 10s or longer', () => {
  assert.equal(timestamp(31.58), '0:31');
  assert.equal(timestamp(3725), '1:02:05');
  const s = [{ headline: 'Callbacks', start: 31.5 }, { headline: 'Stop', start: 71.2 }];
  assert.deepEqual(chapters(s, 120), ['0:00 Intro', '0:31 Callbacks', '1:11 Stop']);
  assert.deepEqual(chapters([{ headline: 'Only', start: 20 }], 60), []);
  assert.deepEqual(chapters([{ headline: 'A', start: 20 }, { headline: 'B', start: 25 }], 60), []);
  assert.deepEqual(chapters([{ headline: 'A', start: 20 }, { headline: 'B', start: 55 }], 60), []);
  // a 6s title card is folded into the first section, which starts at 0:00
  assert.deepEqual(chapters([{ headline: 'A', start: 6 }, { headline: 'B', start: 24 }, { headline: 'C', start: 66 }], 100), ['0:00 A', '0:24 B', '1:06 C']);
});

test('a manifest description keeps the chapters and the contact line after it', () => {
  const ctx = { intro: 'T | Sub', outro: 'Thanks | Reach out | help@example.com', sections: [{ headline: 'A', start: 12 }, { headline: 'B', start: 40 }], durationS: 90 };
  const y = youtubeMeta({ title: 'T', youtube: { description: 'Own lead.' } }, 'acme', { env: {}, ...ctx });
  assert.equal(y.description, 'Own lead.\n\n0:00 Intro\n0:12 A\n0:40 B\n\nReach out: help@example.com');
  // one that already has its chapters is left as it is
  const own = youtubeMeta({ title: 'T', youtube: { description: 'Lead\n0:00 Start\n0:30 More' } }, 'acme', { env: {}, ...ctx });
  assert.equal(own.description, 'Lead\n0:00 Start\n0:30 More');
});

test('the YouTube kit: Problems lines from the section cards, and the Studio checklist', () => {
  const sections = [{ headline: 'A', start: 6 }, { headline: 'B', start: 24.7 }];
  assert.deepEqual(problemLines(sections, ['How do I A?', 'Why B?']), ['0:06 How do I A?', '0:24 Why B?']);
  assert.deepEqual(problemLines(sections, [{ question: 'Late one?', at: 70 }]), ['1:10 Late one?']);
  assert.deepEqual(problemLines(sections, undefined), []);
  const md = studioChecklist('acme', { title: 'Acme', language: 'en', categoryId: '28', privacy: 'public', syntheticMedia: false, recordingDate: '2026-11-30T10:00:00Z' }, ['acme.mp4', 'thumbnail.png', 'acme.en.srt', 'problems.txt']);
  for (const want of ['`acme.mp4`', '`thumbnail.png`', '`acme.en.srt`', '`problems.txt`', 'Science & Technology', 'not made for kids', 'Altered content: No', 'Recording date: 2026-11-30', '- Public']) assert.ok(md.includes(want), want);
});

test('youtube metadata is built from the cards when the manifest sets none', () => {
  const m = { title: 'Acme Monthly Update', description: 'internal note' };
  const ctx = {
    env: {},
    intro: 'Acme Monthly Update | Three new ways to <win> deals',
    outro: 'Thanks for watching | Do you have any questions? Reach out anytime | help@example.com',
    sections: [{ headline: 'Callbacks', start: 31.5 }, { headline: 'Stop', start: 71.2 }, { headline: 'Callbacks', start: 90 }],
    durationS: 120,
    avatar: true,
    recordedAt: '2026-11-09T01:43:08.582Z',
    thumbnail: '/x/intro.png',
  };
  const y = youtubeMeta(m, 'acme', ctx);
  assert.equal(y.title, 'Acme Monthly Update');
  assert.equal(y.description, 'Three new ways to win deals\n\n0:00 Intro\n0:31 Callbacks\n1:11 Stop\n1:30 Callbacks\n\nDo you have any questions? Reach out anytime: help@example.com');
  assert.deepEqual(y.tags, ['Callbacks', 'Stop']);
  assert.equal(y.privacy, 'public');
  assert.equal(y.language, 'en');
  assert.equal(y.categoryId, '28');
  assert.equal(y.syntheticMedia, true);
  assert.equal(y.recordingDate, '2026-11-09T01:43:08.582Z');
  assert.equal(y.thumbnail, '/x/intro.png');
  // without cards: the manifest description, no chapters, no disclosure
  const bare = youtubeMeta(m, 'acme', { env: { PUBLISH_YOUTUBE_PRIVACY: 'unlisted', PUBLISH_YOUTUBE_LANGUAGE: 'de' } });
  assert.deepEqual([bare.description, bare.privacy, bare.language, bare.syntheticMedia, bare.thumbnail], ['internal note', 'unlisted', 'de', false, null]);
});

test('the manifest youtube block wins field by field', () => {
  const y = youtubeMeta({ title: 'T', youtube: { title: 'x'.repeat(150), description: 'Own copy', tags: ['demo'], privacy: 'private', language: 'fr', syntheticMedia: false } }, 'acme', { env: { PUBLISH_YOUTUBE_PRIVACY: 'unlisted' }, avatar: true, intro: 'A | B' });
  assert.deepEqual([y.title.length, y.description, y.tags, y.privacy, y.language, y.syntheticMedia], [100, 'Own copy', ['demo'], 'private', 'fr', false]);
  assert.equal(youtubeMeta({}, 'acme', { env: {} }).title, 'acme');
  assert.throws(() => youtubeMeta({ youtube: { privacy: 'secret' } }, 'acme', { env: {} }), /not public, unlisted or private/);
});

test('the thumbnail template fills in the video name', () => {
  assert.equal(thumbnailPath('/designs/<name>/social/youtube.png', 'acme-tour'), path.resolve('/designs/acme-tour/social/youtube.png'));
  assert.equal(thumbnailPath('', 'acme-tour'), null);
  assert.equal(thumbnailPath(undefined, 'acme-tour'), null);
});

test('the channel check: handle by customUrl (any case), id by channel id, nothing else', () => {
  const ch = { id: 'UCabc', snippet: { customUrl: '@acmevideos' } };
  assert.equal(channelMatches('@AcmeVideos', ch), true);
  assert.equal(channelMatches('UCabc', ch), true);
  assert.equal(channelMatches('channel/UCabc', ch), true);
  assert.equal(channelMatches('@OtherChannel', ch), false);
  assert.equal(channelMatches('UCxyz', ch), false);
  assert.equal(channelMatches('@AcmeVideos', undefined), false);
  assert.equal(channelMatches(undefined, ch), false);
});

test('HD gate: 1920x1080 or larger, H.264 yuv420p; a low bit rate only warns', async () => {
  const { hdCheck } = await import('../../publish.mjs');
  const ok = { width: 1920, height: 1080, codec: 'h264', pixFmt: 'yuv420p', fps: 60, bitrate: 583405 };
  assert.deepEqual(hdCheck(ok), { problems: [], warnings: [] });
  assert.equal(hdCheck({ ...ok, width: 3840, height: 2160 }).problems.length, 0);
  assert.match(hdCheck({ ...ok, width: 1280, height: 720 }).problems[0], /not HD/);
  assert.match(hdCheck({ ...ok, codec: 'hevc' }).problems[0], /not H.264/);
  assert.match(hdCheck({ ...ok, pixFmt: 'yuv444p' }).problems[0], /yuv420p/);
  assert.equal(hdCheck({ ...ok, bitrate: 200000 }).warnings.length, 1);
  assert.match(hdCheck(null).problems[0], /ffprobe/);
});

test('subtitles: SRT times, balanced chunks, lines snapped to speech after each card', async () => {
  const { srtTime, chunkLine, buildSubtitles, toSrt } = await import('../../publish.mjs');
  assert.equal(srtTime(3725.0456), '01:02:05,046');
  const long = chunkLine('Your team gets an internal note right away, and every request lands on the Calls tab.', 10, 20);
  assert.deepEqual(long.map((c) => c.text), ['Your team gets an internal note right away,', 'and every request lands on the Calls tab.']);
  assert.equal(long[0].start, 10);
  assert.ok(Math.abs(long.at(-1).end - 20) < 1e-9);
  assert.deepEqual(chunkLine('Short one. Two.', 0, 2).map((c) => c.text), ['Short one. Two.']);
  // intro card 10s (0.75s dissolve), one section card at 30-33s introducing cue 2
  const subs = buildSubtitles({
    cues: [{ atMs: 2000, text: 'Welcome.' }, { atMs: 15000, text: 'First, callbacks.' }],
    timemap: { segments: [{ from: 0, to: 100, speed: 1, outStart: 0 }] },
    sections: [{ headline: 'Callbacks', start: 30, end: 33, line: 'First, callbacks.' }],
    introS: 10, introText: 'Acme Update. Big news', xfade: 0.75, lead: 1, totalS: 60,
    speech: [[1.02, 4.5], [11.3, 13], [31.05, 32], [34.2, 36.1]],
  });
  assert.deepEqual(subs.map((c) => [c.text, +c.start.toFixed(2), +c.end.toFixed(2)]), [
    ['Acme Update. Big news', 1.02, 4.5],
    ['Welcome.', 11.3, 13],
    ['Callbacks', 31.05, 32.05], // shown at least 1s
    ['First, callbacks.', 34.2, 36.1],
  ]);
  assert.match(toSrt(subs), /^1\n00:00:01,020 --> 00:00:04,500\nAcme Update\. Big news\n/);
});

test('an explainer part gives its card copy from the manifest, so the description is not empty', async () => {
  const { videoContext: ctxOf, youtubeMeta: meta } = await import('../../publish.mjs');
  const manifest = { title: 'An explainer', parts: [{ name: 'x', explainer: 'explainers/x', intro: 'An explainer | How it all fits together', outro: 'Thanks for watching | Questions? Reach out | help@example.com' }] };
  // no build record: a context from the manifest alone
  const ctx = ctxOf('x', manifest, path.join(os.tmpdir(), 'pv-no-such-build', 'x.mp4'));
  assert.equal(ctx.intro, manifest.parts[0].intro);
  assert.equal(ctx.outro, manifest.parts[0].outro);
  const y = meta(manifest, 'x', ctx);
  assert.match(y.description, /^How it all fits together/);
  assert.match(y.description, /Questions\? Reach out: help@example\.com$/);
});

test('subtitles: a long line with word times is split on its words, not by text length', async () => {
  const { chunkLine, buildSubtitles } = await import('../../publish.mjs');
  // 20 words; the voice slows down in the second half, so text length would misplace the split
  const text = 'One two three four five six seven eight nine ten, eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty.';
  const words = text.split(' ').map((_, i) => (i < 10 ? { start: i * 0.15, end: i * 0.15 + 0.12 } : { start: 1.5 + (i - 10) * 0.7, end: 1.5 + (i - 10) * 0.7 + 0.6 }));
  const flat = chunkLine(text, 0, 9, 84);
  const timed = chunkLine(text, 0, 9, 84, words);
  assert.equal(timed.length, 2);
  assert.equal(timed[1].text.split(' ')[0], 'eleven');
  assert.equal(timed[1].start, 1.5, 'the second piece starts on its first word');
  assert.ok(Math.abs(flat[1].start - 1.5) > 1, 'by text length it would not');
  assert.ok(timed[0].end <= timed[1].start);
  // a line with word times is placed on its words; one without is snapped to speech
  const cues = [{ atMs: 1000, text: 'Hello there.', words: [{ start: 1, end: 1.4 }, { start: 1.5, end: 2 }] }, { atMs: 4000, text: 'Bye.' }];
  const subs = buildSubtitles({ cues, introS: 0, totalS: 8, speech: [[1.3, 2.2], [4.4, 5]] });
  assert.equal(subs[0].start, 1);
  assert.equal(subs[1].start, 4.4);
});

test('partPlacement: each part starts where the kept parts before it end, less a crossfade each', () => {
  // build.mjs trims each part to startS..endS on its own clock and crossfades the joins
  const placed = partPlacement([
    { part: 'overview', startS: 0, endS: 33.774 },
    { part: 'tour', startS: 0.455, endS: 190.75 },
    { part: 'extra', startS: 2, endS: 12 },
  ], 0.75);
  assert.deepEqual(placed.map((p) => +p.atS.toFixed(3)), [0, 33.024, 33.024 + 190.295 - 0.75]);
  // a tour time t is at atS + t - startS on the joined video
  assert.equal(+(placed[1].atS + 10 - placed[1].startS).toFixed(3), 42.569);
  // a recorded atS (newer build.json) wins over the computed one
  assert.equal(partPlacement([{ startS: 0, endS: 5 }, { startS: 0, endS: 5, atS: 4.5 }])[1].atS, 4.5);
  assert.equal(partPlacement([{ endS: 5 }])[0].startS, 0, 'a missing startS is 0');
});
