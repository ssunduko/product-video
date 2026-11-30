// Session extraction end to end, into the file stand-in for the store. Claude
// is a stand-in in both ways it can be reached: a fake `claude` command that
// checks it is called as the extraction must call it (headless, schema-checked,
// no project settings, no session saved, outside the repo, no API key, marked
// as an extraction), and a local stand-in for the Anthropic API that checks the
// request (model, JSON schema output, server-side fallbacks). Then the brief,
// the SessionEnd hook starting the extraction in the background, and the hooks
// standing down inside an extraction. No network, nothing billed.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { tempDir, PIPELINE } from './helpers.mjs';

const ANSWER = {
  facts: [
    { text: 'Keep TTS_CONTEXT off: it clipped 9 of 25 sentence joins.', kind: 'decision', video: 'grammar-tour', supersedes: '', confidence: 0.9 },
    { text: 'The person prefers full questions through the question tool.', kind: 'preference', video: '', supersedes: '', confidence: 0.8 },
  ],
  handoff: { video: 'grammar-tour', doing: 'Re-voicing with tones', next: 'Run the visual review', open: ['Publish to Drive?'] },
  lessons: [{ text: 'Check every sentence join before a full review.', stage: 'voiceover', evidence: 'a review failed on clicks' }],
  improvements: [{ change: 'Trim each clip to its last aligned word.', touches: 'voiceover.mjs', prevents: 'clicks at joins', evidence: '9 of 25 joins clicked' }],
};

// a stand-in for `claude -p`: refuses to answer unless called correctly
const FAKE_CLAUDE = `
import fs from 'node:fs';
import os from 'node:os';
const args = process.argv.slice(2);
const need = (cond, what) => { if (!cond) { console.log(JSON.stringify({ is_error: true, subtype: 'bad call', result: what })); process.exit(0); } };
if (args[0] === '--version') { console.log('9.9.9 (stand-in)'); process.exit(0); }
need(args.includes('-p'), 'not headless');
need(args[args.indexOf('--output-format') + 1] === 'json', 'not json');
need(JSON.parse(args[args.indexOf('--json-schema') + 1]).required.includes('handoff'), 'no schema');
need(args[args.indexOf('--setting-sources') + 1] === 'user', 'project settings would load hooks');
need(args.includes('--no-session-persistence'), 'session saved');
need(!process.env.ANTHROPIC_API_KEY, 'an API key leaked in');
need(process.env.MEMORY_EXTRACTING === '1', 'not marked as an extraction');
need(fs.realpathSync(process.cwd()) === fs.realpathSync(os.tmpdir()), 'runs inside the repo');
const prompt = fs.readFileSync(0, 'utf8');
need(/Session:/.test(prompt) && !/pat@example\\.com/.test(prompt), 'prompt not masked');
fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, 'called\\n');
console.log(JSON.stringify({ is_error: false, subtype: 'success', structured_output: ${JSON.stringify(ANSWER)} }));
`;

const line = (o) => JSON.stringify(o);
const TRANSCRIPT = [
  line({ type: 'user', origin: { kind: 'human' }, message: { content: 'Re-voice grammar-tour with tones; send results to pat@example.com.' }, timestamp: '2026-11-29T10:00:00Z' }),
  line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done. Context clipped the joins, so I turned it off.' }, { type: 'tool_use', name: 'Bash', input: {} }] }, timestamp: '2026-11-29T10:05:00Z' }),
  line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'tool output is never read' }] } }),
].join('\n');

function runMemory(args, env, input) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(PIPELINE, 'memory.mjs'), ...args], { cwd: PIPELINE, env: { ...process.env, ANTHROPIC_API_KEY: '', ...env } });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    if (input != null) p.stdin.end(input);
    else p.stdin.end();
    p.on('close', (code) => resolve({ code, out }));
  });
}

