// `forget`: delete indexed chunks.

import { withDb } from './util.js';

export async function forget(cfg, args) {
  const { flag, opt } = args;
  const session = opt('session'), project = opt('project'), before = opt('before');
  if (!session && !project && !before) throw new Error('usage: quietmem forget --session id | --project p | --before YYYY-MM-DD [--yes]');
  if (before && !/^\d{4}-\d\d-\d\d$/.test(before)) throw new Error('--before must be YYYY-MM-DD');
  const params = [], where = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (session) add('session_id = ?', session);
  if (project) add('project = ?', project);
  if (before) add('ts < ?::date', before);
  const w = where.join(' AND ');
  await withDb(cfg, async db => {
    const { rows: [c] } = await db.query(`SELECT count(*)::int n, count(DISTINCT session_id)::int s FROM chunks WHERE ${w}`, params);
    if (!flag('yes')) { console.log(`would delete ${c.n} chunks from ${c.s} sessions. Rerun with --yes to delete them.`); return; }
    await db.query(`DELETE FROM chunks WHERE ${w}`, params);
    console.log(`deleted ${c.n} chunks from ${c.s} sessions.`);
    // index_state stays on purpose: those transcripts are not read again, only lines appended later.
    if (project) {
      const { isExcluded } = await import('../indexer.js');
      if (!isExcluded(cfg, project)) console.log(`new sessions of "${project}" will still be indexed: add it to index.exclude to stop that.`);
    }
    console.log('run `quietmem tf` to refresh term frequencies.');
  });
}
