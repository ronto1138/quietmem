import { test } from 'node:test';
import assert from 'node:assert/strict';
import { terms, norm, tokens, lexTerms } from '../src/terms.js';
import { redact, looksLikeSecret } from '../src/redact.js';
import { chunkMessages, splitLong, degenerate } from '../src/chunker.js';
import { DEFAULTS, merge, maskUrl } from '../src/config.js';
import { prepare, pick, render, weightedTerms, namedEntities, lexicalTerms, rarity, DEFAULT_INTENT, hybrid } from '../src/recall.js';
import { projectOf } from '../src/projects.js';
import claudeCode from '../src/adapters/claude-code.js';
import jsonl from '../src/adapters/jsonl.js';
import { parseProposals, renderProposals } from '../src/distill.js';
import { countPending, status } from '../src/proposals.js';

const cfg = merge(DEFAULTS, { recall: { entities: ['acme-api', 'zorvantil'] } });
const tf = { chunks: 10000, df: { memory: 900, deploy: 400, staging: 20, migration: 350, importer: 120 } };

test('terms: distinctive words, hyphen parts, digits, accents folded', () => {
  const t = terms('¿Cómo quedó el ledger-sync en k8s con gpt5? sesión');
  assert.ok(t.has('ledger-sync') && t.has('ledger'));
  assert.ok(t.has('k8s') && t.has('gpt5'));
  assert.ok(t.has('sesion'));
  assert.ok(!t.has('como'));
  assert.equal(norm('Ñandú'), 'nandu');
});

// Fake secrets are assembled at runtime so no secret scanner (gitleaks, GitHub) sees a literal.
const fake = (...parts) => parts.join('');

test('redact: masks common key formats and keeps the label', () => {
  const s = `key ${fake('sk', '-ant-', 'abcdefghijklmnopqrstuv')} and ${fake('postgresql://user:', 'hunter2hunter2', '@localhost:5432/db')} ${fake('token', '=', 'abcd1234efgh5678')}`;
  const r = redact(s);
  assert.ok(!r.includes('abcdefghijklmnop'));
  assert.ok(!r.includes('hunter2'));
  assert.ok(r.includes('postgresql://user:[REDACTED]@localhost'));
  assert.ok(r.includes('token=[REDACTED]'));
  assert.ok(looksLikeSecret(fake('ghp', '_', 'abcdefghijklmnopqrstuvwxyz0123')));
  assert.ok(!looksLikeSecret('plain words about a deploy'));
  assert.equal(redact('/home/me/projects/some/long/path/file.js'), '/home/me/projects/some/long/path/file.js');
});

test('chunker: splits long text with overlap and drops degenerate blobs', () => {
  const long = 'word '.repeat(600).trim();
  const parts = splitLong(long, 1200, 150);
  assert.ok(parts.length >= 3 && parts.every(p => p.length <= 1200));
  assert.ok(degenerate('A'.repeat(500)));
  const chunks = chunkMessages([
    { role: 'user', text: 'We decided the billing service moves to the new queue on 2026-11-20 because of retries.', ts: '2026-11-20T10:00:00Z' },
    { role: 'assistant', text: 'Noted: billing moves to the new queue; retries were the reason. ' + 'x'.repeat(10), ts: '2026-11-20T10:00:05Z' },
    { role: 'user', text: 'B'.repeat(3000) },
  ], DEFAULTS.index);
  assert.equal(chunks.length, 1);
  assert.match(chunks[0].content, /^USER: We decided/);
  assert.match(chunks[0].content, /ASSISTANT: Noted/);
  assert.equal(chunks[0].ts, '2026-11-20T10:00:00Z');
});

test('chunker: notes keep one message per chunk, short ones included', () => {
  const notes = [
    { role: 'assistant', text: '[Call summary: Acme] Domain to buy: acme-funding.com; info@ mailbox pending.' },
    { role: 'assistant', text: '[Call summary: Zorvantil] Copy approved; launch waits for the logo.' },
  ];
  assert.equal(chunkMessages(notes, DEFAULTS.index).length, 1);                           // a transcript merges them
  const c = chunkMessages(notes, DEFAULTS.index, null, { perMessage: true });
  assert.equal(c.length, 2);
  assert.match(c[1].content, /^ASSISTANT: \[Call summary: Zorvantil\]/);
});

test('chunker: skipBefore drops already-indexed messages', () => {
  const msgs = [
    { role: 'user', text: 'old message about the staging database migration plan, long enough to count', ts: '2026-11-01T10:00:00Z' },
    { role: 'user', text: 'new message about the staging database migration plan, long enough to count', ts: '2026-11-03T10:00:00Z' },
  ];
  const c = chunkMessages(msgs, DEFAULTS.index, new Date('2026-11-02T00:00:00Z'));
  assert.equal(c.length, 1);
  assert.match(c[0].content, /new message/);
});

