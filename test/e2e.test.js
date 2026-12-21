// End to end against a real Postgres + pgvector, with a fake embedder (no Ollama needed).
//
//   QUIETMEM_TEST_DATABASE_URL=postgresql://... npm test
//
// WARNING: the test drops and recreates the quietmem tables in that database. Point it at a throwaway one
// (CI uses a service container). Without the variable, the test is skipped.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { createHash } from 'node:crypto';

const URL_ = process.env.QUIETMEM_TEST_DATABASE_URL;
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'quietmem.js');
const DIMS = 64;

// Bag-of-words embedder that speaks the Ollama API: texts that share words (or CJK characters) are close.
function embed(text) {
  const v = new Array(DIMS).fill(0);
  for (const w of String(text).toLowerCase().replace(/^search_(query|document): /, '').match(/\p{sc=Han}|[\p{L}\p{N}]{3,}/gu) || []) {
    v[createHash('md5').update(w).digest()[0] % DIMS] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map(x => x / n);
}

function startEmbedder() {
  const server = http.createServer((req, res) => {
    let s = ''; req.on('data', d => s += d);
    req.on('end', () => {
      const { input } = JSON.parse(s);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ embeddings: (Array.isArray(input) ? input : [input]).map(embed) }));
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

const session = (cwd, lines) => lines.map(([role, content], i) =>
  JSON.stringify({ role, content, ts: `2026-11-1${i}T10:00:00Z`, cwd })).join('\n') + '\n';

test('e2e: index, exclusion, private projects, recall, forget, stats', { skip: !URL_ && 'set QUIETMEM_TEST_DATABASE_URL' }, async () => {
  const emb = await startEmbedder();
  try {
    const dir = mkdtempSync(join(tmpdir(), 'quietmem-e2e-'));
    const src = join(dir, 'sessions'); mkdirSync(src);
    writeFileSync(join(src, 's-acme.jsonl'), session('/work/acme', [
      ['user', 'For the zorvantil importer in acme we need retries with exponential backoff, what do you suggest for the queue?'],
      ['assistant', 'Decision for acme: zorvantil importer retries five times with exponential backoff and a dead letter queue after that.'],
    ]));
    writeFileSync(join(src, 's-client.jsonl'), session('/work/client-x', [
      ['user', 'Client X confidential: the zorvantil retries contract pays per retry and the backoff must stay hidden from them.'],
      ['assistant', 'Understood, client X zorvantil retries stay confidential, backoff details only in the private repository.'],
    ]));
    // A scheduled watcher: the same prompt and answer arrive again and again, each run indexed on its own.
    const tick = day => ['user', 'assistant'].map(role => JSON.stringify({ role, ts: `2026-11-2${day}T10:00:00Z`, cwd: '/work/acme',
      content: role === 'user' ? 'Scheduled watcher run: check the acme incident queue and report anything new since the previous run, in one line.'
        : 'Watcher report for acme: the incident queue has nothing new since the previous run; checking again at the next interval.' })).join('\n') + '\n';
    writeFileSync(join(src, 's-watch.jsonl'), tick(1));
    writeFileSync(join(src, 's-secret.jsonl'), session('/work/secret-proj', [
      ['user', 'This secret project must never be indexed: zorvantil retries backoff details for the secret project only.'],
      ['assistant', 'Agreed, nothing from the secret project about zorvantil retries should ever be stored anywhere at all.'],
    ]));
    writeFileSync(join(src, 's-intl.jsonl'), session('/work/intl', [
      ['user', 'Решение по миграции: Квартальский импорт переносим на очередь с повторами, ответственный Иван Петров.'],
      ['assistant', '关于数据迁移：王伟负责夸塔尔导入任务，失败后重试五次，然后进入死信队列。'],
    ]));
    const cfgFile = join(dir, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({
      dataDir: join(dir, 'data'),
      embedder: { provider: 'ollama', url: `http://127.0.0.1:${emb.address().port}`, dimensions: DIMS },
      index: { sources: [{ adapter: 'jsonl', dir: src }], exclude: ['secret-proj'] },
      recall: { private: ['client-x'], entities: ['王伟'], lowSimilarity: 0.1, budgetMs: 30000 },   // generous: slow CI disks, not latency, are being tested
    }));
    const env = { ...process.env, QUIETMEM_DATABASE_URL: URL_ };
    delete env.QUIETMEM_DISABLE;
    // Async on purpose: the fake embedder runs in this process, so a blocking spawn would deadlock.
    const q = (args, input = '') => new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [BIN, '--config', cfgFile, ...args], { env });
      let out = '', err = '';
      p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
      const timer = setTimeout(() => p.kill(), 60000);
      p.on('close', code => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`quietmem ${args.join(' ')} exited ${code}:\n${out}\n${err}`)); });
      p.stdin.end(input);
    });
    const psql = async sql => {
      const { default: pg } = await import('pg');
      const c = new pg.Client({ connectionString: URL_ }); await c.connect();
      try { return (await c.query(sql)).rows; } finally { await c.end(); }
    };

    await psql('DROP TABLE IF EXISTS chunks, index_state');
    await q(['init']);
    assert.match(await q(['index', '--sweep']), /0 errors/);
    const byProject = Object.fromEntries((await psql('SELECT project, count(*)::int n FROM chunks GROUP BY 1')).map(r => [r.project, r.n]));
    assert.ok(byProject.acme > 0 && byProject['client-x'] > 0, JSON.stringify(byProject));
    assert.equal(byProject['secret-proj'], undefined, 'excluded project was indexed');
    const [ex] = await psql(`SELECT excluded FROM index_state WHERE session_id = 's-secret'`);
    assert.equal(ex.excluded, true);
    assert.match(await q(['index', '--sweep']), /0 transcripts with news/);               // nothing re-read
    for (const day of [2, 3]) { appendFileSync(join(src, 's-watch.jsonl'), tick(day)); await q(['index', '--sweep']); }
    const [w] = await psql(`SELECT count(*)::int n, count(DISTINCT content)::int u FROM chunks WHERE session_id = 's-watch'`);
    assert.ok(w.n > 0 && w.n === w.u, `repeated watcher runs were stored more than once: ${JSON.stringify(w)}`);

    assert.match(await q(['tf']), /projects=3/);
    const ask = (cwd, session_id = 'now') => q(['recall', '--hook', 'jsonl'],
      JSON.stringify({ prompt: 'what did we decide about the zorvantil retries and the backoff?', session_id, cwd }));
    const fromAcme = await ask('/work/acme');
    const logTail = () => readFileSync(join(dir, 'data', 'recall.log.jsonl'), 'utf8').trim().split('\n').slice(-3).join('\n');
    assert.match(fromAcme, /acme/, logTail());
    assert.doesNotMatch(fromAcme, /client X|confidential/i, 'private project leaked into another project');
    const fromClient = await ask('/work/client-x');
    assert.match(fromClient, /confidential/i, logTail());                                    // visible in its own project
    assert.doesNotMatch(await ask(null), /confidential/i);                                    // unknown project: hidden

    const found = await q(['search', 'zorvantil', '--limit', '2']);                          // plain search, both lanes
    assert.match(found, /zorvantil/i);
    assert.doesNotMatch(found, /secret project/i, 'excluded project is searchable');
    // Other scripts: a Cyrillic name through the full-text index, a Chinese one through the substring lane.
    assert.match(await q(['search', 'Квартальский', '--limit', '1']), /Квартальский/);
    assert.match(await q(['search', '夸塔尔', '--limit', '1']), /夸塔尔/);
    const zh = await q(['recall', '--hook', 'jsonl'], JSON.stringify({ prompt: '王伟的夸塔尔导入任务我们最后怎么决定的？', session_id: 'now', cwd: '/work/intl' }));
    assert.match(zh, /王伟/, logTail());
    // A database from before 0.4.0 (no dense column): indexing and CJK search keep working, init + tf fill it.
    await psql('ALTER TABLE chunks DROP COLUMN dense');
    const before = (await psql(`SELECT count(*)::int n FROM chunks WHERE project = 'intl'`))[0].n;
    appendFileSync(join(src, 's-intl.jsonl'), session('/work/intl', [
      ['user', '补充说明：夸塔尔导入任务的重试次数从五次改为三次，王伟已经在周会上确认了这个变更，死信队列的告警阈值也一起调整为每小时二十条，下周一开始生效。'],
      ['assistant', '明白：夸塔尔导入任务现在重试三次，王伟已确认；死信队列告警阈值改为每小时二十条，从下周一开始执行，我会更新相关文档。'],
    ]));
    assert.match(await q(['index', '--sweep']), /0 errors/);
    assert.ok((await psql(`SELECT count(*)::int n FROM chunks WHERE project = 'intl'`))[0].n > before, 'indexing without the dense column stored nothing');
    assert.match(await q(['search', '夸塔尔', '--limit', '3']), /夸塔尔/);
    await q(['init']);
    assert.match(await q(['tf']), /dense words added to [1-9]\d* chunks/);
    assert.ok((await psql('SELECT count(*)::int n FROM chunks WHERE dense IS NOT NULL'))[0].n >= 2);
    assert.doesNotMatch(await q(['tf']), /dense words added/);                                 // only once
    assert.match(await q(['forget', '--project', 'acme']), /would delete \d+ chunks/);       // dry run by default
    assert.ok((await psql(`SELECT count(*)::int n FROM chunks WHERE project = 'acme'`))[0].n > 0);
    await q(['forget', '--project', 'acme', '--yes']);
    assert.equal((await psql(`SELECT count(*)::int n FROM chunks WHERE project = 'acme'`))[0].n, 0);
    assert.match(await q(['index', '--sweep']), /0 transcripts with news/);               // forgotten stays forgotten

    assert.ok(existsSync(join(dir, 'data', 'recall.log.jsonl')));
    const stats = JSON.parse(await q(['stats', '--json']));
    assert.equal(stats.total, 4);
    assert.ok(stats.injected >= 3);
    assert.doesNotMatch(readFileSync(join(dir, 'data', 'recall.log.jsonl'), 'utf8'), /zorvantil/, 'log must not hold prompt text');
  } finally { emb.close(); }
});

