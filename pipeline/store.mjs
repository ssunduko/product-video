// The shared memory store: one Weaviate collection of typed records, shared by
// everyone working on the pipeline (memory.mjs reads and writes it).
//
// On Weaviate's Free plan a cluster holds one collection, so every record sits
// in one collection (WEAVIATE_COLLECTION, default Memory) with a `type` field;
// on a paid plan each type can become its own collection. Records are keyed by
// (type, key): the same pair always gets the same id, so writing a record
// again replaces it instead of adding a copy.
//
//   WEAVIATE_URL         https://<cluster>  Weaviate Cloud (with WEAVIATE_API_KEY)
//                        http://localhost:8080  a local Weaviate (Docker; the tests)
//                        file:<path.json>  a file standing in for Weaviate (tests,
//                        dry runs): same records, no server
//   WEAVIATE_API_KEY     the cluster's API key
//   WEAVIATE_GRPC_PORT   a local Weaviate's gRPC port (default 50051)
//   WEAVIATE_VECTORIZER  weaviate (Weaviate Embeddings on the `text` field; the
//                        default on Weaviate Cloud) | none (the default locally)
//   WEAVIATE_COLLECTION  the collection (default Memory); the tests use their own

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// every kind of record the memory holds; `embed` = its `text` is embedded for
// semantic search (only those spend embedding requests)
export const TYPES = {
  file: { embed: false }, // a file in the repo or out/: a flow, trace, script, sidecar, output
  video: { embed: true }, // a video's state, mirrored from its .state.json; its text is a one-line summary
  build: { embed: false },
  review: { embed: false },
  publication: { embed: false },
  session: { embed: false },
  turn: { embed: false },
  run: { embed: false },
  step: { embed: false },
  fact: { embed: true },
  chunk: { embed: true },
  evidence: { embed: true },
  lesson: { embed: true },
  improvement: { embed: true },
};

// the collection's properties: [name, Weaviate data type]
export const PROPERTIES = [
  ['type', 'TEXT'],
  ['key', 'TEXT'],
  ['app', 'TEXT'],
  ['video', 'TEXT'],
  ['private', 'BOOLEAN'],
  ['path', 'TEXT'],
  ['kind', 'TEXT'],
  ['sha', 'TEXT'],
  ['size', 'INT'],
  ['generatedFrom', 'TEXT_ARRAY'],
  ['status', 'TEXT'],
  ['title', 'TEXT'],
  ['at', 'TEXT'], // ISO time: sorts as text
  ['text', 'TEXT'], // the words that are embedded (types with embed only)
  ['data', 'TEXT'], // anything else, as JSON
];
const NAMES = new Set(PROPERTIES.map(([n]) => n));
// the fields a listing can filter on, by equality
export const FILTERS = ['type', 'app', 'video', 'kind', 'status', 'path'];

// a fixed namespace, so ids are stable across machines and runs
const NAMESPACE = Buffer.from('6f1d2c3b4a5948e7a1b2c3d4e5f60718', 'hex');

