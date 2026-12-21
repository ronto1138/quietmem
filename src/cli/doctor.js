// `doctor`: check config, database and embedder, and time each phase of a recall.

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { maskUrl } from '../config.js';
import { errMsg, hint } from './util.js';

export async function doctor(cfg, args) {
  const ok = (m) => console.log(`  ok    ${m}`), bad = (m) => { console.log(`  FAIL  ${m}`); process.exitCode = 1; };
  console.log(`config: ${cfg.path || '(defaults only)'}`);
  console.log(`database: ${maskUrl(cfg.database.url)} · embedder: ${cfg.embedder.provider} ${cfg.embedder.model} at ${cfg.embedder.url}`);
  const R = await import('../recall.js');
  const tf = R.loadTermFrequencies(cfg);
  tf ? ok(`term frequencies: ${tf.chunks} chunks (built ${tf.built.slice(0, 10)})`) : bad('no term frequencies yet: run `quietmem tf` after indexing');
  const ents = R.loadEntities(cfg, tf);
  ents.size ? ok(`${ents.size} entities (configured and project labels)`) : console.log('  warn  no entities configured: recall gate is looser (see docs/configuration.md)');
  const logFile = join(cfg.dataDir, 'recall.log.jsonl');
  if (existsSync(logFile)) {
    const { summarize } = await import('../stats.js');
    const { readLog } = await import('../log.js');
    for (const w of summarize(readLog(logFile), { days: 7 }).warnings) console.log(`  warn  recall: ${w}`);
  }
  const { status: pstatus } = await import('../proposals.js');
  for (const r of pstatus(cfg.distill.outDir, cfg.distill.maxPending).filter(r => r.level !== 'ok'))
    console.log(`  warn  ${r.project}: ${r.pending}/${cfg.distill.maxPending} pending proposals${r.level === 'full' ? ', distill skips it until they are reviewed' : ', near the cap'}`);
  const { makeEmbedder } = await import('../embedder.js');
  const { connect } = await import('../db.js');
  const emb = makeEmbedder(cfg);
  let vec;
  try { let a = performance.now(); vec = await emb.query('quietmem doctor probe'); const cold = performance.now() - a;
    a = performance.now(); await emb.query('quietmem doctor probe two'); ok(`embedder: ${vec.length} dims, first ${Math.round(cold)} ms, warm ${Math.round(performance.now() - a)} ms`);
    if (vec.length !== Number(cfg.embedder.dimensions)) bad(`embedder returns ${vec.length} dims but config says ${cfg.embedder.dimensions}`);
  } catch (e) {
    bad(`embedder: ${errMsg(e)}`);
    if (cfg.embedder.provider === 'ollama') console.log(`        is Ollama running, and is the model pulled? ollama pull ${cfg.embedder.model}`);
  }
  let db;
  try { const a = performance.now(); db = await connect(cfg); await db.query(R.searchSettings(cfg)); ok(`database connect: ${Math.round(performance.now() - a)} ms`); }
  catch (e) { bad(`database: ${errMsg(e)}`); const h = hint(e); if (h) console.log(`        ${h}`); return; }
  try {
    const { rows: [n] } = await db.query('SELECT count(*)::int n FROM chunks');
    ok(`${n.n} chunks indexed`);
    const { hasDense } = await import('../db.js');
    if (!(await hasDense(db))) console.log('  warn  database from before 0.4.0: run `quietmem init`, then `quietmem tf` (exact match for Chinese, Japanese, Thai...)');
    if (!vec) return;
    const lit = '[' + vec.join(',') + ']';
    const sql = 'SELECT id FROM chunks ORDER BY embedding <=> $1::vector LIMIT 30';
    const runs = [];
    for (const run of [1, 2]) {
      const a = performance.now();
      const { rows } = await db.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + sql, [lit]);
      const p = rows[0]['QUERY PLAN'][0];
      runs.push({ ms: p['Execution Time'], read: p.Plan['Shared Read Blocks'] ?? 0 });
      ok(`vector query run ${run}: ${Math.round(performance.now() - a)} ms client, ${Math.round(p['Execution Time'])} ms server, ` +
        `${p.Plan['Shared Read Blocks'] ?? 0} blocks read from disk`);
    }
    // Two ways a query is slow, with different fixes: pages read from disk (cold cache: prewarm, a bigger
    // shared_buffers) or no pages read and still slow (Postgres' memory is in swap: free memory on the machine).
    if (runs[0].ms > 100 && runs[0].read > 0) console.log('  warn  first query read from disk: the cache was cold (quietmem warm; docs/performance.md)');
    else if (runs.some(r => r.ms > 100 && r.read === 0)) console.log('  warn  slow with nothing read from disk: Postgres\' memory is probably in swap; free memory on the database machine (docs/performance.md)');
    const { rows: [sz] } = await db.query(`SELECT pg_size_pretty(pg_relation_size('chunks_embedding_idx')) idx,
      pg_total_relation_size('chunks') total, pg_size_pretty(pg_total_relation_size('chunks')) total_p,
      current_setting('shared_buffers') sb, (SELECT setting::bigint * 8192 FROM pg_settings WHERE name = 'shared_buffers') sb_bytes`);
    const line = `chunks with its indexes and TOAST ${sz.total_p} (vector index ${sz.idx}), shared_buffers ${sz.sb}`;
    if (Number(sz.total) > Number(sz.sb_bytes)) console.log(`  warn  ${line}: it does not fit, so new questions read from disk and recall runs out of budget; raise shared_buffers (docs/performance.md)`);
    else ok(line);
  } catch (e) { bad(`query: ${errMsg(e)}`); }
  finally { await db.end().catch(() => {}); }
  // Swap of this machine (Linux only): when it fills up, the kernel swaps out Postgres' shared memory and recall
  // runs out of budget with everything "cached". Only meaningful if the database runs here.
  try {
    const mi = readFileSync('/proc/meminfo', 'utf8');
    const kb = k => Number((mi.match(new RegExp('^' + k + ':\\s+(\\d+)', 'm')) || [])[1]);
    const total = kb('SwapTotal'), used = total - kb('SwapFree');
    if (total > 0) {
      const pct = Math.round(100 * used / total), line = `swap ${pct}% used (${Math.round(used / 1024)} of ${Math.round(total / 1024)} MB), ${Math.round(kb('MemAvailable') / 1024)} MB available`;
      pct >= 80 ? console.log(`  warn  ${line}: if Postgres runs here, its memory may be swapped out (docs/performance.md)`) : ok(line);
    }
  } catch {}
  console.log(`recall budget: ${cfg.recall.budgetMs} ms · scope: ${cfg.recall.scope}` +
    (cfg.recall.private.length ? ` · private: ${cfg.recall.private.join(', ')}` : '') +
    (cfg.index.exclude.length ? ` · never indexed: ${cfg.index.exclude.join(', ')}` : ''));
}
