// `setup`, `init` and `install claude-code`: everything that prepares a machine.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { maskUrl } from '../config.js';
import { withDb, writeAtomic, errMsg, hint } from './util.js';
import { indexCommand } from './index-command.js';
import { tf } from './tf.js';

export async function init(cfg) {
  const { schemaSql } = await import('../db.js');
  await withDb(cfg, db => db.query(schemaSql(cfg)));
  console.log(`schema ready (${cfg.embedder.dimensions} dimensions, ${cfg.database.index} index) at ${maskUrl(cfg.database.url)}`);
}

export async function setup(cfg, args) {
  const { flag, version: VERSION } = args;
  const { homedir } = await import('node:os');
  console.log(`quietmem ${VERSION} setup\n`);
  if (cfg.path) console.log(`1. config: ${cfg.path}`);
  else {
    const p = join(homedir(), '.quietmem', 'config.json');
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify({
      index: { sources: [{ adapter: 'claude-code', dir: '~/.claude/projects' }], exclude: [] },
      recall: { entities: [], private: [] },
      projects: { rules: [] },
    }, null, 2) + '\n');
    console.log(`1. config: created ${p} (edit it later: entities, private projects, exclusions)`);
  }
  const { connect } = await import('../db.js');
  try { const db = await connect(cfg); await db.end(); console.log(`2. database: ${maskUrl(cfg.database.url)} ok`); }
  catch (e) {
    console.log(`2. database: ${maskUrl(cfg.database.url)} FAILED: ${errMsg(e)}`);
    console.log(`   ${hint(e) || 'check QUIETMEM_DATABASE_URL'}`);
    console.log('   To start one, in the quietmem folder:');
    console.log('     export QUIETMEM_DB_PASSWORD="$(openssl rand -hex 16)" && docker compose up -d');
    console.log('     export QUIETMEM_DATABASE_URL="postgresql://quietmem:${QUIETMEM_DB_PASSWORD}@localhost:5433/quietmem"');
    process.exitCode = 1; return;
  }
  const { makeEmbedder } = await import('../embedder.js');
  try {
    const v = await makeEmbedder(cfg).query('quietmem setup');
    console.log(`3. embedder: ${cfg.embedder.model}, ${v.length} dimensions ok`);
    if (v.length !== Number(cfg.embedder.dimensions)) {
      console.log(`   but embedder.dimensions is ${cfg.embedder.dimensions}: fix the config first`);
      process.exitCode = 1; return;
    }
  } catch (e) {
    console.log(`3. embedder: FAILED: ${errMsg(e)}`);
    if (cfg.embedder.provider === 'ollama') console.log(`   install Ollama (https://ollama.com), then: ollama pull ${cfg.embedder.model}`);
    process.exitCode = 1; return;
  }
  process.stdout.write('4. schema: '); await init(cfg);
  process.stdout.write('5. index: '); await indexCommand(cfg, { ...args, flag: n => n === 'sweep' || args.flag(n) });
  process.stdout.write('6. term frequencies: '); await tf(cfg, args);
  if (flag('hooks')) { process.stdout.write('7. hooks: '); await installClaudeCode({ write: true, self: args.self }); }
  else console.log('7. hooks: run `quietmem install claude-code --write` for automatic recall in Claude Code (MCP clients: see README)');
  console.log('\nDone. Try: quietmem recall "what did we decide about <something you worked on>" --debug');
}

export async function install(cfg, args) {
  const { flag, argv } = args;
  if (argv[1] !== 'claude-code') throw new Error('usage: quietmem install claude-code [--write | --remove]');
  await installClaudeCode({ write: flag('write'), remove: flag('remove'), self: args.self });
}

export async function installClaudeCode({ write = false, remove = false, self } = {}) {
  const cmdLine = `node "${self.replace(/\\/g, '/')}"`;
  const hooks = {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: `${cmdLine} recall --hook claude-code`, timeout: 5 }] }],
    Stop: [{ hooks: [{ type: 'command', command: `${cmdLine} index --hook claude-code`, timeout: 5 }] }],
  };
  if (!write && !remove) { console.log(JSON.stringify({ hooks }, null, 2)); console.error('\nAdd this to ~/.claude/settings.json, or rerun with --write to merge it.'); return; }
  const { homedir } = await import('node:os');
  const p = join(homedir(), '.claude', 'settings.json');
  let s = {}, bak = null;
  if (existsSync(p)) {
    const before = readFileSync(p, 'utf8');
    try { s = JSON.parse(before); }
    catch (e) { throw new Error(`${p} is not valid JSON (${e.message}); fix it or merge the hooks by hand (run without --write to print them)`); }
    // One backup per run, never overwritten: a second run must not replace the original with an already-merged copy.
    const stamp = new Date().toISOString().replace(/[-:.]/g, '');
    bak = `${p}.bak-quietmem-${stamp}`;
    for (let i = 1; existsSync(bak); i++) bak = `${p}.bak-quietmem-${stamp}-${i}`;
    writeFileSync(bak, before, { flag: 'wx' });
  }
  s.hooks = s.hooks || {};
  for (const [ev, entries] of Object.entries(hooks)) {
    const cur = (s.hooks[ev] || []).filter(e => !JSON.stringify(e).includes(' recall --hook claude-code') && !JSON.stringify(e).includes(' index --hook claude-code'));
    s.hooks[ev] = remove ? cur : [...cur, ...entries];
    if (!s.hooks[ev].length) delete s.hooks[ev];
  }
  mkdirSync(dirname(p), { recursive: true });
  writeAtomic(p, JSON.stringify(s, null, 2) + '\n');
  console.log(`hooks ${remove ? 'removed from' : 'written to'} ${p}${bak ? ` (backup: ${bak})` : ''}`);
}