// the id of the record (type, key): a name-based (version 5) UUID
export function recordId(type, key) {
  const h = crypto.createHash('sha1').update(Buffer.concat([NAMESPACE, Buffer.from(`${type}:${key}`, 'utf8')])).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

// a record as it is stored: known type, a key, only known properties; `data`
// may be an object (stored as JSON); `text` only on types that embed it
export function normalise(record) {
  const r = { ...record };
  if (!TYPES[r.type]) throw new Error(`store: unknown record type "${r.type}" (one of ${Object.keys(TYPES).join(', ')})`);
  if (!r.key) throw new Error(`store: a ${r.type} record needs a key`);
  if (r.data != null && typeof r.data !== 'string') r.data = JSON.stringify(r.data);
  if (r.text != null && !TYPES[r.type].embed) throw new Error(`store: ${r.type} records carry no text (it would be embedded)`);
  for (const k of Object.keys(r)) {
    if (!NAMES.has(k)) throw new Error(`store: unknown property "${k}" on a ${r.type} record`);
    if (r[k] === undefined || r[k] === null) delete r[k];
  }
  return { id: recordId(r.type, r.key), properties: r };
}

const matches = (props, where) => Object.entries(where).every(([k, v]) => v === undefined || props[k] === v);

// the types a search looks in: those whose text is meant to be searched
export const SEARCHABLE = Object.keys(TYPES).filter((t) => TYPES[t].embed);

// words of a text, for keyword scoring
const STOP = new Set('a an and are as at be by for from has have how i in is it its of on or that the this to was what when where which who why with you your'.split(' '));
const words = (s) => String(s ?? '').toLowerCase().match(/[a-z0-9][a-z0-9_.-]*[a-z0-9]|[a-z0-9]/g)?.filter((w) => !STOP.has(w)) ?? [];

// keyword relevance (BM25) of records to a query, for the file stand-in; the
// same idea as Weaviate's keyword half of a hybrid search
export function keywordRank(records, query, limit) {
  const q = [...new Set(words(query))];
  if (!q.length) return [];
  const docs = records.map((r) => ({ r, w: words(`${r.title ?? ''} ${r.text ?? ''}`) }));
  const avg = docs.reduce((a, d) => a + d.w.length, 0) / (docs.length || 1) || 1;
  const df = Object.fromEntries(q.map((t) => [t, docs.filter((d) => d.w.includes(t)).length]));
  const k1 = 1.2;
  const b = 0.75;
  return docs
    .map(({ r, w }) => {
      let score = 0;
      for (const t of q) {
        const tf = w.filter((x) => x === t).length;
        if (!tf) continue;
        const idf = Math.log(1 + (docs.length - df[t] + 0.5) / (df[t] + 0.5));
        score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * w.length) / avg)));
      }
      return { ...r, score };
    })
    .filter((r) => r.score > 0)
    .sort((x, y) => y.score - x.score)
    .slice(0, limit);
}
const checkWhere = (where) => {
  for (const k of Object.keys(where)) if (!FILTERS.includes(k)) throw new Error(`store: cannot filter on "${k}" (only ${FILTERS.join(', ')})`);
};

// ---------------------------------------------------------------- a file stand-in

// The same store on a JSON file: no server, for the tests and dry runs.
export function fileStore(file) {
  const load = () => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')).records ?? {};
    } catch {
      return {};
    }
  };
  let records = load();
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ records }, null, 1) + '\n');
  };
  return {
    describe: `file ${file}`,
    async ensure() {
      if (!fs.existsSync(file)) save();
    },
    async put(list) {
      for (const r of list) {
        const { id, properties } = normalise(r);
        records[id] = properties;
      }
      if (list.length) save();
      return list.length;
    },
    async get(type, key) {
      return records[recordId(type, key)] ?? null;
    },
    async list(where = {}) {
      checkWhere(where);
      return Object.values(records).filter((p) => matches(p, where));
    },
    async count(where = {}) {
      return (await this.list(where)).length;
    },
    // keyword search only: the stand-in has no embeddings
    async search(query, { where = {}, types = SEARCHABLE, limit = 8 } = {}) {
      checkWhere(where);
      const pool = Object.values(records).filter((p) => types.includes(p.type) && matches(p, where));
      return keywordRank(pool, query, limit);
    },
    async remove(ids) {
      let n = 0;
      for (const id of ids) if (delete records[id]) n++;
      if (ids.length) save();
      return n;
    },
    async drop() {
      records = {};
      fs.rmSync(file, { force: true });
    },
    async close() {},
  };
}

// ---------------------------------------------------------------- Weaviate

const BATCH = 100; // records per insert; Weaviate's batch import overwrites an existing id
const MAX_LIST = 10000; // Weaviate's default cap on one query's results