test('e2e: MCP tools (get_context, save_memory, search_memory) and claude-ai import', { skip: !URL_ && 'set QUIETMEM_TEST_DATABASE_URL' }, async () => {
  const emb = await startEmbedder();
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  let client;
  try {
    const dir = mkdtempSync(join(tmpdir(), 'quietmem-mcp-'));
    writeFileSync(join(dir, 'GLOBAL.md'), 'Standing note: the user writes essays and ships on weekdays only.');
    const cfgFile = join(dir, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({
      dataDir: join(dir, 'data'),
      embedder: { provider: 'ollama', url: `http://127.0.0.1:${emb.address().port}`, dimensions: DIMS },
      index: { sources: [{ adapter: 'jsonl', dir: join(dir, 'none') }] },
      context: { files: [join(dir, 'GLOBAL.md')], timezone: 'UTC' },
      recall: { lowSimilarity: 0.1, budgetMs: 30000 },
    }));
    const env = { ...process.env, QUIETMEM_DATABASE_URL: URL_, QUIETMEM_PROJECT: 'essays' };
    delete env.QUIETMEM_DISABLE;
    const psql = async sql => {
      const { default: pg } = await import('pg');
      const c = new pg.Client({ connectionString: URL_ }); await c.connect();
      try { return (await c.query(sql)).rows; } finally { await c.end(); }
    };
    const run = args => new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [BIN, '--config', cfgFile, ...args], { env });
      let out = '', err = '';
      p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
      p.on('close', code => code === 0 ? resolve(out) : reject(new Error(`exited ${code}: ${out}\n${err}`)));
      p.stdin.end();
    });
    await psql('DROP TABLE IF EXISTS chunks, index_state');
    await run(['init']);

    client = new Client({ name: 'e2e', version: '0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, '--config', cfgFile, 'mcp'], env }));
    assert.match(client.getInstructions() || '', /get_context/);
    const names = (await client.listTools()).tools.map(t => t.name).sort();
    assert.deepEqual(names, ['get_context', 'recall_memory', 'save_memory', 'search_memory']);
    const call = async (name, args) => (await client.callTool({ name, arguments: args })).content[0].text;

    const ctx = await call('get_context', {});
    assert.match(ctx, /Today is .*Project: essays\./);
    assert.match(ctx, /ships on weekdays only/);
    assert.match(await call('save_memory', { summary: 'Decided the quillmark essay keeps the river chapter and drops the epilogue entirely.' }), /Saved to essays \([1-9]\d* new chunks\)/);
    const [n] = await psql(`SELECT count(*)::int n FROM chunks WHERE project = 'essays'`);
    assert.equal(n.n, 1);
    assert.match(await call('search_memory', { query: 'quillmark essay river chapter epilogue' }), /quillmark/);

    // claude.ai export: imported, indexed, searchable; a second import of the same file changes nothing.
    const exp = join(dir, 'export'); mkdirSync(exp);
    writeFileSync(join(exp, 'conversations.json'), JSON.stringify([{ uuid: 'u1', created_at: '2026-11-25T10:00:00Z', chat_messages: [
      { sender: 'human', text: 'Talking in the desktop app about the brindlewick novel outline and its three timelines today.', created_at: '2026-11-25T10:00:00Z' },
      { sender: 'assistant', text: 'For the brindlewick novel, keep the three timelines and reveal the second one in chapter four.', created_at: '2026-11-25T10:00:09Z' },
    ] }]));
    assert.match(await run(['import', 'claude-ai', exp]), /1 new, 0 grown, 0 rewritten.*[1-9]\d* new chunks, 0 errors/);
    assert.match(await run(['import', 'claude-ai', exp]), /1 unchanged.* 0 new chunks/);
    assert.match(await call('search_memory', { query: 'brindlewick novel timelines chapter four' }), /claude-ai[\s\S]*brindlewick/);
    assert.match(await run(['index', '--sweep']), /0 transcripts with news/);         // notes and imports already indexed
  } finally { await client?.close().catch(() => {}); emb.close(); }
});

