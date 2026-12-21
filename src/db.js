// Database access. `pg` is imported lazily so commands that never touch the database stay fast.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

export async function connect(cfg, { timeoutMs = 5000, statementTimeoutMs } = {}) {
  const { default: pg } = await import('pg');
  const db = new pg.Client({
    connectionString: cfg.database.url,
    connectionTimeoutMillis: timeoutMs,
    ...(statementTimeoutMs ? { statement_timeout: statementTimeoutMs } : {}),
  });
  await db.connect();
  return db;
}

// hasDense never changes within a connection except by `quietmem init` on another one, so ask once per
// connection. A "yes" also holds for the process (the column is never dropped), which spares the MCP server,
// which opens a connection per call, the query.
const denseByConnection = new WeakMap(), denseDatabases = new Set();
const dbKey = db => db.database ? `${db.host}:${db.port}/${db.database}` : null;

/** Does chunks have the 0.4.0 `dense` column? (A database created before needs `quietmem init`.) */
export async function hasDense(db) {
  const key = dbKey(db);
  if (key && denseDatabases.has(key)) return true;
  if (!denseByConnection.has(db)) {
    denseByConnection.set(db, db.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'chunks' AND column_name = 'dense'`)
      .then(r => r.rows.length > 0, e => { denseByConnection.delete(db); throw e; }));
  }
  const yes = await denseByConnection.get(db);
  if (yes && key) denseDatabases.add(key);
  return yes;
}

/**
 * Load what recall reads into Postgres' memory (`pg_prewarm`; the bundled docker-compose enables it). Cold,
 * the vector index alone cost ~90 ms a query on a 60k corpus and pushed recall over its budget. Pages already
 * in memory are not read again, so it is cheap to repeat. Each relation on its own: without the extension, or
 * without rights on a relation, the others still load. Returns the blocks loaded.
 * The table's TOAST too: embeddings (3 KB at 768 dims) and long contents live there, and a hybrid search reads
 * the embedding of every text candidate. Left out, a new question read 135–350 TOAST pages from disk and took
 * 0.5–1.7 s on a 60k corpus; with it, 22–165 ms.
 */
export async function prewarm(db) {
  let blocks = 0;
  const toast = `(SELECT reltoastrelid FROM pg_class WHERE oid = 'chunks'::regclass)`;
  for (const rel of ['chunks_embedding_idx', 'chunks_fts_idx', 'chunks_dense_idx', 'chunks_pkey', 'chunks']) {
    try { blocks += Number((await db.query('SELECT pg_prewarm($1::regclass) n', [rel])).rows[0].n); } catch {}
  }
  for (const sql of [`SELECT pg_prewarm(${toast}::regclass) n`,
    `SELECT pg_prewarm(indexrelid::regclass) n FROM pg_index WHERE indrelid = ${toast}`]) {
    try { for (const r of (await db.query(sql)).rows) blocks += Number(r.n); } catch {}
  }
  return blocks;
}

// Per-connection search settings for the configured vector index.
export const searchSettings = cfg => cfg.database.index === 'ivfflat'
  ? `SET ivfflat.probes = ${Number(cfg.database.probes) | 0}`
  : `SET hnsw.ef_search = ${Number(cfg.database.efSearch) | 0}`;

export function schemaSql(cfg) {
  const dims = Number(cfg.embedder.dimensions) | 0;
  if (!dims) throw new Error('embedder.dimensions must be a positive integer');
  const index = cfg.database.index === 'ivfflat'
    ? 'USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100)'
    : 'USING hnsw (embedding vector_cosine_ops)';
  return readFileSync(join(HERE, '..', 'sql', 'schema.sql'), 'utf8')
    .replaceAll('{{DIMENSIONS}}', String(dims))
    .replaceAll('{{VECTOR_INDEX}}', index);
}

// Text-search expression shared by the index (schema.sql) and the lexical query. Must match exactly,
// or Postgres will not use the GIN index.
const FROM = 'áéíóúüñàèìòùâêîôûç', TO = 'aeiouunaeiouaeiouc';
export const FTS = `to_tsvector('simple', translate(lower(content), '${FROM}', '${TO}'))`;
// The same folding in JS, for a lowercased word: what the index holds for it ("łukasz", "straße", "иван").
export const ftsForm = w => Array.from(w, c => { const i = FROM.indexOf(c); return i < 0 ? c : TO[i]; }).join('');