export async function weaviateStore(url, env = process.env) {
  const { default: weaviate, Filters } = await import('@weaviate/node');
  const u = new URL(url);
  const local = u.protocol === 'http:' || ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  const authCredentials = env.WEAVIATE_API_KEY ? new weaviate.ApiKey(env.WEAVIATE_API_KEY) : undefined;
  const client = local
    ? await weaviate.connectToLocal({ host: u.hostname, port: Number(u.port || 8080), grpcPort: Number(env.WEAVIATE_GRPC_PORT || 50051), authCredentials })
    : await weaviate.connectToWeaviateCloud(url, { authCredentials });
  const name = env.WEAVIATE_COLLECTION || 'Memory';
  const vectorizer = env.WEAVIATE_VECTORIZER || (local ? 'none' : 'weaviate');
  if (!['weaviate', 'none'].includes(vectorizer)) throw new Error(`store: WEAVIATE_VECTORIZER must be weaviate or none, not "${vectorizer}"`);
  const col = () => client.collections.use(name);
  const filterOf = (where) => {
    checkWhere(where);
    const parts = Object.entries(where).filter(([, v]) => v !== undefined).map(([k, v]) => col().filter.byProperty(k).equal(v));
    return parts.length === 0 ? undefined : parts.length === 1 ? parts[0] : Filters.and(...parts);
  };
  return {
    describe: `Weaviate ${local ? u.host : u.hostname}, collection ${name}`,
    async ensure() {
      if (await client.collections.exists(name)) return;
      await client.collections.create({
        name,
        description: 'Pipeline memory: typed records (type, key); see pipeline/store.mjs',
        properties: PROPERTIES.map(([n, t]) => ({ name: n, dataType: weaviate.configure.dataType[t] })),
        // only `text` is embedded, and only types with embed carry it
        vectorizers: vectorizer === 'weaviate'
          ? weaviate.configure.vectors.text2VecWeaviate({ name: 'text', sourceProperties: ['text'], vectorizeCollectionName: false })
          : weaviate.configure.vectors.none({ name: 'text' }),
      });
    },
    async put(list) {
      const objects = list.map(normalise);
      for (let i = 0; i < objects.length; i += BATCH) {
        const res = await col().data.insertMany(objects.slice(i, i + BATCH));
        if (res.hasErrors) {
          const first = Object.values(res.errors)[0];
          throw new Error(`store: ${Object.keys(res.errors).length} record(s) not written: ${first?.message ?? JSON.stringify(first)}`);
        }
      }
      return objects.length;
    },
    async get(type, key) {
      const o = await col().query.fetchObjectById(recordId(type, key));
      return o ? o.properties : null;
    },
    async list(where = {}) {
      const res = await col().query.fetchObjects({ filters: filterOf(where), limit: MAX_LIST });
      if (res.objects.length >= MAX_LIST) throw new Error(`store: more than ${MAX_LIST} records match ${JSON.stringify(where)}; narrow the listing`);
      return res.objects.map((o) => o.properties);
    },
    async count(where = {}) {
      const res = await col().aggregate.overAll({ filters: filterOf(where) });
      return res.totalCount;
    },
    // hybrid search (keywords and meaning) when the text is embedded, keywords
    // alone otherwise; filters apply before the ranking
    async search(query, { where = {}, types = SEARCHABLE, limit = 8 } = {}) {
      const byType = col().filter.byProperty('type').containsAny(types);
      const f = filterOf(where);
      const filters = f ? Filters.and(f, byType) : byType;
      const opts = { filters, limit, queryProperties: ['title', 'text'], returnMetadata: ['score'] };
      const res = vectorizer === 'weaviate' ? await col().query.hybrid(query, opts) : await col().query.bm25(query, opts);
      return res.objects.map((o) => ({ ...o.properties, score: o.metadata?.score ?? 0 }));
    },
    async remove(ids) {
      if (!ids.length) return 0;
      const res = await col().data.deleteMany(col().filter.byId().containsAny(ids));
      return res.successful ?? ids.length;
    },
    async drop() {
      await client.collections.delete(name);
    },
    async close() {
      await client.close();
    },
  };
}

// the store WEAVIATE_URL names, or null when none is configured
export async function openStore(env = process.env) {
  let url = String(env.WEAVIATE_URL ?? '').trim();
  if (!url) return null;
  if (url.startsWith('file:')) return fileStore(path.resolve(url.slice(5)));
  // the Weaviate Cloud console shows the cluster's host without a scheme
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?\/?$/i.test(url)) url = `https://${url}`;
  if (!/^https?:\/\//.test(url)) throw new Error('store: WEAVIATE_URL must be a cluster host, https://..., http://... or file:<path>');
  return weaviateStore(url, env);
}