test('e2e: a crash while embedding stores no duplicates and loses nothing on the next run', { skip: !URL_ && 'set QUIETMEM_TEST_DATABASE_URL' }, async () => {
  const { default: pg } = await import('pg');
  const { DEFAULTS, merge } = await import('../src/config.js');
  const { indexFile } = await import('../src/indexer.js');
  const { schemaSql } = await import('../src/db.js');
  const jsonl = (await import('../src/adapters/jsonl.js')).default;
  const dir = mkdtempSync(join(tmpdir(), 'quietmem-crash-'));
  const cfg = merge(DEFAULTS, { dataDir: dir, database: { url: URL_ }, embedder: { dimensions: DIMS }, index: { batch: 2 } });
  // One long message (split into several chunks with the same timestamp) plus a short one.
  const word = i => 'w' + i.toString(26).replace(/\d/g, d => 'qrstuvwxyz'[d]).replace(/[a-p]/g, c => String.fromCharCode(c.charCodeAt(0) + 17));
  const long = Array.from({ length: 700 }, (_, i) => word(i)).join(' ');
  const file = join(dir, 's-crash.jsonl');
  writeFileSync(file, session('/work/crash', [['user', long], ['assistant', 'Short follow-up about the crash scenario, long enough to be a chunk of its own after the big message.']]));

  const db = new pg.Client({ connectionString: URL_ }); await db.connect();
  try {
    await db.query('DROP TABLE IF EXISTS chunks, index_state');
    await db.query(schemaSql(cfg));
    let calls = 0, openTx = 0;
    const flaky = { documents: async texts => {
      if (++calls === 2) throw new Error('embedder went away');
      openTx += Number((await db.query(`SELECT count(*) n FROM pg_stat_activity WHERE state = 'idle in transaction' AND pid = pg_backend_pid()`)).rows[0].n);
      return texts.map(embed);
    } };
    await assert.rejects(indexFile(db, cfg, flaky, jsonl, file), /embedder went away/);
    const [mid] = (await db.query(`SELECT count(*)::int n FROM chunks WHERE session_id = 's-crash'`)).rows;
    assert.equal(mid.n, 2, 'the first batch stays stored (no transaction was open while embedding)');
    assert.equal(openTx, 0, 'a transaction was open while embedding');
    const [st] = (await db.query(`SELECT byte_offset FROM index_state WHERE session_id = 's-crash'`)).rows;
    assert.equal(Number(st.byte_offset), 0, 'offset must not advance past a failed block');

    const good = { documents: async texts => texts.map(embed) };
    await indexFile(db, cfg, good, jsonl, file);
    const [fin] = (await db.query(`SELECT count(*)::int n, count(DISTINCT content)::int u FROM chunks WHERE session_id = 's-crash'`)).rows;
    assert.equal(fin.n, fin.u, 'duplicates after retry');
    assert.ok(fin.n >= 3, `chunks lost: ${fin.n}`);
    const total = (await db.query(`SELECT string_agg(content, ' ') c FROM chunks WHERE session_id = 's-crash'`)).rows[0].c;
    assert.ok(total.includes(word(699)) && total.includes('Short follow-up'), 'the tail of the block was lost');
    await indexFile(db, cfg, good, jsonl, file);
    assert.equal((await db.query(`SELECT count(*)::int n FROM chunks WHERE session_id = 's-crash'`)).rows[0].n, fin.n, 'a third run changed something');
  } finally { await db.end(); }
});