test('gate: short prompts, machine events and prompts without entity or intent stop', () => {
  const ents = new Set(['acme-api', 'zorvantil']);
  assert.equal(prepare('yes go', cfg, { entities: ents, tf }).stop, 'short');
  assert.equal(prepare('<system-reminder>something long enough here</system-reminder>', cfg, { entities: ents, tf }).stop, 'machine_event');
  assert.equal(prepare('please check the file and fix the failing test now', cfg, { entities: ents, tf }).stop, 'no_entity');
  assert.ok(!prepare('how is the acme-api rollout to staging going', cfg, { entities: ents, tf }).stop);
  assert.ok(!prepare('what did we decide about the retry policy last week', cfg, { entities: ents, tf }).stop);
  assert.ok(!prepare('¿qué decidimos sobre la política de reintentos?', cfg, { entities: ents, tf }).stop);
});

test('gate: with no entities configured, a rare term opens it', () => {
  const q = prepare('please check the staging pipeline for the zorvantil job', cfg, { entities: new Set(), tf });
  assert.ok(!q.stop);
});

test('pick: similarity alone is not enough; very rare shared names are', () => {
  const ents = new Set(['acme-api']);
  const q = prepare('what did we decide about zorvantil and the quibbix migration', cfg, { entities: ents, tf });
  const rows = [
    { id: 1, project: 'p', d: '2026-11-01', s: 0.90, content: 'USER: yes go ahead with that' },
    { id: 2, project: 'p', d: '2026-11-02', s: 0.55, content: 'USER: zorvantil depends on the quibbix migration finishing first' },
    { id: 3, project: 'p', d: '2026-11-03', s: 0.40, content: 'USER: zorvantil quibbix again but far away' },
  ];
  const picked = pick(rows, cfg, q);
  assert.deepEqual(picked.map(p => p.id), [2]);
  const { text, count } = render(picked, cfg);
  assert.equal(count, 1);
  assert.match(text, /similarity 0\.55/);
});

test('projects: rules first, then last path segment', () => {
  const c = merge(DEFAULTS, { projects: { rules: [{ match: '/work/acme', label: 'acme' }] } });
  assert.equal(projectOf('/home/me/work/acme/api', c), 'acme');
  assert.equal(projectOf('C:\\Users\\me\\code\\billing\\', c), 'billing');
  assert.equal(projectOf(null, c), 'default');
});

test('claude-code adapter: keeps text, drops tool results and machine tags', () => {
  const u = claudeCode.parseLine({ type: 'user', timestamp: 't', cwd: '/x', message: { role: 'user', content: 'hello <system-reminder>noise</system-reminder> world' } });
  assert.equal(u.text, 'hello  world');
  assert.equal(u.cwd, '/x');
  assert.equal(claudeCode.parseLine({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } }), null);
  const a = claudeCode.parseLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }, { type: 'tool_use' }] } });
  assert.equal(a.text, 'done');
  assert.equal(claudeCode.parseLine({ type: 'summary' }), null);
});

test('jsonl adapter: aliases', () => {
  const m = jsonl.parseLine({ role: 'user', text: 'hi there', timestamp: 'T', project: 'acme' });
  assert.deepEqual([m.text, m.ts, m.project], ['hi there', 'T', 'acme']);
});

test('distill: parses proposals, drops secrets and bad types, renders pending decisions', () => {
  const raw = 'noise {"proposals":[{"action":"new","file":"retry policy.md","name":"retry-policy","description":"d","type":"project","body":"Retries are capped at 3.","evidence":"10:00 — cap at 3"},{"action":"new","file":"k.md","name":"k","description":"d","type":"reference","body":"key is ' + fake('sk', '-', 'abcdefghijklmnopqrstu') + '"},{"file":"x.md","name":"x","type":"bogus","body":"b"}]} trailing';
  const p = parseProposals(raw);
  assert.equal(p.length, 1);
  assert.equal(p[0].file, 'retry_policy.md');
  const md = renderProposals('acme', '2026-11-20', p, { chunks: 3, chars: 1000, truncated: false });
  assert.equal(countPending(md), 1);
});

test('config: deep merge and masked URLs', () => {
  const c = merge(DEFAULTS, { recall: { budgetMs: 800 } });
  assert.equal(c.recall.budgetMs, 800);
  assert.equal(c.recall.minSimilarity, DEFAULTS.recall.minSimilarity);
  assert.equal(maskUrl('postgresql://quietmem:s3cret@localhost:5433/quietmem'), 'postgresql://quietmem:***@localhost:5433/quietmem');
});