describe('memory.mjs extract', () => {
  let dir;
  let env;
  let server;
  let base;
  const asked = [];
  const records = () => Object.values(JSON.parse(fs.readFileSync(path.join(dir, 'store.json'), 'utf8')).records);

  before(async () => {
    dir = tempDir('extract');
    fs.writeFileSync(path.join(dir, 'fake-claude.mjs'), FAKE_CLAUDE);
    fs.writeFileSync(path.join(dir, 's1.jsonl'), TRANSCRIPT);
    env = {
      WEAVIATE_URL: `file:${path.join(dir, 'store.json')}`,
      MEMORY_STORE_STATE: path.join(dir, 'state.json'),
      MEMORY_CLAUDE_BIN: path.join(dir, 'fake-claude.mjs'),
      FAKE_CLAUDE_LOG: path.join(dir, 'claude.log'),
    };
    // a stand-in for the Anthropic API
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        asked.push({ url: req.url, beta: req.headers['anthropic-beta'], key: req.headers['x-api-key'] ?? String(req.headers.authorization ?? '').replace(/^Bearer /, ''), body: JSON.parse(body) });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(ANSWER) }], usage: { input_tokens: 1, output_tokens: 1 } }));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  test('a dry run says how Claude would be reached and sends nothing', async () => {
    const r = await runMemory(['extract', '--session', 's1', '--transcript', path.join(dir, 's1.jsonl'), '--dry-run'], { ...env, MEMORY_EXTRACT_VIA: 'claude-code' });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /2 turn\(s\), 0 known fact\(s\).*would use claude-code/);
    assert.equal(fs.existsSync(env.FAKE_CLAUDE_LOG), false);
  });

  test('through Claude Code: facts, a handoff and proposals land in the store, private and masked', async () => {
    const r = await runMemory(['extract', '--session', 's1', '--transcript', path.join(dir, 's1.jsonl')], { ...env, MEMORY_EXTRACT_VIA: 'claude-code', ANTHROPIC_API_KEY: 'sk-must-not-reach-claude' });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /2 fact\(s\), a handoff, a summary, 1 proposed lesson\(s\), 1 proposed improvement\(s\)/);
    const recs = records();
    const by = (t) => recs.filter((x) => x.type === t);
    assert.equal(by('fact').length, 4);
    // the summary is built from the record, names no one, and masks contacts
    const summary = by('fact').find((x) => x.kind === 'summary');
    assert.equal(summary.key, 'summary:s1');
    assert.match(summary.text, /Asked \(1\):\n- Re-voice grammar-tour with tones; send results to \[email\]\./);
    assert.ok(!/pat@example\.com/.test(summary.text));
    assert.equal(by('lesson')[0].status, 'proposed');
    assert.equal(by('improvement')[0].kind, 'voiceover.mjs');
    assert.equal(by('session')[0].key, 's1');
    assert.ok(recs.every((x) => x.private === true));
    assert.equal(recs.find((x) => x.kind === 'handoff').key, 'handoff:grammar-tour');
    assert.equal(JSON.parse(fs.readFileSync(env.MEMORY_STORE_STATE, 'utf8')).sessions.s1.kept, 6);
  });

  test('through the API: the request asks for the schema with fallbacks, and supersedes what it replaces', async () => {
    const old = records().find((x) => x.type === 'fact' && x.kind === 'preference');
    ANSWER.facts[0].supersedes = old.key;
    const r = await runMemory(['extract', '--session', 's2', '--transcript', path.join(dir, 's1.jsonl')], { ...env, MEMORY_EXTRACT_VIA: 'api', ANTHROPIC_API_KEY: 'sk-test', ANTHROPIC_BASE_URL: base });
    ANSWER.facts[0].supersedes = '';
    ANSWER.facts.pop(); // the preference is not said again
    assert.equal(r.code, 0, r.out);
    const call = asked.at(-1);
    assert.equal(call.key, 'sk-test');
    assert.equal(call.body.model, 'claude-opus-5-5');
    assert.equal(call.body.output_config.format.type, 'json_schema');
    assert.equal(call.body.fallbacks, 'default');
    assert.match(call.beta, /server-side-fallback-2026-07-01/);
    assert.match(call.body.messages[0].content, /Facts already known:\n- [0-9a-f]{16}: Keep TTS_CONTEXT off/);
    assert.match(r.out, /1 older fact\(s\) superseded/);
    // the same decision said again is the same record; the one it replaced is marked
    const facts = records().filter((x) => x.type === 'fact');
    assert.equal(facts.find((x) => x.key === old.key).status, 'superseded');
  });

  test('the brief: the video, its last handoff and facts, and what awaits review', async () => {
    const r = await runMemory(['brief', '--video', 'grammar-tour'], env);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /- grammar-tour: no state recorded yet/);
    assert.match(r.out, /- Last handoff: Handoff for grammar-tour \(\d{4}-\d\d-\d\d\) \| Doing: Re-voicing with tones \| Next: Run the visual review/);
    assert.match(r.out, /- decision: Keep TTS_CONTEXT off/);
    assert.match(r.out, /- Awaiting review: 1 proposed lesson\(s\), 1 proposed improvement\(s\)/);
  });

  test('the SessionEnd hook starts the extraction in the background', async () => {
    fs.rmSync(env.FAKE_CLAUDE_LOG, { force: true });
    fs.writeFileSync(path.join(dir, 's3.jsonl'), TRANSCRIPT);
    const r = await runMemory(['session', 'end'], { ...env, MEMORY_EXTRACT_VIA: 'claude-code' }, JSON.stringify({ session_id: 's3', transcript_path: path.join(dir, 's3.jsonl'), reason: 'exit' }));
    assert.equal(r.code, 0, r.out);
    let done = false;
    for (let i = 0; i < 60 && !done; i++) {
      await new Promise((res) => setTimeout(res, 500));
      done = records().some((x) => x.type === 'session' && x.key === 's3');
    }
    assert.ok(done, `no extraction recorded; log: ${fs.existsSync(path.join(dir, 'state.extract.log')) ? fs.readFileSync(path.join(dir, 'state.extract.log'), 'utf8') : 'none'}`);
    const st = JSON.parse(fs.readFileSync(env.MEMORY_STORE_STATE, 'utf8')).sessions.s3;
    assert.ok(st.endedAt && st.extractedAt);
  });

  test('backfill queues the sessions Claude Code still keeps, once, never the current one; a session start extracts them', async () => {
    // a home where Claude Code keeps this project's transcripts (sessions start in the repo or its parent)
    const home = path.join(dir, 'home');
    const repoDir = path.join(home, '.claude', 'projects', path.dirname(PIPELINE).replace(/[:\\/]/g, '-'));
    const parentDir = path.join(home, '.claude', 'projects', path.dirname(path.dirname(PIPELINE)).replace(/[:\\/]/g, '-'));
    const otherDir = path.join(home, '.claude', 'projects', 'some-other-project');
    for (const d of [repoDir, parentDir, otherDir]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(parentDir, 'old1.jsonl'), TRANSCRIPT);
    fs.writeFileSync(path.join(repoDir, 'kept1.jsonl'), TRANSCRIPT);
    fs.writeFileSync(path.join(repoDir, 'current.jsonl'), TRANSCRIPT);
    fs.writeFileSync(path.join(otherDir, 'elsewhere.jsonl'), TRANSCRIPT);
    const projectDir = repoDir;
    const benv = { ...env, HOME: home, USERPROFILE: home, MEMORY_EXTRACT_VIA: 'claude-code' };
    const dry = await runMemory(['backfill', '--dry-run', '--session', 'current'], benv);
    assert.match(dry.out, /would queue 2 earlier session\(s\)/);
    assert.match((await runMemory(['backfill', '--session', 'current'], benv)).out, /queued 2 earlier session\(s\)/);
    assert.match((await runMemory(['backfill', '--session', 'current'], benv)).out, /queued 0/, 'once only');
    const st = JSON.parse(fs.readFileSync(env.MEMORY_STORE_STATE, 'utf8')).sessions;
    assert.equal(st.old1.transcript, path.join(parentDir, 'old1.jsonl'));
    assert.equal(st.kept1.transcript, path.join(projectDir, 'kept1.jsonl'));
    assert.equal(st.current, undefined, 'the session running now waits for its own end');
    assert.equal(st.elsewhere, undefined, 'another project is not this one');
    // the next session start extracts them in the background
    const start = await runMemory(['hook'], benv, JSON.stringify({ session_id: 'current' }));
    assert.match(start.out, /Extracting 2 earlier session\(s\) in the background/);
    let done = false;
    for (let i = 0; i < 60 && !done; i++) {
      await new Promise((res) => setTimeout(res, 500));
      done = ['old1', 'kept1'].every((k) => records().some((x) => x.type === 'session' && x.key === k));
    }
    assert.ok(done, 'both extracted');
  });

  test('inside an extraction the hooks stand down, so it never starts another', async () => {
    const r = await runMemory(['hook'], { ...env, MEMORY_EXTRACTING: '1' }, JSON.stringify({ session_id: 'inner' }));
    assert.equal(r.code, 0, r.out);
    assert.equal(r.out.trim(), '{}');
    const end = await runMemory(['session', 'end'], { ...env, MEMORY_EXTRACTING: '1' }, JSON.stringify({ session_id: 'inner', transcript_path: path.join(dir, 's1.jsonl') }));
    assert.equal(end.code, 0, end.out);
    assert.equal(JSON.parse(fs.readFileSync(env.MEMORY_STORE_STATE, 'utf8')).sessions.inner, undefined);
  });
});
