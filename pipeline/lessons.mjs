// The self-learning loop (memory.mjs lessons, improvements): what happened
// becomes evidence, Claude proposes lessons and improvements from it (extract.mjs),
// a person approves them, approved lessons are published, and every later
// session reports whether each lesson held or broke. A lesson that keeps holding
// is proposed as a standing rule; one that keeps breaking is revised, retired or
// turned into a fix in code.
//
// memory/pipeline-lessons.md is generated from the published lessons: the
// title, the introductions and the section headings stay as people wrote them;
// the bullets come from the store. A bullet added or edited by hand in the file
// is imported before the file is written again, so editing the file still works.

import crypto from 'node:crypto';

export const PROMOTE_AFTER = 5; // held this often, never broken: ready to become a rule
export const REVISE_AFTER = 2; // broken this often: needs revising

const hash = (s) => crypto.createHash('sha256').update(String(s).toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);

// a bullet's bold title ("**Check joins first.** ..."), else its first words
export const titleOf = (text) => (/^\*\*(.+?)\*\*/.exec(text)?.[1] ?? String(text).replace(/\s+/g, ' ').slice(0, 80)).trim();

// the key of a lesson that lives in the file: its section and title, so an
// edited bullet keeps its key
export const fileLessonKey = (section, text) => hash(`${section}|${titleOf(text)}`);

// ---------------------------------------------------------------- the lessons file

// the file -> its frame (title, intros, headings) and its bullets, in order
export function parseLessonsFile(md) {
  const lines = String(md).replace(/\r\n/g, '\n').split('\n');
  const head = [];
  const sections = [];
  let cur = null;
  let bullet = null;
  const endBullet = () => {
    if (bullet) cur.bullets.push(bullet.join('\n'));
    bullet = null;
  };
  for (const line of lines) {
    const h = /^## (.+?)\s*$/.exec(line);
    if (h) {
      if (cur) endBullet();
      cur = { heading: h[1], intro: [], bullets: [] };
      sections.push(cur);
    } else if (!cur) head.push(line);
    else if (line.startsWith('- ')) {
      endBullet();
      bullet = [line.slice(2)];
    } else if (bullet && line.startsWith('  ')) bullet.push(line.slice(2));
    else {
      endBullet();
      if (!cur.bullets.length) cur.intro.push(line);
      else if (line.trim()) cur.trailing = [...(cur.trailing ?? []), line]; // text after the bullets: kept
    }
  }
  if (cur) endBullet();
  for (const s of sections) {
    while (s.intro.length && !s.intro.at(-1).trim()) s.intro.pop();
  }
  while (head.length && !head.at(-1).trim()) head.pop();
  return { head, sections };
}