test('scope: private projects are hidden from other sessions, visible in their own', async () => {
  const { scopeWhere } = await import('../src/recall.js');
  const c = merge(DEFAULTS, { recall: { private: ['client-x'] } });
  let p = [];
  assert.equal(scopeWhere(c, { sessionId: 's1' }, p), 'session_id IS DISTINCT FROM $1');          // human at the terminal
  p = [];
  assert.match(scopeWhere(c, { sessionId: 's1', current: 'acme' }, p), /project <> ALL\(\$2::text\[\]\)/);
  assert.deepEqual(p[1], ['client-x']);
  p = [];
  assert.doesNotMatch(scopeWhere(c, { current: 'client-x' }, p), /ALL/);                        // inside client-x itself
  p = ['vec'];
  const only = merge(DEFAULTS, { recall: { scope: 'project' } });
  assert.equal(scopeWhere(only, { current: null }, p), 'session_id IS DISTINCT FROM $2 AND project = $3');
  assert.equal(p[2], null);                                                                      // unknown project: nothing
});

test('search in one project scans exactly; everything else uses the index', async () => {
  const { vectorOrder } = await import('../src/recall.js');
  assert.equal(vectorOrder('acme'), '(embedding <=> $1::vector) + 0');   // an index filters after its candidates
  assert.equal(vectorOrder(undefined), 'embedding <=> $1::vector');
});

test('entities: project labels count, unless they are common words', async () => {
  const { loadEntities } = await import('../src/recall.js');
  const t = { chunks: 10000, projects: { 'acme-api': 50, app: 4000, default: 3 }, df: { app: 2000 } };
  const e = loadEntities(DEFAULTS, t);
  assert.ok(e.has('acme-api'));
  assert.ok(!e.has('app') && !e.has('default'));
  assert.equal(loadEntities(merge(DEFAULTS, { recall: { projectsAsEntities: false } }), t).size, 0);
});

test('index: exclusion is by project label, case-insensitive', async () => {
  const { isExcluded } = await import('../src/indexer.js');
  const c = merge(DEFAULTS, { index: { exclude: ['Client-X'] } });
  assert.ok(isExcluded(c, 'client-x'));
  assert.ok(!isExcluded(c, 'acme') && !isExcluded(c, null));
});

test('stats: outcomes, injection ratio and latency from the recall log', async () => {
  const { summarize } = await import('../src/stats.js');
  const now = Date.parse('2026-11-22T12:00:00Z');
  const L = (ts, o) => JSON.stringify({ ts, ...o });
  const log = [
    L('2026-11-22T10:00:00Z', { ms: 40, injected: 0, reason: 'short' }),
    L('2026-11-22T10:01:00Z', { ms: 200, injected: 2, ph: { embed: 80, vec: 150 } }),
    L('2026-11-22T10:02:00Z', { ms: 300, injected: 0, reason: 'no_match', ph: { embed: 90, vec: 250 } }),
    L('2026-11-22T10:03:00Z', { ms: 501, injected: 0, reason: 'budget', ph: { embed: 400 } }),
    L('2026-10-01T10:00:00Z', { ms: 10, injected: 1 }),                                          // outside the window
    'not json',
  ].join('\n');
  const s = summarize(log, { days: 7, now });
  assert.equal(s.total, 4);
  assert.equal(s.searched, 3);
  assert.equal(s.injected, 1);
  assert.equal(s.injectedPct, 25);
  assert.equal(s.overBudget, 1);
  assert.equal(s.ms.max, 501);
  assert.equal(s.phases.embed, 90);
  assert.deepEqual(s.warnings, []);                                   // too few searches to judge
});

test('stats: warns when recall keeps running out of budget or never injects', async () => {
  const { warnings } = await import('../src/stats.js');
  const ok = { injected: 1 }, cut = { injected: 0, reason: 'budget' }, miss = { injected: 0, reason: 'no_match' };
  assert.deepEqual(warnings([...Array(8).fill(ok), ...Array(2).fill(cut)]), []);          // 20% cut: fine
  assert.match(warnings([...Array(6).fill(ok), ...Array(4).fill(cut)])[0], /4 of the last 10 .*budget/);
  assert.match(warnings(Array(12).fill(miss))[0], /none of the last 12/);
  assert.deepEqual(warnings([...Array(50).fill(cut), ...Array(40).fill(ok)]), []);       // only the last 40 count
});

test('proposals: status counts pending per project and flags near and full', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'quietmem-prop-'));
  const p = n => Array.from({ length: n }, () => '**Decision:** pending').join('\n\n');
  writeFileSync(join(dir, '2026-11-20-acme.md'), p(9));
  writeFileSync(join(dir, '2026-11-21-acme.md'), p(6) + '\n\n**Decision:** accepted');
  writeFileSync(join(dir, '2026-11-21-beta.md'), p(10));
  writeFileSync(join(dir, '2026-11-21-gamma.md'), p(2));
  writeFileSync(join(dir, '2026-11-21-done.md'), '**Decision:** rejected');
  assert.deepEqual(status(dir, 15), [
    { project: 'acme', pending: 15, level: 'full' },
    { project: 'beta', pending: 10, level: 'near' },
    { project: 'gamma', pending: 2, level: 'ok' },
  ]);
  assert.deepEqual(status(join(dir, 'missing'), 15), []);
});

