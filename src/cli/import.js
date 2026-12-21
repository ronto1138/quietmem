// `import claude-ai <path>`: index a claude.ai data export.

import { withDb } from './util.js';

export async function importCommand(cfg, args) {
  const { t0: T0 } = args;
  const { positional } = args;
  const [kind, input] = positional();
  if (kind !== 'claude-ai' || !input) throw new Error('usage: quietmem import claude-ai <export folder | conversations.json>');
  const { writeClaudeAiExport } = await import('../notes.js');
  const { getAdapter } = await import('../adapters/index.js');
  const { makeEmbedder } = await import('../embedder.js');
  const { indexFile } = await import('../indexer.js');
  const { makeLog } = await import('../log.js');
  const log = makeLog(cfg, 'index', T0);
  const r = writeClaudeAiExport(cfg, input);
  const emb = makeEmbedder(cfg), adapter = getAdapter('jsonl');
  let chunks = 0, errors = 0;
  await withDb(cfg, async db => {
    for (const c of r.changed) {
      try {
        // An edited conversation changed in the middle: the indexer only reads what was appended, so start over.
        if (c.status === 'rewritten') {
          await db.query('DELETE FROM chunks WHERE session_id = $1', [c.sessionId]);
          await db.query('DELETE FROM index_state WHERE session_id = $1', [c.sessionId]);
        }
        const x = await indexFile(db, cfg, emb, adapter, c.path, c.sessionId);
        log({ mode: 'import', ...x }); chunks += x.chunks || 0;
      } catch (e) { errors++; log({ mode: 'import', session: c.sessionId, reason: 'error', err: String(e.message || e).slice(0, 200) }); }
    }
  });
  const by = s => r.changed.filter(c => c.status === s).length;
  console.log(`claude-ai: ${r.total} conversations, ${by('new')} new, ${by('grown')} grown, ${by('rewritten')} rewritten, ` +
    `${r.total - r.skipped - r.changed.length} unchanged, ${r.skipped} empty; ${chunks} new chunks, ${errors} errors`);
  if (errors) process.exitCode = 1;
}
