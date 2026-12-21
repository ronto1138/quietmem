// Text of `quietmem help`. Add a line here when a command or flag is added.

export const helpText = version => `quietmem ${version} — local, precision-first memory for AI coding agents

Setup
  quietmem setup [--hooks]              first run: config, schema, index, term frequencies (and hooks)
  quietmem init                         create tables and indexes (needs pgvector)
  quietmem doctor                       check config, database and embedder; time each recall phase
  quietmem install claude-code [--write | --remove]   print, merge or remove the Claude Code hooks

Indexing
  quietmem index --sweep                index everything new in the configured sources
  quietmem index <file> [--adapter a]   index one transcript
  quietmem index --hook <adapter>       hook mode: read the event on stdin, index in the background
  quietmem tf                           rebuild term frequencies (run after big corpus changes)
  quietmem import claude-ai <path>      index a claude.ai / Claude Desktop data export (folder or conversations.json)

Recall
  quietmem recall --hook <adapter>      hook mode: read the prompt event on stdin, print fragments (or nothing)
  quietmem recall "text" [--debug]      try the gates on a prompt
  quietmem search "text" [--limit n] [--project p]   hybrid search (vector + rare terms), no gates
  quietmem context [--project p]        what get_context returns: today's date and the context files
  quietmem mcp                          MCP server over stdio (search_memory, recall_memory, get_context, save_memory)

Your data
  quietmem stats [--days n] [--json]    how often recall searched, injected or stayed quiet, and how fast
  quietmem forget --session id | --project p | --before YYYY-MM-DD [--yes]   delete indexed chunks

Proposals
  quietmem distill [--date YYYY-MM-DD] [--project p] [--force]
  quietmem proposals expire [--dry-run]

Options: --config <file>, --version. Config: $QUIETMEM_CONFIG, ./quietmem.config.json or ~/.quietmem/config.json.
`;
