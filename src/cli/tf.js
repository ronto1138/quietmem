// `tf`: rebuild the term-frequency file (and fill `dense` for chunks indexed before 0.4.0).

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { withDb, writeAtomic } from './util.js';

export async function tf(cfg, args) {
  const { opt } = args;
  const { terms, denseKeys } = await import('../terms.js');
  const { hasDense } = await import('../db.js');
  const MIN_KEEP = Number(opt('min', 30));
  let projects = {}, chunks = 0, filled = 0, dense = false;
  const df = new Map();
  await withDb(cfg, async db => {
    await db.query('SET statement_timeout = 0');
    const { rows: pr } = await db.query('SELECT project, count(*)::int n FROM chunks GROUP BY project ORDER BY 2 DESC');
    projects = Object.fromEntries(pr.map(r => [r.project, r.n]));
    dense = await hasDense(db);
    // In pages by id, so memory stays flat however big the corpus grows. Chunks indexed before 0.4.0 get
    // their dense words (Chinese, Japanese, Thai...) on the way.
    for (let last = 0; ;) {
      const { rows } = await db.query(`SELECT id, content${dense ? ', dense IS NULL AS missing' : ''} FROM chunks WHERE id > $1 ORDER BY id LIMIT 5000`, [last]);
      if (!rows.length) break;
      const fill = [];
      for (const { id, content, missing } of rows) {
        for (const t of terms(content)) df.set(t, (df.get(t) || 0) + 1);
        const d = missing && denseKeys(content);
        if (d) fill.push({ id, d });
      }
      if (fill.length) {
        await db.query(`UPDATE chunks c SET dense = ARRAY(SELECT jsonb_array_elements_text(u.d))
          FROM jsonb_to_recordset($1::jsonb) AS u(id bigint, d jsonb) WHERE c.id = u.id`, [JSON.stringify(fill)]);
        filled += fill.length;
      }
      chunks += rows.length; last = rows[rows.length - 1].id;
    }
  });
  const kept = Object.fromEntries([...df].filter(([, n]) => n >= MIN_KEEP).sort((a, b) => b[1] - a[1]));
  mkdirSync(cfg.dataDir, { recursive: true });
  writeAtomic(join(cfg.dataDir, 'term-frequencies.json'), JSON.stringify({ built: new Date().toISOString(), chunks, min_keep: MIN_KEEP, projects, df: kept }));
  if (filled) console.log(`dense words added to ${filled} chunks indexed before 0.4.0`);
  if (!dense) console.log('run `quietmem init` to add the index for Chinese, Japanese, Thai... (then `quietmem tf` again)');
  console.log(`chunks=${chunks} projects=${Object.keys(projects).length} vocabulary=${df.size} kept(df>=${MIN_KEEP})=${Object.keys(kept).length}`);
}
