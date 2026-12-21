// Helpers shared by the command modules.

import { readFileSync, writeFileSync, renameSync } from 'node:fs';

/** Connect, run fn(db), always close. */
export async function withDb(cfg, fn, opts) {
  const { connect } = await import('../db.js');
  const db = await connect(cfg, opts);
  try { return await fn(db); } finally { await db.end().catch(() => {}); }
}

// Write to a temp file and rename over the target: readers see the old file or the new one, never half.
export function writeAtomic(path, data) {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

// Node reports a refused connection to both ::1 and 127.0.0.1 as an AggregateError with an empty message.
export const errMsg = e => e?.message || e?.errors?.map(x => x.message).filter(Boolean).join('; ') || e?.code || String(e);

// One-line advice for the errors people hit first.
export function hint(e) {
  const m = errMsg(e) + ' ' + (e?.code || '') + ' ' + (e?.errors?.map(x => x.code).join(' ') || '');
  if (/password authentication failed|28P01/.test(m)) return 'the database rejected the login: QUIETMEM_DATABASE_URL must carry the same QUIETMEM_DB_PASSWORD the database was created with';
  if (/ECONNREFUSED/.test(m)) return 'nothing is listening there: is the database running? (docker compose up -d in the quietmem folder)';
  if (/relation "(chunks|index_state)" does not exist|42P01/.test(m)) return 'no schema yet: run `quietmem init` (or `quietmem setup`)';
  if (/type "vector" does not exist|extension "vector"/.test(m)) return 'this Postgres lacks pgvector: use the pgvector/pgvector image from docker-compose.yml';
  return null;
}

export const readStdin = () => { try { return JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return null; } };
