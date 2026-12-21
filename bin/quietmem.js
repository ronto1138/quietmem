#!/usr/bin/env node
// quietmem — local, precision-first memory for AI coding agents. Run `quietmem help`.
//
// A thin dispatcher: parse the command line, load the config, run src/cli/<command>.js. The commands live in
// src/cli/ (see commands.js for the table). Hook mode is fail-silent: on ANY failure the process exits 0 and
// prints nothing, so a broken install can never get in the way of the agent (test/hook.test.js).

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// QUIETMEM_DISABLE=1: a session that should neither be recalled into nor indexed (e.g. the distiller itself).
if (process.env.QUIETMEM_DISABLE) process.exit(0);

const T0 = performance.now();
const SELF = fileURLToPath(import.meta.url);
const { parseArgs } = await import('../src/cli/args.js');
const args = parseArgs(process.argv.slice(2));
const { cmd, flag, configFile } = args;
const HOOK = (cmd === 'recall' || cmd === 'index') && flag('hook');   // hook mode must never surface an error

const version = JSON.parse(readFileSync(join(dirname(SELF), '..', 'package.json'), 'utf8')).version;
if (cmd === '--version' || cmd === '-v' || cmd === 'version') { console.log(version); process.exit(0); }

const { loadConfig } = await import('../src/config.js');
let cfg;
try { cfg = loadConfig({ file: configFile }); }
catch (e) {
  if (HOOK) process.exit(0);
  console.error(`quietmem: cannot read the config${configFile ? ` (${configFile})` : ''}: ${e.message}`); process.exit(1);
}
Object.assign(args, { t0: T0, self: SELF, version });

const { commands } = await import('../src/cli/commands.js');
const { helpText } = await import('../src/cli/help.js');
const run = (Object.hasOwn(commands, cmd) ? commands[cmd] : null) || (cmd && cmd !== 'help' ? null : () => console.log(helpText(version)));
if (!run) { console.error(`unknown command "${cmd}"\n\n${helpText(version)}`); process.exit(2); }
try { await run(cfg, args); }
catch (e) {
  if (HOOK) process.exit(0);
  const { errMsg, hint } = await import('../src/cli/util.js');
  const h = hint(e); console.error(`quietmem ${cmd}: ${errMsg(e)}${h ? `\n  ${h}` : ''}`); process.exit(1);
}