test('context: date in the time zone, files with {project}, truncation and pending proposals', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { buildContext } = await import('../src/context.js');
  const dir = mkdtempSync(join(tmpdir(), 'quietmem-ctx-'));
  writeFileSync(join(dir, 'GLOBAL.md'), 'Standing note: deploys only on weekdays.');
  mkdirSync(join(dir, 'acme'));
  writeFileSync(join(dir, 'acme', 'MEMORY.md'), 'x'.repeat(500));
  mkdirSync(join(dir, 'proposals'));
  writeFileSync(join(dir, 'proposals', '2026-11-28-acme.md'), '**Decision:** pending\n\n**Decision:** pending');
  const c = merge(DEFAULTS, {
    context: { files: [join(dir, 'GLOBAL.md'), join(dir, '{project}', 'MEMORY.md'), join(dir, 'missing.md')], timezone: 'America/Chicago', maxChars: 200 },
    distill: { outDir: join(dir, 'proposals') },
  });
  const now = new Date('2026-11-29T03:00:00Z');                       // still Nov 28 in Chicago
  const t = buildContext(c, { project: 'acme', now });
  assert.match(t, /Today is Saturday, November 28, 2026, 21:00 \(America\/Chicago\)\. Project: acme\./);
  assert.match(t, /Standing note: deploys only on weekdays\./);
  assert.match(t, /truncated: context\.maxChars/);
  assert.match(t, /2 memory proposals of acme wait for review/);
  const none = buildContext(c, { project: null, now });               // no project: templates and proposals skipped
  assert.doesNotMatch(none, /MEMORY\.md|proposals/);
});

test('notes: appended as JSONL the jsonl adapter reads; short notes and secrets refused', async () => {
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { appendNote, internalSources } = await import('../src/notes.js');
  const c = merge(DEFAULTS, { dataDir: mkdtempSync(join(tmpdir(), 'quietmem-notes-')) });
  assert.deepEqual(internalSources(c), []);
  const text = 'Decided to move the importer retries to an exponential backoff, capped at five tries.';
  const path = appendNote(c, { project: 'acme/api', text, now: new Date('2026-11-29T10:00:00Z') });
  assert.match(path, /acme_api\.jsonl$/);
  const m = jsonl.parseLine(JSON.parse(readFileSync(path, 'utf8').trim()));
  assert.equal(m.role, 'assistant');
  assert.equal(m.project, 'acme/api');
  assert.equal(m.ts, '2026-11-29T10:00:00.000Z');
  assert.match(m.text, /^\[saved note\] Decided/);
  assert.throws(() => appendNote(c, { project: 'acme', text: 'too short' }), /too short/);
  const fakeKey = ['sk', 'ant', 'api03', 'A'.repeat(40)].join('-');   // built at runtime: no literal secret in the repo
  assert.throws(() => appendNote(c, { project: 'acme', text: `The production key for the importer is ${fakeKey} and it works.` }), /secret/);
  assert.deepEqual(internalSources(c).map(s => s.adapter), ['jsonl']);
});

test('import claude-ai: messages to JSONL; new, unchanged, grown and rewritten conversations', async () => {
  const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeClaudeAiExport, claudeAiToJsonl } = await import('../src/notes.js');
  const dir = mkdtempSync(join(tmpdir(), 'quietmem-imp-'));
  const c = merge(DEFAULTS, { dataDir: join(dir, 'data') });
  const msg = (sender, text, at, blocks) => ({ sender, text, created_at: at, ...(blocks ? { content: blocks } : {}) });
  const conv = { uuid: 'c-1', created_at: '2026-11-20T10:00:00Z', chat_messages: [
    msg('human', 'How should the importer retry?', '2026-11-20T10:00:00Z'),
    msg('assistant', 'ignored when blocks have text', '2026-11-20T10:00:05Z', [{ type: 'text', text: 'Exponential backoff.' }, { type: 'tool_use', name: 'x' }]),
    msg('human', '', '2026-11-20T10:01:00Z'),
  ] };
  const lines = claudeAiToJsonl(conv, 'claude-ai').trim().split('\n').map(l => jsonl.parseLine(JSON.parse(l)));
  assert.deepEqual(lines.map(l => [l.role, l.text]), [['user', 'How should the importer retry?'], ['assistant', 'Exponential backoff.']]);
  const file = join(dir, 'conversations.json');
  const write = convs => writeFileSync(file, JSON.stringify(convs));
  write([conv, { uuid: 'empty', chat_messages: [] }]);
  let r = writeClaudeAiExport(c, dir);
  assert.deepEqual([r.total, r.skipped, r.changed.map(x => x.status)], [2, 1, ['new']]);
  assert.equal(r.changed[0].sessionId, 'claude-ai-c-1');
  assert.deepEqual(writeClaudeAiExport(c, file).changed, []);                          // same export again
  conv.chat_messages.push(msg('human', 'And the cap?', '2026-11-21T09:00:00Z'));
  write([conv]);
  assert.deepEqual(writeClaudeAiExport(c, file).changed.map(x => x.status), ['grown']);
  conv.chat_messages[0].text = 'How should the importer retry, edited?';
  write([conv]);
  r = writeClaudeAiExport(c, file);
  assert.deepEqual(r.changed.map(x => x.status), ['rewritten']);
  assert.match(readFileSync(r.changed[0].path, 'utf8'), /edited/);
  assert.throws(() => writeClaudeAiExport(c, join(dir, 'export.zip')), /unzip/);
});

