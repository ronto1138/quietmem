// distill() with a fake command (a node script that prints JSON) and a stub database: no model, no Postgres.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { distill, runCommand } from '../src/distill.js';
import { DEFAULTS, merge } from '../src/config.js';

const TODAY = new Date().toISOString().slice(0, 10);   // recent: older pending proposals would be expired first
const dir = mkdtempSync(join(tmpdir(), 'qm-distill-'));
const script = join(dir, 'fake-model.mjs');
// mode: ok | junk | fail. In "ok" it reports what it saw (env, stdin size) inside the proposal body.
writeFileSync(script, `
import { readFileSync } from 'node:fs';
const input = readFileSync(0, 'utf8');
const mode = process.argv[2];
if (mode === 'fail') { console.error('boom'); process.exit(3); }
if (mode === 'junk') { console.log('this is not json'); process.exit(0); }
console.log(JSON.stringify({ proposals: [{ type: 'project', name: 'Fake', file: 'fake', action: 'new',
  description: 'a fake proposal', evidence: 'none',
  body: 'saw key=' + (process.env.FAKE_API_KEY ? 'yes' : 'no') + ' disable=' + process.env.QUIETMEM_DISABLE + ' input=' + (input.includes('Conversation on') ? 'conversation' : 'nothing') }] }));
`);

const stubDb = project => ({ async query(sql) {
  if (/SET statement_timeout/.test(sql)) return { rows: [] };
  if (/GROUP BY 1/.test(sql)) return { rows: [{ project, chunks: 3, chars: 5000 }] };
  return { rows: [{ h: '10:00', content: 'we talked about the importer' }, { h: '10:05', content: 'and decided to retry' }] };
} });

function cfgFor(mode, extra = {}) {
  const outDir = mkdtempSync(join(tmpdir(), 'qm-distill-out-'));
  return { outDir, cfg: merge(DEFAULTS, { distill: { command: [process.execPath, script, mode], scrubEnv: ['FAKE_API_KEY'],
    outDir, minChars: 10, contextFiles: [], timeoutMs: 20000, ...extra } }) };
}

test('distill: the command gets the prompt on stdin, a scrubbed environment, and its JSON becomes a proposals file', async () => {
  process.env.FAKE_API_KEY = 'present';
  try {
    const { outDir, cfg } = cfgFor('ok');
    const logs = [], lines = [];
    const n = await distill(stubDb('acme'), cfg, { day: TODAY, log: r => logs.push(r), print: l => lines.push(l) });
    assert.equal(n, 1);
    const text = readFileSync(join(outDir, `${TODAY}-acme.md`), 'utf8');
    assert.match(text, /saw key=no disable=1 input=conversation/);
    assert.match(text, /\*\*Decision:\*\* pending/);
    assert.match(lines[0], /^acme: 1 proposals/);
    // Running again does not redo a project that already has its file.
    assert.equal(await distill(stubDb('acme'), cfg, { day: TODAY, log: r => logs.push(r), print: () => {} }), 0);
    assert.ok(logs.some(l => l.reason === 'exists'));
  } finally { delete process.env.FAKE_API_KEY; }
});

test('distill: a project label that is not a safe file name still lands inside outDir', async () => {
  const { outDir, cfg } = cfgFor('ok');
  await distill(stubDb('../../evil:x'), cfg, { day: TODAY, print: () => {} });
  const files = readdirSync(outDir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^\d{4}-\d\d-\d\d-[\w.-]+\.md$/);
  assert.ok(!existsSync(join(outDir, '..', 'evil:x.md')));
});

test('distill: invalid JSON keeps the raw output; a failing command is logged and writes nothing', async () => {
  let { outDir, cfg } = cfgFor('junk');
  let logs = [];
  await distill(stubDb('acme'), cfg, { day: TODAY, log: r => logs.push(r), print: () => {} });
  assert.deepEqual(readdirSync(outDir), [`${TODAY}-acme.raw.txt`]);
  assert.equal(logs.at(-1).reason, 'invalid_json');
  ({ outDir, cfg } = cfgFor('fail')); logs = [];
  assert.equal(await distill(stubDb('acme'), cfg, { day: TODAY, log: r => logs.push(r), print: () => {} }), 0);
  assert.deepEqual(readdirSync(outDir), []);
  assert.equal(logs.at(-1).reason, 'command_error');
  assert.equal(logs.at(-1).status, 3);
});

test('runCommand: shell:true quotes the words into one command line (no args array, DEP0190)', () => {
  const opts = { input: 'hi', env: process.env, cwd: dir, timeoutMs: 20000 };
  const echo = join(dir, 'echo stdin.mjs');   // a space on purpose
  writeFileSync(echo, `import { readFileSync } from 'node:fs'; process.stdout.write(process.argv[2] + ':' + readFileSync(0, 'utf8'));`);
  for (const shell of [false, true]) {
    const r = runCommand([process.execPath, echo, 'two words'], { ...opts, shell });
    assert.equal(r.status, 0, `shell=${shell}: ${r.stderr}`);
    assert.equal(r.stdout, 'two words:hi');
  }
});
