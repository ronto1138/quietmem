// Command-line parsing. Deliberately tiny and dependency-free (this runs on every hook).
//
// `--config <file>` is global and may appear anywhere. A flag is `--name`; an option is `--name value` for the
// names in WITH_VALUE; everything else after the command that does not start with `--` is positional text.
// (util.parseArgs was considered: it rejects unknown flags and treats a value starting with `--` differently,
// which would change what hooks and scripts that already pass `--session -x` accept.)

export const WITH_VALUE = new Set(['--config', '--adapter', '--session', '--limit', '--project', '--date', '--hook', '--min', '--days', '--before']);

/** @param {string[]} raw process.argv.slice(2) */
export function parseArgs(raw) {
  const ci = raw.indexOf('--config');
  const configFile = ci >= 0 ? raw[ci + 1] : undefined;
  const argv = ci >= 0 ? [...raw.slice(0, ci), ...raw.slice(ci + 2)] : raw;
  return {
    configFile,
    argv,
    cmd: argv[0],
    flag: n => argv.includes(`--${n}`),
    opt: (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; },
    positional: () => argv.slice(1).filter((a, i, all) => !a.startsWith('--') && !WITH_VALUE.has(all[i - 1])),
  };
}
