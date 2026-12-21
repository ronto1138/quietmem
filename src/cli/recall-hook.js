// `recall --hook <adapter>`: the UserPromptSubmit hook. Never surfaces an error to the agent: every failure
// path exits 0 and prints nothing (the contract bin/quietmem.js and test/hook.test.js enforce).

import { spawn } from 'node:child_process';
import { readStdin } from './util.js';

export async function recallHook(cfg, args, adapterName) {
  const { t0: T0, self: SELF, configFile: CONFIG_FILE } = args;
  const { getAdapter } = await import('../adapters/index.js');
  const { makeLog } = await import('../log.js');
  const log = makeLog(cfg, 'recall', T0);
  const budget = cfg.recall.budgetMs;
  const ph = {};
  const mark = k => { ph[k] = Math.round(performance.now() - T0); };
  let embedded = false, writing = false;
  const bail = (reason, extra = {}) => { log({ injected: 0, reason, ...extra }); process.exit(0); };

  // Hard budget: whatever happens, at budget ms we exit without injecting. If the embedding had not
  // arrived, the model is probably unloaded; closing our request would cancel the load, so a detached
  // `quietmem warm` finishes loading it and the next prompt arrives warm. If the embedding arrived but the
  // query did not, the index was probably cold: `warm` also loads it into Postgres' memory.
  setTimeout(() => {
    if (writing) return;
    if (!embedded || ph.query == null) {
      try { spawn(process.execPath, [SELF, 'warm', ...(CONFIG_FILE ? ['--config', CONFIG_FILE] : [])], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch {}
    }
    bail('budget', { budget_ms: budget, embedded, ph });
  }, Math.max(0, budget - (performance.now() - T0))).unref();

  try { await recallHookBody(); }
  catch (e) { bail('hook_error', { err: e?.code || e?.name || 'Error', ph }); }

  async function recallHookBody() {
    const ev = readStdin();
    if (!ev) bail('bad_stdin');
    mark('stdin');
    const adapter = getAdapter(adapterName);
    const { prompt, sessionId, cwd } = adapter.promptEvent(ev);
    const R = await import('../recall.js');
    const { projectOf } = await import('../projects.js');
    const current = cwd ? projectOf(cwd, cfg) : null;
    const tf = R.loadTermFrequencies(cfg);
    const q = R.prepare(prompt, cfg, { entities: R.loadEntities(cfg, tf), tf });
    if (q.stop) bail(q.stop);

    const { makeEmbedder } = await import('../embedder.js');
    const { connect } = await import('../db.js');
    const emb = makeEmbedder(cfg);
    let vec, db;
    try {
      [vec, db] = await Promise.all([
        emb.query(prompt.slice(0, 2000), budget).then(v => { embedded = true; mark('embed'); return v; }),
        connect(cfg, { timeoutMs: budget, statementTimeoutMs: budget })
          .then(async c => { await c.query(R.searchSettings(cfg)); mark('connect'); return c; }),
      ]);
    } catch (e) { bail('prep_fail', { err: e.code || e.name, ph }); }

    // Degrade instead of dropping to nothing: the hybrid query gets what is left of the budget minus a reserve for
    // the vector-only query and the output; past that Postgres cancels it and vector-only runs (15–40 ms warm).
    let rows; const info = {};
    const hybridTimeoutMs = budget - (Number(cfg.recall.fallbackReserveMs) || 0) - (performance.now() - T0);
    try {
      rows = await R.candidates(db, cfg, vec, { sessionId, lexTerms: q.lexTerms, current, prompt, tf, info,
        ...(cfg.recall.fallbackReserveMs ? { hybridTimeoutMs } : {}) });
      mark('query'); db.end().catch(() => {});
    } catch (e) { bail('db_fail', { err: e.code || e.name, ph }); }

    const picked = R.pick(rows, cfg, q);
    const stats = { top: rows.length ? Number(Math.max(...rows.map(r => r.s)).toFixed(3)) : null, q_terms: q.qTerms.size,
      rare: q.rare.length, named: q.named.length, intent: q.intent, lex: q.lexTerms.length, hybrid: cfg.recall.hybrid !== false, ...info, ph };
    if (!picked.length) bail('no_match', stats);
    const { text, count } = R.render(picked, cfg);
    if (!count) bail('no_match', stats);
    writing = true;
    log({ injected: count, chars: text.length, sims: picked.slice(0, count).map(p => Number(p.s.toFixed(3))), ...stats });
    // Exit only after stdout drained: on Windows pipe writes are async and an early exit can truncate.
    setTimeout(() => process.exit(0), 1500).unref();
    await new Promise(r => process.stdout.write(text, r));
    process.exit(0);
  }
}
export async function warm(cfg) {
  const { makeEmbedder } = await import('../embedder.js');
  const { withDb } = await import('./util.js');
  const { prewarm } = await import('../db.js');
  await Promise.all([makeEmbedder(cfg).warm().catch(() => {}), withDb(cfg, prewarm, { timeoutMs: 10000 }).catch(() => null)]);
}