test('hybrid search terms: short names kept, stopwords dropped, weighted by IDF', () => {
  const keys = t => lexTerms(t).map(x => x.key);
  assert.deepEqual(keys('¿Qué quedó pendiente con Zed Box y Kai?'), ['pendiente', 'zed', 'box', 'kai']);
  assert.deepEqual(keys('What did the team say about the API?'), ['did', 'team', 'say', 'api']);
  assert.deepEqual(keys('acme-api.io deploy'), ['acme', 'api', 'deploy']);                 // parts on their own
  assert.deepEqual(lexTerms('Иван и Straße'), [                                          // any alphabet; raw keeps ß
    { key: 'иван', raw: 'иван', dense: false }, { key: 'strasse', raw: 'straße', dense: false }]);
  assert.deepEqual(lexTerms('王伟决定').map(x => [x.key, x.dense]), [['王伟', true], ['伟决', true], ['决定', true]]);
  const cfg = merge(DEFAULTS, {});
  const tf = { chunks: 10000, df: { pendiente: 900, box: 120 } };
  const w = weightedTerms('¿Qué quedó pendiente con Zed Box y Kai?', cfg, tf);
  assert.deepEqual(w.map(x => x.t), ['zed', 'kai', 'box']);              // pendiente is common (>= 3%)
  assert.ok(w[0].w > w[2].w);
  assert.deepEqual(weightedTerms('Zed Box', cfg, null).map(x => x.w), [1, 1]);   // no term frequencies yet
  assert.deepEqual(weightedTerms('Pérez Kai', cfg, null).map(x => x.q), ['perez', 'kai']);   // folded as the FTS index folds
  // The recall hook asks for rarer terms (recall.hybridRarePct, 1%): box (1.2%) drops out.
  assert.deepEqual(weightedTerms('¿Qué quedó pendiente con Zed Box y Kai?', cfg, tf, { rarePct: cfg.recall.hybridRarePct }).map(x => x.t), ['zed', 'kai']);
});

test('entities: multi-word and dotted names match the same words in a row', () => {
  const ents = new Set(['juan perez', 'billing service', 'acme.io', 'zorvantil']);
  assert.deepEqual(namedEntities('¿Qué le dijimos a Juan Pérez sobre el contrato?', ents), ['juan perez']);
  assert.deepEqual(namedEntities('the Billing  Service retries', ents), ['billing service']);
  assert.deepEqual(namedEntities('deploy acme.io tonight', ents), ['acme.io']);
  assert.deepEqual(namedEntities('juan wrote the billing code for perez', ents), []);   // not in a row
  assert.deepEqual(namedEntities('zorvantil-importer is slow', ents), ['zorvantil-importer']);
  assert.ok(!prepare('how did the call with Juan Pérez end up going', cfg, { entities: ents, tf }).stop);
});

test('render: returns nothing, not a bare header, when no fragment fits', () => {
  const tight = merge(cfg, { recall: { maxChars: 50 } });
  const out = render([{ d: '2026-11-01', project: 'p', s: 0.9, content: 'USER: zorvantil depends on quibbix' }], tight);
  assert.deepEqual(out, { text: '', count: 0 });
});

test('recall exact-match lane: very rare terms and their parts', () => {
  const { isVeryRare } = rarity(cfg, tf);
  assert.deepEqual(lexicalTerms('zorvantil memory acme-api', isVeryRare), ['zorvantil', 'acme']);   // 'api' is too short for the exact-match lane
});

