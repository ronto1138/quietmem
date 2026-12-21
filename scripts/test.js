// Runs every test/*.test.js with the node test runner. `node --test test/*.test.js` relies on the shell to
// expand the glob, and neither PowerShell nor cmd does it (Node 20 on Windows fails with "Could not find").
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'test');
const files = readdirSync(dir).filter(f => f.endsWith('.test.js')).sort().map(f => join('test', f));
const r = spawnSync(process.execPath, ['--test', ...files, ...process.argv.slice(2)], { stdio: 'inherit', cwd: join(dir, '..') });
process.exit(r.status ?? 1);
