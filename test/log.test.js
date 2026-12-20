// Logs: lock between processes, rotation, stale locks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, mkdirSync, utimesSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appendLine, readLog, makeLog } from '../src/log.js';

const LOG = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'log.js')).href;
const parseAll = text => text.split('\n').filter(Boolean).map(l => JSON.parse(l));

test('log: rotates past maxBytes, keeps one previous file, readLog reads both in order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qm-log-'));
  const log = makeLog({ dataDir: dir, log: { maxBytes: 2000 } }, 'recall');
  for (let i = 0; i < 100; i++) log({ i, reason: 'no_match' });
  const file = join(dir, 'recall.log.jsonl');
  assert.ok(existsSync(`${file}.1`), 'rotated');
  assert.ok(statSync(file).size < 2000 + 200);
  const all = parseAll(readLog(file));
  assert.equal(all.at(-1).i, 99, 'the last line written is the last line read');
  for (let k = 1; k < all.length; k++) assert.equal(all[k].i, all[k - 1].i + 1, 'no gap inside the kept files');
  assert.ok(!readdirSync(dir).some(f => f.endsWith('.lock')));
});

test('log: maxBytes 0 never rotates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qm-log-'));
  const log = makeLog({ dataDir: dir, log: { maxBytes: 0 } }, 'index');
  for (let i = 0; i < 50; i++) log({ i });
  assert.ok(!existsSync(join(dir, 'index.log.jsonl.1')));
  assert.equal(parseAll(readFileSync(join(dir, 'index.log.jsonl'), 'utf8')).length, 50);
});

test('log: a stale lock left by a dead process is cleared', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qm-log-'));
  const file = join(dir, 'x.log.jsonl');
  mkdirSync(`${file}.lock`);
  const old = new Date(Date.now() - 60_000);
  utimesSync(`${file}.lock`, old, old);
  assert.equal(appendLine(file, '{"ok":1}\n'), true);
  assert.deepEqual(parseAll(readFileSync(file, 'utf8')), [{ ok: 1 }]);
});

test('log: a fresh lock held by someone else drops the line instead of writing without it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qm-log-'));
  const file = join(dir, 'x.log.jsonl');
  mkdirSync(`${file}.lock`);
  assert.equal(appendLine(file, '{"ok":1}\n'), false);
  assert.ok(!existsSync(file));
});

test('log: 8 processes writing at once never interleave lines', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qm-log-'));
  const N = 8, LINES = 150, pad = 'x'.repeat(3000);   // long lines make interleaving likely without the lock
  const code = `const { makeLog } = await import(${JSON.stringify(LOG)});
    const log = makeLog({ dataDir: ${JSON.stringify(dir)}, log: { maxBytes: 0 } }, 'recall');
    for (let i = 0; i < ${LINES}; i++) log({ p: process.pid, i, pad: '${pad}' });`;
  await Promise.all(Array.from({ length: N }, () => new Promise((res, rej) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' });
    c.on('exit', k => k === 0 ? res() : rej(new Error(`child exited ${k}`)));
  })));
  const lines = readFileSync(join(dir, 'recall.log.jsonl'), 'utf8').split('\n').filter(Boolean);
  for (const l of lines) assert.doesNotThrow(() => JSON.parse(l), 'every line is whole JSON');
  assert.ok(lines.length >= N * LINES * 0.9, `most lines kept (${lines.length} of ${N * LINES})`);
  assert.ok(!readdirSync(dir).some(f => f.endsWith('.lock')));
});
