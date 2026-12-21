// `stats`: what the recall log says.

import { existsSync } from 'node:fs';
import { join } from 'node:path';

export async function stats(cfg, args) {
  const { flag, opt } = args;
  const { summarize } = await import('../stats.js');
  const file = join(cfg.dataDir, 'recall.log.jsonl');
  if (!existsSync(file)) { console.log(`no recall log yet (${file}): it fills as the hooks run`); return; }
  const { readLog } = await import('../log.js');
  const s = summarize(readLog(file), { days: Number(opt('days', 7)) });
  if (flag('json')) { console.log(JSON.stringify(s, null, 2)); return; }
  console.log(`last ${s.days} days: ${s.total} prompts, ${s.searched} searched, ${s.injected} injected ` +
    `(${s.injectedPct}% of prompts, ${s.injectedOfSearchedPct}% of searches)`);
  console.log('outcomes:   ' + Object.entries(s.reasons).map(([k, v]) => `${k} ${v}`).join(' · '));
  if (s.searched) {
    console.log(`latency:    p50 ${s.ms.p50} ms · p90 ${s.ms.p90} ms · max ${s.ms.max} ms · over budget ${s.overBudget}`);
    console.log('phases p50: ' + Object.entries(s.phases).map(([k, v]) => `${k} ${v}`).join(' · ') + '  (ms since start)');
  }
  for (const w of s.warnings) console.log(`warn: ${w}`);
}