test('terms: any alphabet; Chinese and Japanese as bigrams; Thai segmented; hiragana skipped', () => {
  const t = x => [...terms(x)];
  assert.deepEqual(t('Was hat die Straßenbahn-Gruppe gesagt?'), ['strassenbahn-gruppe', 'strassenbahn', 'gruppe', 'gesagt']);
  assert.deepEqual(t('Co mówił Łukasz Nowak?'), ['mowil', 'lukasz', 'nowak']);
  assert.deepEqual(t('Что решили с Петровым про миграцию?'), ['решили', 'петровым', 'миграцию']);
  assert.deepEqual(t('नमस्ते दुनिया योजना'), ['नमस्ते', 'दुनिया', 'योजना']);          // vowel signs stay inside the word
  assert.deepEqual(t('김민수와 회의에서 결정한 것'), ['김민수와', '회의에서', '결정한']);   // Hangul from 2 syllables
  assert.deepEqual(t('王伟决定'), ['王伟', '伟决', '决定']);
  assert.ok(!terms('我们和王伟').has('我们'));                                         // common pair
  assert.deepEqual(t('田中さんとサーバーを'), ['田中', 'サー', 'ーバ', 'バー']);
  assert.ok(terms('สวัสดีครับเราตัดสินใจ').has('ตัดสิน'));
  assert.deepEqual(t('the billing-service with gpt5を使った'), ['billing-service', 'billing', 'service', 'gpt5']);
  assert.equal(norm('が'), 'が');                                                     // dakuten survives accent folding
  assert.deepEqual(tokens('Иван Петров'), ['иван', 'петров']);
});

test('lexical lane: database form for spaced scripts, substrings for the rest', () => {
  const { isVeryRare } = rarity(cfg, tf);
  assert.deepEqual(lexicalTerms('Co mówił Łukasz o migracji?', isVeryRare), ['mowił', 'łukasz', 'migracji']);   // ó folded like the index folds it, ł kept
  assert.deepEqual(lexicalTerms('Qué pasó con la migración?', isVeryRare), ['migracion']);   // folded as FTS folds it
  assert.deepEqual(lexicalTerms('我们和王伟决定', isVeryRare), ['们和', '和王', '王伟', '伟决', '决定']);   // 我们 is a stop pair; 们和 is not
});

test('entities: names in other scripts', () => {
  const ents = new Set([norm('Иван Петров'), norm('王伟'), norm('田中'), norm('Łukasz')]);
  assert.deepEqual(namedEntities('Что мы решили с Иван Петров?', ents), ['иван петров']);
  assert.deepEqual(namedEntities('我们和王伟决定了什么', ents), ['王伟']);
  assert.deepEqual(namedEntities('田中さんと何を決めましたか', ents), ['田中']);
  assert.deepEqual(namedEntities('co mówił Łukasz', ents), ['lukasz']);
  const q = prepare('我们和王伟决定了什么', cfg, { entities: ents, tf });
  assert.ok(!q.stop, q.stop);
});

test('intent: asking to remember, in ten languages; everyday prompts do not count', () => {
  const re = new RegExp(DEFAULT_INTENT.join('|'), 'i');
  for (const p of [
    'what did we decide about the retry policy?', '¿qué decidimos sobre los reintentos?',
    'O que decidimos sobre a fila?', 'Você se lembra do problema com o importador?',
    "Qu'est-ce qu'on a décidé pour les retries ?", 'Qu’est-ce qu’on a décidé ?', 'Où en étions-nous ?',
    'Was haben wir zur Retry-Strategie beschlossen?', 'Weißt du noch, wie wir das gelöst haben?',
    'Cosa abbiamo deciso per la coda?', 'Com’è andato il rilascio?',
    'Что мы решили по поводу очереди?', 'На чём мы остановились?',
    '我们上次怎么决定的？', '数据迁移怎么样了？', '前回何を決めた？', 'インポートの件、どうなった？',
    '지난번에 어떻게 결정했지?', '마이그레이션 어떻게 됐어?',
  ]) assert.ok(re.test(p), p);
  for (const p of [
    'run the tests and fix whatever fails', 'please add a retry with exponential backoff to the importer',
    'corre los tests y arregla lo que falle', 'la política de privacidad dice que no guardamos datos',
    'translate this paragraph into French', 'set the budget to 800 ms for slow laptops',
  ]) assert.ok(!re.test(p), p);
});

test('stopwords: function words of more languages, written with accents, never content words', () => {
  assert.ok(!terms('pourquoi toujours maintenant').size);
  assert.ok(!terms('können vielleicht wirklich').size);
  assert.ok(!terms('perché abbiamo sempre').size);
  assert.ok(!terms('сейчас пожалуйста спасибо').size);
  assert.ok(!terms('그리고 그래서 감사합니다').size);
  assert.deepEqual([...terms('la prima del seguro y la factura')], ['prima', 'seguro', 'factura']);   // Spanish content words stay
});

