# Changelog

## Unreleased

- **Search finds rare names.** `quietmem search` and the MCP `search_memory` are now hybrid: the nearest
  vectors and the chunks that contain the query's rare words, fused by rank (Reciprocal Rank Fusion, k = 60).
  Each word weighs by its IDF from `quietmem tf`, so a common word does not count like a proper name. An
  embedding gives little weight to a short, unusual name: on a real corpus, sections that such a name should
  find moved from rank 250 and 21 to 3. Words of 3 letters and up count, minus a short stopword list.
  `quietmem search` prints the terms it used and each hit's rank in both lists. The recall hook and
  `recall_memory` keep their gates and do not change. Details in `docs/design.md`.
- **Searching one project returns what you asked for.** `quietmem search --project` and the MCP
  `search_memory` with `project` could return far fewer rows than the limit (4 of 60 seen), because the
  vector index filters by project after collecting its candidates. They now scan that project exactly
  (75–250 ms on 21k chunks). Details in `docs/performance.md`.
- **Notes are indexed one per chunk.** Short consecutive notes (`save_memory`, or summaries appended to
  `<dataDir>/notes/<project>.jsonl` by other tools) were merged into one chunk of up to 1200 characters, so two
  topics shared one embedding and both scored lower; one summary section was hard to find at all. Each note is
  now its own chunk. Only new notes change; to re-chunk old ones, delete the notes sessions from `chunks`
  and `index_state` and run `quietmem index --sweep`.
- **Multi-word entities now open the gate.** `"Juan Pérez"`, `"billing service"` or `"acme.io"` in
  `recall.entities` never matched before, because prompts were compared one word at a time. They now match
  when their words appear in a row. Single-word matching is unchanged.
- **`quietmem tf` reads the corpus in pages** of 5,000 chunks instead of loading all of it at once, so memory
  stays flat as the index grows.
- Recall never injects the header alone when no fragment fits in `maxChars`.
- Tests: unit tests for the above; the end-to-end test also runs `quietmem search`.

## 0.3.0 — 2026-11-29

Memory for clients without hooks, starting with Claude Desktop and claude.ai.

- **`get_context` MCP tool and `quietmem context`**: today's date in your time zone, the files in
  `context.files` (`{project}` templates) and pending proposals: what a session-start hook would inject.
- **`save_memory` MCP tool** (#8): the model saves a short summary; it goes to `<dataDir>/notes/<project>.jsonl`,
  is indexed at once and reaches the nightly distiller. Text that looks like a secret is refused.
- **`quietmem import claude-ai <export>`**: indexes a claude.ai / Claude Desktop data export, one JSONL file
  per conversation. A newer export indexes only what grew; an edited conversation is dropped and indexed again.
- The MCP server sends instructions telling the model when to call each tool.
- `index --sweep` always reads the notes and imports folders.
- New guide, [docs/claude-desktop.md](docs/claude-desktop.md): setup from zero for people who only use Claude Desktop.

## 0.2.2 — 2026-11-25

- **Indexing skips repeats within a session.** A scheduled prompt (a `/loop` or cron watcher) sends the same
  message every few minutes; one real session stored 717 copies of one chunk, which crowded out recall.
  Chunks the session already has, and repeats inside a block, are neither embedded nor stored. Existing
  databases can drop old repeats with:
  `DELETE FROM chunks c USING chunks d WHERE c.session_id = d.session_id AND c.content = d.content AND c.id > d.id;`
- **`database.efSearch` default 40 → 100.** Measured on 58k chunks against an exact scan: 40 found 85% of the
  true top 30, 100 found 92–95%, still at 15–40 ms. Numbers and the IVFFlat comparison in `docs/performance.md`.
- **`quietmem proposals status`**: pending proposals per project, flagged near (two thirds) or at
  `maxPending`. At the cap the nightly run skips the project without saying so; `doctor` now warns too.

## 0.2.1 — 2026-11-22

- README: install from npm, badges. Publish workflow stages releases on npm for a maintainer to approve.

## 0.2.0 — 2026-11-22

First version on npm: `npm install -g quietmem`.

- **Privacy controls**: `index.exclude` (never index a project), `recall.private` (recall a project only
  inside itself), `recall.scope: "project"`, and `quietmem forget` (by session, project or date; dry run
  by default). The MCP server applies them using the folder it starts in or `QUIETMEM_PROJECT`.
- Project labels count as entities (`recall.projectsAsEntities`), unless the label is a common word.
- `quietmem setup`: config, schema, index, term frequencies and hooks in one command.
- `quietmem stats`: injection ratio, outcomes, latency and per-phase timings from the recall log.
- `quietmem install claude-code --remove`, `quietmem --version`.
- `doctor` keeps checking the database when the embedder fails; common errors come with a hint.
- End-to-end test against a real pgvector in CI, with a fake embedder.
- Schema: `index_state.excluded` (added by `quietmem init`, safe on existing databases).

## 0.1.0 — 2026-11-21

First public version, generalized from the author's private setup.

- Recall with precision gates, hard time budget and per-phase timing logs.
- Incremental indexing by byte offset; adapters for Claude Code and a generic JSONL format.
- MCP server (`search_memory`, `recall_memory`).
- Embedders: Ollama and any OpenAI-compatible endpoint.
- Memory proposals through any configured command, with expiry.
- `quietmem doctor`, `quietmem install claude-code`, secret checks for contributors.
