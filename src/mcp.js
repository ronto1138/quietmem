// MCP server over stdio: makes quietmem usable from any MCP client (Cursor, Codex CLI, Windsurf, Zed,
// Claude Desktop, ...). Clients without prompt hooks cannot inject memory automatically, so the model
// asks for it through these tools.
//
//   search_memory   hybrid search (vector + rare query terms, recall.hybrid), no precision gates (the model asked explicitly)
//   recall_memory   the same gated recall the hooks use: returns nothing unless it is confident
//   get_context     today's date and the context files (what a session-start hook would inject)
//   save_memory     the model writes a summary worth remembering; it is indexed at once (src/notes.js)

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { connect } from './db.js';
import { makeEmbedder } from './embedder.js';
import { redact } from './redact.js';
import * as R from './recall.js';
import { projectOf } from './projects.js';
import { buildContext } from './context.js';
import { appendNote } from './notes.js';
import { indexFile } from './indexer.js';
import jsonl from './adapters/jsonl.js';

// Sent to the client at connect; clients that support it (Claude Desktop does) show it to the model.
const INSTRUCTIONS = `quietmem is the user's local memory of past conversations.
- At the start of a conversation, call get_context once: it gives today's date and the user's standing notes.
- When the user refers to earlier work, decisions or context you do not have, call search_memory.
- Before the conversation ends, or when something durable was decided (a decision, a preference, a fact about
  a project), call save_memory with a short self-contained summary. Never include secrets.`;

export async function serve(cfg) {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const server = new McpServer({ name: 'quietmem', version }, { instructions: INSTRUCTIONS });
  const emb = makeEmbedder(cfg);
  const tf = R.loadTermFrequencies(cfg);
  const entities = R.loadEntities(cfg, tf);
  // The project this server works for: QUIETMEM_PROJECT, else the folder the client started it in.
  // It decides which private projects are visible (recall.private) and the 'project' scope.
  const current = process.env.QUIETMEM_PROJECT || projectOf(process.cwd(), cfg, null);
  const text = t => ({ content: [{ type: 'text', text: t }] });

  async function rowsFor(query, opts) {
    const vec = await emb.query(query.slice(0, 2000));
    const db = await connect(cfg);
    try { await db.query(R.searchSettings(cfg)); return await R.candidates(db, cfg, vec, { ...opts, current }); }
    finally { await db.end().catch(() => {}); }
  }

  server.tool('search_memory',
    'Search past conversations with the user (all projects unless one is given). Use it when the user refers to earlier work, decisions or context you do not have.',
    { query: z.string().min(3), limit: z.number().int().min(1).max(20).optional(), project: z.string().optional() },
    async ({ query, limit = 8, project }) => {
      const vec = await emb.query(query.slice(0, 2000));
      const db = await connect(cfg);
      let rows;
      try { await db.query(R.searchSettings(cfg)); ({ rows } = await R.hybrid(db, cfg, vec, query, tf, { project, current, limit })); }
      finally { await db.end().catch(() => {}); }
      if (!rows.length) return text('No matching fragments.');
      return text(rows.map(r => `— ${r.d} · ${r.project} · similarity ${r.s.toFixed(2)}${r.rl ? ' · matches text' : ''}\n${redact(r.content).slice(0, 900)}`).join('\n\n'));
    });

  server.tool('recall_memory',
    'High-precision recall for the current user message: returns past fragments only when they clearly match, otherwise nothing.',
    { message: z.string().min(1) },
    async ({ message }) => {
      const q = R.prepare(message, cfg, { entities, tf });
      if (q.stop) return text(`No recall (${q.stop}).`);
      const picked = R.pick(await rowsFor(message, { lexTerms: q.lexTerms }), cfg, q);
      return text(picked.length ? R.render(picked, cfg).text : 'No recall (no_match).');
    });

  server.tool('get_context',
    "Call once at the start of a conversation: today's date, the user's standing notes and project memory, and pending memory proposals.",
    { project: z.string().optional() },
    async ({ project }) => text(buildContext(cfg, { project: project || current })));

  server.tool('save_memory',
    'Save a short, self-contained summary of something worth remembering from this conversation (a decision, a preference, a fact about a project, what was done). It becomes searchable at once. Never include secrets.',
    { summary: z.string().min(60).max(8000), project: z.string().optional() },
    async ({ summary, project }) => {
      const label = project || current;
      let path;
      try { path = appendNote(cfg, { project: label, text: summary }); }
      catch (e) { return text(String(e.message || e)); }
      let db;
      try { db = await connect(cfg); const r = await indexFile(db, cfg, emb, jsonl, path); return text(`Saved to ${label} (${r.chunks ?? 0} new chunks).`); }
      catch (e) { return text(`Saved to ${label}; indexing failed (${e.code || e.message}); the next \`quietmem index --sweep\` will retry.`); }
      finally { await db?.end().catch(() => {}); }
    });

  await server.connect(new StdioServerTransport());
}
