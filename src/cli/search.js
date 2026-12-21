// `recall "text"` (try the gates), `search`, `context`.

import { withDb } from './util.js';
import { recallHook } from './recall-hook.js';

export async function recall(cfg, args) {
  const { flag, opt, positional } = args;
  if (flag('hook')) return recallHook(cfg, args, opt('hook'));
  const prompt = positional().join(' ');
  const R = await import('../recall.js');
  if (!prompt) throw new Error('usage: quietmem recall "text" [--debug] [--project p]');
  const tf = R.loadTermFrequencies(cfg);
  const q = R.prepare(prompt, cfg, { entities: R.loadEntities(cfg, tf), tf });
  if (q.stop) { console.log(`no recall: ${q.stop}`); return; }
  console.error(`terms=${[...q.qTerms].join(',')} named=${q.named.join(',')} intent=${q.intent} lex=${q.lexTerms.join(',')}`);
  const { makeEmbedder } = await import('../embedder.js');
  const vec = await makeEmbedder(cfg).query(prompt.slice(0, 2000));
  const rows = await withDb(cfg, async db => { await db.query(R.searchSettings(cfg)); return R.candidates(db, cfg, vec, { lexTerms: q.lexTerms, prompt, tf, ...(opt('project') ? { current: opt('project') } : {}) }); });
  const picked = R.pick(rows, cfg, q, flag('debug') ? m => console.error(m) : null);
  console.log(R.render(picked, cfg).text || 'no recall: no_match');
}

export async function search(cfg, args) {
  const { opt, positional } = args;
  const text = positional().join(' ');
  if (!text) throw new Error('usage: quietmem search "text" [--limit n] [--project p]');
  const R = await import('../recall.js');
  const { redact } = await import('../redact.js');
  const { makeEmbedder } = await import('../embedder.js');
  const vec = await makeEmbedder(cfg).query(text);
  const { terms, rows } = await withDb(cfg, async db => {
    await db.query(R.searchSettings(cfg));
    return R.hybrid(db, cfg, vec, text, R.loadTermFrequencies(cfg), { project: opt('project'), limit: Number(opt('limit', 8)) });
  });
  console.log(`text terms: ${terms.join(', ') || 'none'}`);
  const rank = v => v ?? '-';
  for (const r of rows) console.log(`\n— ${r.d} · ${r.project} · ${r.s.toFixed(3)} (vector ${rank(r.rv)} · text ${rank(r.rl)})\n${redact(r.content).slice(0, 600)}`);
}

export async function context(cfg, args) {
  const { opt } = args;
  const { buildContext } = await import('../context.js');
  const { projectOf } = await import('../projects.js');
  process.stdout.write(buildContext(cfg, { project: opt('project') || process.env.QUIETMEM_PROJECT || projectOf(process.cwd(), cfg, null) }));
}