test('hybrid: a hybrid query past its time falls back to vector-only, with the scope parameters only', async () => {
  const seen = [];
  const db = { query: async (sql, params) => {
    seen.push({ sql, params });
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [] };
    if (/UNION ALL|dense @>/.test(sql)) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
    return { rows: [{ id: 1, project: 'p', d: '2026-12-11', s: '0.8', rv: 1, rl: null, content: 'x' }] };
  } };
  const vec = [0.1, 0.2];
  const out = await hybrid(db, cfg, vec, 'zorvantil staging importer', tf, { limit: 5, hybridTimeoutMs: 200, current: 'p' });
  assert.equal(out.fallback, 'vector');
  assert.equal(out.rows.length, 1);
  // The timeout lives and dies with a transaction: SET LOCAL, rolled back on cancel; never a session-level SET.
  assert.ok(seen.some(q => /^BEGIN; SET LOCAL statement_timeout = 200$/.test(q.sql)));
  assert.ok(seen.some(q => q.sql === 'ROLLBACK') && !seen.some(q => /^(SET|RESET) statement_timeout/.test(q.sql)));
  const last = seen.at(-1);
  assert.ok(!/UNION ALL/.test(last.sql) && /row_number\(\) OVER \(\) rv/.test(last.sql));
  const maxRef = Math.max(...[...last.sql.matchAll(/\$(\d+)/g)].map(m => Number(m[1])));
  assert.equal(last.params.length, maxRef);
  // Without a timeout, a cancellation is an error, not a fallback.
  await assert.rejects(hybrid(db, cfg, vec, 'zorvantil staging importer', tf, { limit: 5 }));
  // No time left: straight to vector-only.
  seen.length = 0;
  const quick = await hybrid(db, cfg, vec, 'zorvantil staging importer', tf, { limit: 5, hybridTimeoutMs: 10 });
  assert.equal(quick.fallback, 'vector');
  assert.ok(!seen.some(q => /UNION ALL/.test(q.sql)));
});

test('safeLabel: labels become safe file-name parts; the stored label is untouched', async () => {
  const { safeLabel } = await import('../src/projects.js');
  const { pendingFor } = await import('../src/proposals.js');
  assert.equal(safeLabel('acme'), 'acme');
  assert.equal(safeLabel('../x'), '__x');
  assert.ok(!/[\\/]/.test(safeLabel('..\\..\\etc/passwd')) && !safeLabel('..\\..\\etc/passwd').startsWith('.'));
  assert.equal(safeLabel('a:b'), 'a_b');
  assert.equal(safeLabel('proyecto ñandú'), 'proyecto_and_');
  assert.match(safeLabel('日本語'), /^[\w.-]+$/);
  assert.equal(safeLabel(''), 'default');
  assert.equal(safeLabel(null), 'default');
  assert.equal(safeLabel('x'.repeat(200)).length, 80);
  assert.ok(!safeLabel('.hidden').startsWith('.'));
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'quietmem-lbl-'));
  writeFileSync(join(dir, '2026-11-21-a_b.md'), '**Decision:** pending');
  writeFileSync(join(dir, '2026-11-21-big-a_b.md'), '**Decision:** pending\n\n**Decision:** pending');
  assert.equal(pendingFor(dir, 'a:b'), 1);
});

test('redact: more key formats, built at run time so no scanner mistakes them for real ones', () => {
  const rep = (n, c) => c.repeat(n);
  const fakes = {
    bearer: 'Bearer ' + rep(32, 'm'),
    npm: fake('np', 'm_', rep(36, 'F')),
    ghs: fake('gh', 's_', rep(36, 'E')),
    slack: fake('https://hooks.', 'slack.com/services/', 'T000/B000/', rep(24, 'N')),
  };
  for (const [name, s] of Object.entries(fakes)) {
    const out = redact(`before ${s} after`);
    assert.ok(!out.includes(s), name);
    assert.ok(out.startsWith('before ') && out.endsWith(' after') && out.includes('[REDACTED]'), name);
    assert.ok(looksLikeSecret(s), name);
  }
  for (const scheme of ['postgres', 'postgresql', 'mysql', 'mariadb', 'mongodb', 'mongodb+srv', 'redis', 'rediss', 'amqp', 'amqps']) {
    const url = `${scheme}://app:${rep(4, 'w')}@127.0.0.1:5433/db`;
    assert.equal(redact(url), `${scheme}://app:[REDACTED]@127.0.0.1:5433/db`, scheme);
    assert.ok(looksLikeSecret(url), scheme);
  }
  assert.equal(redact('see mysql://db.example.com/x'), 'see mysql://db.example.com/x');   // no password, untouched
});

