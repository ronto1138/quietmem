// Command table: name -> loader. Modules load on demand, so a hook only pays for the code it runs.
// To add a command: write src/cli/<name>.js exporting async (cfg, args), register it here, add a line to help.js,
// and a test. `args` comes from args.js (flag, opt, positional, argv) plus t0, self, configFile and version.

const load = (file, name) => async (cfg, args) => (await import(file))[name](cfg, args);

export const commands = {
  init: load('./setup.js', 'init'),
  setup: load('./setup.js', 'setup'),
  install: load('./setup.js', 'install'),
  doctor: load('./doctor.js', 'doctor'),
  index: load('./index-command.js', 'indexCommand'),
  tf: load('./tf.js', 'tf'),
  import: load('./import.js', 'importCommand'),
  recall: load('./search.js', 'recall'),
  search: load('./search.js', 'search'),
  context: load('./search.js', 'context'),
  warm: load('./recall-hook.js', 'warm'),
  mcp: load('./mcp.js', 'mcp'),
  stats: load('./stats.js', 'stats'),
  forget: load('./forget.js', 'forget'),
  distill: load('./distill.js', 'distillCommand'),
  proposals: load('./distill.js', 'proposals'),
};
