// `index`: one transcript, a sweep, or the Stop hook (hand the work to a detached process and return).

import { spawn } from 'node:child_process';
import { withDb, readStdin } from './util.js';

export async function indexCommand(cfg, args) {
  const { flag, opt, positional, t0: T0, self: SELF, configFile: CONFIG_FILE } = args;
  const { getAdapter } = await import('../adapters/index.js');
  if (flag('hook')) {
    // Never block the agent: hand the work to a detached process and exit.
    const adapter = getAdapter(opt('hook'));
    const target = adapter.stopEvent(readStdin() || {});
    if (target) spawn(process.execPath, [SELF, 'index', target.path, '--adapter', adapter.name, '--session', target.sessionId,
      ...(CONFIG_FILE ? ['--config', CONFIG_FILE] : [])], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return;
  }
  const { makeLog } = await import('../log.js');
  const { makeEmbedder } = await import('../embedder.js');
  const { indexFile, listSources } = await import('../indexer.js');
  const log = makeLog(cfg, 'index', T0);
  const emb = makeEmbedder(cfg);
  await withDb(cfg, async db => {
    if (flag('sweep')) {
      const { isExcluded } = await import('../indexer.js');
      const { rows } = await db.query('SELECT session_id, byte_offset, project, excluded FROM index_state');
      // A session excluded before whose project is no longer excluded must be read again from the start.
      const seen = new Map(rows.filter(r => !(r.excluded && !isExcluded(cfg, r.project))).map(r => [r.session_id, Number(r.byte_offset)]));
      let files = 0, chunks = 0, errors = 0;
      for (const s of listSources(cfg, getAdapter)) {
        const sid = s.adapter.sessionId(s.path);
        if (seen.has(sid) && seen.get(sid) >= s.size) continue;
        try { const r = await indexFile(db, cfg, emb, s.adapter, s.path, sid); log({ mode: 'sweep', ...r }); if (r.chunks) { files++; chunks += r.chunks; } }
        catch (e) { errors++; log({ mode: 'sweep', session: sid, reason: 'error', err: String(e.message || e).slice(0, 200) }); }
      }
      const { rows: [t] } = await db.query('SELECT count(*)::int n FROM chunks');
      console.log(`sweep: ${files} transcripts with news, ${chunks} new chunks, ${errors} errors, ${t.n} chunks total`);
      if (errors) process.exitCode = 1;
      return;
    }
    const [file] = positional();
    if (!file) throw new Error('usage: quietmem index <file> | --sweep | --hook <adapter>');
    const adapter = getAdapter(opt('adapter', 'claude-code'));
    try { const r = await indexFile(db, cfg, emb, adapter, file, opt('session')); log({ mode: 'file', ...r }); if (!flag('session')) console.log(JSON.stringify(r)); }
    catch (e) { log({ mode: 'file', reason: 'error', err: String(e.message || e).slice(0, 200) }); throw e; }
  });
}