test('redact: private key blocks, even truncated', () => {
  const head = fake('-----BEGIN ', 'OPENSSH PRIVATE KEY-----');
  const body = 'q'.repeat(60);
  assert.equal(redact(`x ${head}\n${body}\n-----END OPENSSH PRIVATE KEY----- y`), 'x [REDACTED] y');
  assert.equal(redact(`log: ${head}\n${body}`), 'log: [REDACTED]');
  assert.ok(looksLikeSecret(`${head}\n${body}`));
});

test('redact: generic long hex and base64 are masked but never reject a note', () => {
  const sha = 'a1b2c3d4e5'.repeat(4);
  assert.equal(redact(`commit ${sha}`), 'commit [REDACTED]');
  assert.equal(looksLikeSecret(`commit ${sha}`), false);
  assert.equal(looksLikeSecret('x'.repeat(10) + 'A1'.repeat(30)), false);
  const t = 'Fixed in https://github.com/example/repo/pull/25 and src/redact.js:12, nothing secret.';
  assert.equal(redact(t), t);
});

test('cli args: --config anywhere, flags, options and positional text', async () => {
  const { parseArgs } = await import('../src/cli/args.js');
  let a = parseArgs(['search', 'two words', '--limit', '3', '--config', 'c.json', '--project', 'p']);
  assert.equal(a.configFile, 'c.json');
  assert.equal(a.cmd, 'search');
  assert.deepEqual(a.positional(), ['two words']);
  assert.equal(a.opt('limit'), '3');
  assert.equal(a.opt('project'), 'p');
  assert.equal(a.opt('days', '7'), '7');
  a = parseArgs(['--config', 'c.json', 'recall', '--hook', 'claude-code']);
  assert.equal(a.cmd, 'recall');
  assert.ok(a.flag('hook'));
  assert.equal(a.opt('hook'), 'claude-code');
  assert.deepEqual(a.positional(), []);
  a = parseArgs(['index', '--sweep', '--debug']);
  assert.ok(a.flag('sweep') && a.flag('debug') && !a.flag('hook'));
  assert.deepEqual(parseArgs([]).positional(), []);
  assert.equal(parseArgs([]).cmd, undefined);
});

test('cli commands: every command in the table is a file that loads', async () => {
  const { commands } = await import('../src/cli/commands.js');
  const { helpText } = await import('../src/cli/help.js');
  for (const name of Object.keys(commands)) {
    if (name === 'warm') continue;   // internal: no help line
    assert.ok(helpText('x').includes(`quietmem ${name}`), `help has no line for "${name}"`);
  }
  for (const f of ['setup', 'doctor', 'index-command', 'tf', 'import', 'search', 'recall-hook', 'mcp', 'stats', 'forget', 'distill'])
    await import(`../src/cli/${f}.js`);
});

test('hybrid: on success the timeout transaction is committed', async () => {
  const seen = [];
  const db = { query: async sql => { seen.push(sql); return /^(BEGIN|COMMIT)/.test(sql) ? { rows: [] } : { rows: [{ id: 1, project: 'p', d: '2026-12-11', s: '0.8', rv: 1, rl: 2, content: 'x' }] }; } };
  const out = await hybrid(db, cfg, [0.1], 'zorvantil staging importer', tf, { hybridTimeoutMs: 500 });
  assert.equal(out.fallback, null);
  assert.equal(seen.at(-1), 'COMMIT');
});

test('hasDense: asked once per connection', async () => {
  const { hasDense } = await import('../src/db.js');
  let n = 0;
  const db = { query: async () => { n++; return { rows: [] }; } };
  assert.equal(await hasDense(db), false);
  assert.equal(await hasDense(db), false);
  assert.equal(n, 1);
  const other = { query: async () => { n++; return { rows: [{}] }; } };
  assert.equal(await hasDense(other), true);
  assert.equal(n, 2);
});

test('termFrequencyCache: follows term-frequencies.json when it changes', async () => {
  const { termFrequencyCache } = await import('../src/recall.js');
  const { mkdtempSync, writeFileSync, utimesSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'quietmem-tfc-'));
  const c = merge(DEFAULTS, { dataDir: dir });
  const fresh = termFrequencyCache(c);
  assert.equal(fresh().tf, null);                       // no file yet
  const file = join(dir, 'term-frequencies.json');
  writeFileSync(file, JSON.stringify({ chunks: 10, projects: { zorvantilproj: 10 }, df: {} }));
  const a = fresh();
  assert.equal(a.tf.chunks, 10);
  assert.ok(a.entities.has('zorvantilproj'));
  assert.equal(fresh(), a, 'unchanged file: same object, not re-read');
  writeFileSync(file, JSON.stringify({ chunks: 20, projects: {}, df: {} }));
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(fresh().tf.chunks, 20);
});