// wrap a bullet's text into "- " + lines of at most `width`, continued by two spaces
export function bulletLines(text, width = 80) {
  // a bullet already written with its own line breaks is kept as written
  if (String(text).includes('\n')) return String(text).split('\n').map((l, i) => (i ? `  ${l}` : `- ${l}`));
  const words = String(text).trim().split(/\s+/);
  const out = [];
  let line = '';
  for (const w of words) {
    if (line && line.length + 1 + w.length > width - 2) {
      out.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) out.push(line);
  return out.map((l, i) => (i ? `  ${l}` : `- ${l}`));
}

// the file again: its frame, and per section the published lessons in order;
// lessons for a section the file does not have go into new sections at the end
export function renderLessonsFile(frame, lessons) {
  const by = new Map();
  // one bullet per section and title: a lesson approved from a session keeps its
  // own key in the store, and once published the file's copy of it is imported
  // under the file key too, so the same lesson arrives twice (16 bullets were
  // written twice on 2026-11-30). The first, in file order, is kept.
  const seen = new Set();
  for (const l of lessons) {
    const sec = l.section || 'Other';
    const k = fileLessonKey(sec, l.text);
    if (seen.has(k)) continue;
    seen.add(k);
    by.set(sec, [...(by.get(sec) ?? []), l]);
  }
  for (const list of by.values()) list.sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || String(a.at ?? '').localeCompare(String(b.at ?? '')));
  const out = [...frame.head, ''];
  const sections = [...frame.sections];
  for (const sec of by.keys()) if (!sections.some((s) => s.heading === sec)) sections.push({ heading: sec, intro: [], bullets: [] });
  for (const s of sections) {
    out.push(`## ${s.heading}`, '');
    if (s.intro.some((l) => l.trim())) out.push(...s.intro);
    for (const l of by.get(s.heading) ?? []) out.push(...bulletLines(l.text));
    if (s.trailing) out.push('', ...s.trailing);
    out.push('');
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

// the file's bullets as lesson records (what a publish imports first)
export function lessonsFromFile(md, { at }) {
  const { sections } = parseLessonsFile(md);
  return sections.flatMap((s) => s.bullets.map((text, order) => ({
    type: 'lesson',
    key: fileLessonKey(s.heading, text),
    app: 'project',
    private: false,
    kind: s.heading,
    status: 'published',
    at,
    text,
    data: { section: s.heading, order, source: 'memory/pipeline-lessons.md', held: 0, broken: 0 },
  })));
}

// ---------------------------------------------------------------- evidence

// what a video's state shows went wrong or was let through: a failed build, a
// failed quality gate, a failed visual review, an acceptance with open findings
export function evidenceFromState(state, { isPrivate = true } = {}) {
  const name = state.name;
  const base = { type: 'evidence', app: state.app ?? 'project', video: name, private: isPrivate, status: 'open' };
  const out = [];
  const b = state.build;
  if (b && (b.outcome === 'failed' || b.outcome === 'qa-fail')) {
    out.push({ ...base, key: `${name}@${b.at}:build`, kind: b.outcome === 'qa-fail' ? 'qa-fail' : 'build-fail', at: b.at,
      text: `${name}: the build ${b.outcome === 'qa-fail' ? 'failed the quality gate' : 'failed'} on ${String(b.at).slice(0, 10)}${b.message ? `: ${b.message}` : ''}` });
  }
  const r = state.review;
  if (r && r.verdict === 'FAIL') {
    const fails = (r.findings ?? []).map(String).filter((f) => /FAIL/.test(f)).slice(0, 3);
    out.push({ ...base, key: `${name}@${r.at}:review`, kind: 'review-fail', at: r.at,
      text: `${name}: the visual review failed on ${String(r.at).slice(0, 10)}${fails.length ? `: ${fails.join(' / ')}` : ''}`.slice(0, 2000) });
  }
  const a = state.accepted;
  if (a) {
    out.push({ ...base, key: `${name}@${a.at}:accepted`, kind: 'accepted', at: a.at,
      text: `${name}: accepted with ${(a.findings ?? []).length} open finding(s) on ${String(a.at).slice(0, 10)}: ${a.reason ?? ''}`.slice(0, 2000) });
  }
  return out;
}

// what a run journal shows: steps that failed or were cut off
export function evidenceFromJournal(j, { app = 'project', isPrivate = true } = {}) {
  return Object.entries(j.steps ?? {})
    .filter(([, s]) => s.status === 'failed' || s.status === 'interrupted')
    .map(([step, s]) => ({
      type: 'evidence',
      key: `${j.video}@${s.runId}/${step}`,
      app,
      video: j.video,
      private: isPrivate,
      status: 'open',
      kind: s.status === 'failed' ? 'step-failed' : 'step-interrupted',
      at: s.startedAt,
      text: `${j.video}: the ${s.label ?? step} step ${s.status === 'failed' ? `failed${s.error ? ` (${s.error})` : ''}` : 'was interrupted'} (attempt ${s.attempt ?? 1})`,
    }));
}

// ---------------------------------------------------------------- effectiveness

const dataOf = (r) => {
  if (!r.data) return {};
  try {
    return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  } catch {
    return {};
  }
};
export { dataOf };

// a published lesson after a session's outcomes: held and broken counts
export function applyOutcome(lesson, outcome, { session, at }) {
  const d = dataOf(lesson);
  const held = (d.held ?? 0) + (outcome === 'held' ? 1 : 0);
  const broken = (d.broken ?? 0) + (outcome === 'broken' ? 1 : 0);
  return { ...lesson, data: { ...d, held, broken, lastOutcome: { outcome, session, at } } };
}

// what the record says should happen next to a published lesson
export function nextFor(lesson, { promoteAfter = PROMOTE_AFTER, reviseAfter = REVISE_AFTER } = {}) {
  if (lesson.status !== 'published') return null;
  const d = dataOf(lesson);
  if ((d.broken ?? 0) >= reviseAfter) return 'revise';
  if ((d.held ?? 0) >= promoteAfter && !(d.broken ?? 0)) return 'promote';
  return null;
}
