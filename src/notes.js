// Notes and imports: conversations that do not leave a transcript on disk.
//
// Claude Desktop, claude.ai and most chat apps keep their conversations in the cloud, so there is nothing for
// the indexer to read. Two ways in, both written as JSONL files under dataDir and indexed like any transcript
// (append-only, so the byte-offset indexer works unchanged, and `index --sweep` picks them up too):
//
//   notes/<project>.jsonl          what the model saved with the MCP save_memory tool
//   imports/claude-ai/<uuid>.jsonl one file per conversation of a claude.ai data export

import { appendFileSync, readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { looksLikeSecret } from './redact.js';

export const notesDir = cfg => join(cfg.dataDir, 'notes');
export const importsDir = (cfg, kind) => join(cfg.dataDir, 'imports', kind);

const safeName = s => String(s).replace(/[^\w.-]+/g, '_').slice(0, 80) || 'default';

/** Append a note; returns the file to index. Refuses text that looks like it carries a secret. */
export function appendNote(cfg, { project, text, now = new Date() }) {
  const body = String(text || '').trim();
  if (body.length < 60) throw new Error('note too short: write a self-contained summary (at least 60 characters)');
  if (body.length > 8000) throw new Error('note too long: keep it under 8000 characters');
  if (looksLikeSecret(body)) throw new Error('note not saved: it looks like it contains a secret (key, token or password)');
  const label = project || 'default';
  const path = join(notesDir(cfg), `${safeName(label)}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify({ role: 'assistant', content: `[saved note] ${body}`, ts: now.toISOString(), project: label }) + '\n');
  return path;
}

// ---------------------------------------------------------------- claude.ai export

const textOfMessage = m => {
  if (Array.isArray(m.content)) {
    const t = m.content.filter(b => b && b.type === 'text' && b.text).map(b => b.text).join('\n').trim();
    if (t) return t;
  }
  return String(m.text || '').trim();
};

/** One claude.ai conversation → JSONL text (deterministic: the same conversation always gives the same bytes). */
export function claudeAiToJsonl(conv, project) {
  const lines = [];
  for (const m of conv.chat_messages || []) {
    const role = m.sender === 'human' ? 'user' : m.sender === 'assistant' ? 'assistant' : null;
    const text = role && textOfMessage(m);
    if (!text) continue;
    lines.push(JSON.stringify({ role, content: text, ts: m.created_at || conv.created_at || null, project }));
  }
  return lines.length ? lines.join('\n') + '\n' : '';
}

/** Path of conversations.json from a file or an unzipped export folder. */
export function findExport(input) {
  if (/\.zip$/i.test(input)) throw new Error('unzip the export first, then pass the folder or its conversations.json');
  if (!existsSync(input)) throw new Error(`not found: ${input}`);
  if (statSync(input).isDirectory()) {
    const p = join(input, 'conversations.json');
    if (!existsSync(p)) throw new Error(`no conversations.json in ${input}`);
    return p;
  }
  return input;
}

/**
 * Write each conversation of a claude.ai export as JSONL. Returns what changed:
 *   { path, sessionId, status: 'new' | 'grown' | 'rewritten' } for each file that needs indexing.
 * 'rewritten' means the conversation changed in the middle (an edited message): its old chunks must be
 * dropped before indexing, because the indexer only reads what was appended.
 */
export function writeClaudeAiExport(cfg, input, { project = cfg.import.claudeAi.project } = {}) {
  const convs = JSON.parse(readFileSync(findExport(input), 'utf8'));
  if (!Array.isArray(convs)) throw new Error('conversations.json is not a list of conversations');
  const dir = importsDir(cfg, 'claude-ai');
  mkdirSync(dir, { recursive: true });
  const changed = [];
  let skipped = 0;
  for (const c of convs) {
    if (!c || !c.uuid) { skipped++; continue; }
    const text = claudeAiToJsonl(c, project);
    if (!text) { skipped++; continue; }
    const sessionId = `claude-ai-${safeName(c.uuid)}`;
    const path = join(dir, `${sessionId}.jsonl`);
    const old = existsSync(path) ? readFileSync(path, 'utf8') : null;
    if (old === text) continue;
    const status = old === null ? 'new' : text.startsWith(old) ? 'grown' : 'rewritten';
    writeFileSync(path, text);
    changed.push({ path, sessionId, status });
  }
  return { total: convs.length, skipped, changed };
}

/** Extra sources that live under dataDir: always swept, whatever index.sources says. */
export function internalSources(cfg) {
  return [notesDir(cfg), importsDir(cfg, 'claude-ai')].filter(existsSync).map(dir => ({ adapter: 'jsonl', dir }));
}
