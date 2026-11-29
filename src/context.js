// Start-of-conversation context, for harnesses without a session-start hook (Claude Desktop and other MCP
// clients call the get_context tool; anything else can run `quietmem context`).
//
// What it gives: today's date in your time zone (models do not know it, and stale notes read as current
// without it), the files listed in context.files (a global notes file, the project's memory index...), and
// how many memory proposals of this project wait for review. No database, no embedder: it is only files.

import { readFileSync, existsSync, statSync } from 'node:fs';
import { expandHome } from './config.js';
import { pendingFor } from './proposals.js';

const fmtDay = (d, tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(d);
const fmtTime = (d, tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
const dayKey = (d, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);

/** Paths of the context files for a project, '{project}' replaced; templates without a project are skipped. */
export function contextFiles(cfg, project) {
  return (cfg.context.files || [])
    .filter(f => project || !String(f).includes('{project}'))
    .map(f => expandHome(String(f).replaceAll('{project}', project || '')));
}

export function buildContext(cfg, { project = null, now = new Date() } = {}) {
  const tz = cfg.context.timezone || cfg.distill.timezone || 'UTC';
  const L = [`[quietmem] Today is ${fmtDay(now, tz)}, ${fmtTime(now, tz)} (${tz}).` + (project ? ` Project: ${project}.` : '')];
  let budget = cfg.context.maxChars;
  for (const f of contextFiles(cfg, project)) {
    if (!existsSync(f)) continue;
    const st = statSync(f);
    if (!st.isFile()) continue;
    const days = Math.round((Date.parse(dayKey(now, tz)) - Date.parse(dayKey(st.mtime, tz))) / 86400000);
    let body = readFileSync(f, 'utf8').trim();
    if (body.length > budget) body = body.slice(0, Math.max(0, budget)) + '\n[... truncated: context.maxChars]';
    budget -= body.length;
    L.push('', `## ${f} (last changed ${days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`})`, '', body);
    if (budget <= 0) break;
  }
  if (project) {
    const n = pendingFor(cfg.distill.outDir, project);
    if (n) L.push('', `[quietmem] ${n} memory proposals of ${project} wait for review in ${cfg.distill.outDir}. Do not review them unless the user asks.`);
  }
  return L.join('\n') + '\n';
}
