// Hook mode and install, run as real processes. No database: the hooks must fail quietly without one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTermFrequencies } from '../src/recall.js';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'quietmem.js');
const prompt = JSON.stringify({ prompt: 'What did we decide about the zorvantil migration and the staging importer last week?',
  session_id: 's1', cwd: '/tmp/x', hook_event_name: 'UserPromptSubmit' });

function run(args, { input = '', env = {} } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], { input, encoding: 'utf8', timeout: 20000,
    env: { ...process.env, QUIETMEM_DATABASE_URL: '', ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function tempConfig(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'qm-hook-'));
  const dataDir = join(dir, 'data');
  const file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify({
    dataDir, database: { url: 'postgres://nobody@127.0.0.1:1/none' }, embedder: { url: 'http://127.0.0.1:1' },
    recall: { budgetMs: 800, entities: ['zorvantil'] }, ...extra }));
  return { dir, dataDir, file };
}

test('hook: a broken config exits 0 and prints nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qm-hook-'));
  const file = join(dir, 'config.json');
  writeFileSync(file, '{ not json');
  for (const args of [['recall', '--hook', 'claude-code'], ['index', '--hook', 'claude-code']]) {
    const r = run([...args, '--config', file], { input: prompt });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, '');
    assert.equal(r.err, '');
  }
});

test('outside hook mode a broken config is a clear error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qm-hook-'));
  const file = join(dir, 'config.json');
  writeFileSync(file, '{ not json');
  const r = run(['stats', '--config', file]);
  assert.equal(r.code, 1);
  assert.match(r.err, /cannot read the config/);
});

test('hook: a bad project rule, a truncated tf file and no database still exit 0 silently', () => {
  const { dataDir, file } = tempConfig({ projects: { rules: [{ match: '([unclosed', label: 'x' }] } });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'term-frequencies.json'), '{"chunks": 10, "df": {"mig');
  const r = run(['recall', '--hook', 'claude-code', '--config', file], { input: prompt });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, '');
  assert.equal(r.err, '');
});

test('hook: unknown adapter and empty stdin exit 0 silently', () => {
  const { file } = tempConfig();
  for (const [args, input] of [[['recall', '--hook', 'nope'], prompt], [['recall', '--hook', 'claude-code'], ''], [['index', '--hook', 'nope'], '{}']]) {
    const r = run([...args, '--config', file], { input });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.err, '');
  }
});

test('loadTermFrequencies: a half-written file reads as missing', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'qm-tf-'));
  writeFileSync(join(dataDir, 'term-frequencies.json'), '{"chunks": 1');
  assert.equal(loadTermFrequencies({ dataDir }), null);
});

test('install --write: every run keeps its own backup; invalid settings are refused untouched', () => {
  const home = mkdtempSync(join(tmpdir(), 'qm-home-'));
  const env = { HOME: home, USERPROFILE: home };
  const p = join(home, '.claude', 'settings.json');
  mkdirSync(dirname(p), { recursive: true });
  const original = JSON.stringify({ theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] } });
  writeFileSync(p, original);

  assert.equal(run(['install', 'claude-code', '--write'], { env }).code, 0);
  assert.equal(run(['install', 'claude-code', '--write'], { env }).code, 0);
  const after = JSON.parse(readFileSync(p, 'utf8'));
  assert.equal(after.theme, 'dark');
  assert.equal(after.hooks.UserPromptSubmit.length, 1, 'no duplicate hooks after two runs');
  assert.equal(after.hooks.Stop.length, 2, 'the user\'s own Stop hook is kept');
  const baks = readdirSync(dirname(p)).filter(f => f.startsWith('settings.json.bak-quietmem')).sort();
  assert.ok(baks.length >= 1);
  assert.equal(readFileSync(join(dirname(p), baks[0]), 'utf8'), original, 'the first backup is the untouched original');
  assert.ok(!readdirSync(dirname(p)).some(f => f.includes('.tmp-')), 'no temp file left behind');

  writeFileSync(p, '{ broken');
  const r = run(['install', 'claude-code', '--write'], { env });
  assert.equal(r.code, 1);
  assert.match(r.err, /not valid JSON/);
  assert.equal(readFileSync(p, 'utf8'), '{ broken');
});
