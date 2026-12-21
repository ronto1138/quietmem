// `distill` and `proposals`.

import { withDb } from './util.js';

export async function distillCommand(cfg, args) {
  const { t0: T0 } = args;
  const { flag, opt } = args;
  const { distill, dayKey } = await import('../distill.js');
  const { makeLog } = await import('../log.js');
  const day = opt('date') || dayKey(new Date(Date.now() - 86400000), cfg.distill.timezone);
  const log = makeLog(cfg, 'distill', T0);
  await withDb(cfg, db => distill(db, cfg, { day, project: opt('project'), force: flag('force'), log: r => log({ day, ...r }) }));
}

export async function proposals(cfg, args) {
  const { flag, argv } = args;
  if (argv[1] === 'status') {
    const { status } = await import('../proposals.js');
    const rows = status(cfg.distill.outDir, cfg.distill.maxPending);
    if (!rows.length) return console.log('no pending proposals');
    const tag = { full: `FULL: no new proposals until reviewed`, near: 'near the cap', ok: '' };
    for (const r of rows) console.log(`${r.project.padEnd(24)} ${String(r.pending).padStart(3)}/${cfg.distill.maxPending}  ${tag[r.level]}`);
    return;
  }
  if (argv[1] !== 'expire') throw new Error('usage: quietmem proposals status | quietmem proposals expire [--dry-run]');
  const { expire } = await import('../proposals.js');
  const moved = expire(cfg.distill.outDir, { days: cfg.distill.expireDays, dryRun: flag('dry-run') });
  console.log(`${flag('dry-run') ? '[dry run] ' : ''}${moved.length} files expired, ${moved.reduce((a, m) => a + m.pending, 0)} proposals`);
}
