// Append-only JSONL logs in dataDir. Never log prompt text or fragment content: only counts and timings.
//
// Concurrent hooks write to the same files. appendFileSync is not atomic across processes on regular files
// (PIPE_BUF covers pipes, not files; Windows and network drives guarantee less): with 8–12 processes writing
// at once, lines were seen interleaved. So every write takes a lock first. The lock is a directory, because
// mkdir is atomic on Windows, Linux, macOS and network drives. A line that cannot get the lock in ~200 ms is
// dropped: a lost log line is better than a corrupt log, and a hook must never wait long.
//
// Logs rotate: past `log.maxBytes` (5 MB) the file becomes <name>.log.jsonl.1 (one previous file is kept), so a
// hook that runs on every prompt for months does not make `stats` and `doctor` slow.

import { appendFileSync, mkdirSync, rmdirSync, statSync, renameSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_LOG_BYTES = 5 * 1024 * 1024;
const STALE_MS = 5000;   // a lock older than this was left by a process that died

const SLEEP = new Int32Array(new SharedArrayBuffer(4));
const nap = ms => Atomics.wait(SLEEP, 0, 0, ms);

function acquire(lock, tries = 40, waitMs = 5) {
  for (let i = 0; i < tries; i++) {
    try { mkdirSync(lock); return true; }
    catch (e) {
      if (e.code !== 'EEXIST') return false;
      try { if (Date.now() - statSync(lock).mtimeMs > STALE_MS) rmdirSync(lock); } catch {}
      nap(waitMs + Math.floor(Math.random() * waitMs));   // jitter, so waiting processes do not retry in step
    }
  }
  return false;
}

/** Append one line under the lock, rotating first if the file is too big. Returns false if the line was dropped. */
export function appendLine(file, line, { maxBytes = MAX_LOG_BYTES } = {}) {
  const lock = `${file}.lock`;
  if (!acquire(lock)) return false;
  try {
    if (maxBytes > 0) { try { if (statSync(file).size >= maxBytes) renameSync(file, `${file}.1`); } catch {} }
    appendFileSync(file, line);
    return true;
  } finally { try { rmdirSync(lock); } catch {} }
}

/** The whole log: the previous rotation first, then the current file. */
export function readLog(file) {
  return [`${file}.1`, file].filter(f => existsSync(f)).map(f => readFileSync(f, 'utf8')).join('');
}

export const logFile = (cfg, name) => join(cfg.dataDir, `${name}.log.jsonl`);

export function makeLog(cfg, name, t0 = performance.now()) {
  const file = logFile(cfg, name);
  const maxBytes = Number(cfg.log?.maxBytes ?? MAX_LOG_BYTES);
  return rec => {
    try {
      mkdirSync(cfg.dataDir, { recursive: true });
      appendLine(file, JSON.stringify({ ts: new Date().toISOString(), ms: Math.round(performance.now() - t0), ...rec }) + '\n', { maxBytes });
    } catch {}
  };
}
