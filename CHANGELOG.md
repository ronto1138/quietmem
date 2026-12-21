# Changelog

## 0.6.0 — 2026-12-21

No schema change.

- **Architecture guide.** [docs/architecture.md](docs/architecture.md) documents the layers, the module map, the
  contracts every change keeps and where new code goes; `AGENTS.md` (and `CLAUDE.md`) point AI coding agents to it.
- **Hooks never show an error.** `recall --hook` and `index --hook` now exit 0 and print nothing on any failure:
  an invalid config file, a bad regex in `projects.rules`, an unknown adapter, or a half-written
  `term-frequencies.json`. Before, these printed a stack trace and exited 1 on every prompt. Recall logs the
  failure as `reason: "hook_error"`. Outside hook mode, an invalid config is a one-line error.
- **The recall budget counts from process start.** The timer used to start after the imports and the config load,
  so a hook could run tens of ms past `recall.budgetMs`.
- **`tf` writes atomically** (temp file, then rename): a hook reading the file during `quietmem tf` sees the old
  file or the new one, never half.
- **`install claude-code --write` keeps every backup.** Each run writes `settings.json.bak-quietmem-<timestamp>`;
  before, the second run replaced the original backup with an already-merged copy. An invalid `settings.json` is
  refused with a clear message and left untouched, and the merged file is written atomically.
- **Logs take a lock and rotate.** Concurrent hooks could interleave lines: appends are atomic for pipes, not
  for regular files, and Windows and network drives promise less. Every write now takes a lock (a
  `<file>.lock` directory; a lock older than 5 s is cleared), and a line that cannot get it in ~200 ms is dropped
  rather than written unlocked. Past `log.maxBytes` (5 MB) a log becomes `<name>.log.jsonl.1`, one previous file
  kept; `stats` and `doctor` read both. `0` never rotates.
- **Project labels are safe in file names.** One `safeLabel()` (letters, digits, `.`, `_`, `-`; no leading dot; 80
  characters) now names the files of notes, distilled proposals (`<day>-<project>.md`, `.raw.txt`) and the
  pending-proposal count. A label like `../x` or `a:b` can no longer write outside `distill.outDir`. The label
  stored in the database is unchanged. Proposal files of projects whose label needed no change keep their names.
- **The redactor knows more formats.** Passwords in mysql, mariadb, mongodb(+srv), redis(s) and amqp(s) URLs,
  `Bearer` tokens, `npm_` tokens, Slack webhook URLs and private-key blocks even when truncated. Patterns are
  split into strong ones (they also make `save_memory` and the distiller refuse a text) and generic ones (long hex
  and base64: masked on output, never a reason to refuse: a commit hash is long hex). `check-secrets` now scans
  `src/redact.js` and `test/unit.test.js` too.
- **Indexing no longer holds a transaction open while embedding.** A big block used to keep one open for minutes,
  which blocks vacuum. Each batch is inserted on its own and the offset advances at the end of the block; after a
  crash the next run skips what was already stored (a new session saves its baseline first, so a message split
  across batches is not lost). The duplicate check runs in batches of 500.
- **The CLI is split into `src/cli/`.** `bin/quietmem.js` is a 43-line dispatcher; commands load on demand.
  Same commands, flags and output. `--version` no longer needs a readable config.
- **`distill.shell: true` no longer triggers Node's DEP0190 warning.** The command is quoted into one line (it
  keeps running `claude.cmd` on Windows). Through `cmd.exe`, an argument with a double quote or a newline is not
  guaranteed to survive.
- **Recall's hybrid time limit is `SET LOCAL` inside a transaction**, so it no longer outlives the query on the
  connection. `hasDense` is asked once per connection, and the MCP server reloads `term-frequencies.json` when
  `quietmem tf` rewrites it, without restarting the client.
- **CI runs the unit and hook tests on Windows and macOS** as well as Linux, and the embedder (batch halving,
  timeout, missing key) and `distill` now have tests.

## 0.5.2 — 2026-12-11

No schema change.

- **Recall degrades instead of failing.** The hook's hybrid query gets the budget minus `recall.fallbackReserveMs`
  (110 ms); past that, Postgres cancels it and the vector-only query runs, so a slow database (memory in swap, a
  cold cache) gives weaker recall rather than none. Logged as `fallback: "vector"`. `0` turns it off.
- **Hybrid search reads less.** The vector part takes the index order without recomputing distances, the text part
  computes the tie-break distance only for rows that make the cut, and similarity and content are fetched for the
  final rows only: ~450 TOAST values per query became ~120. Same results (164 queries compared; the only
  differences were exact duplicate chunks, now ordered by id). On a 60k corpus, ~4× faster on a loaded machine.
- **`doctor` tells a cold cache from memory in swap** (slow with blocks read from disk, or slow with none), and
  on Linux prints swap use, warning from 80%. docs/performance.md has a new section on swap.

## 0.5.1 — 2026-12-10

No schema change: upgrade and run `quietmem doctor` to check that the whole table fits in `shared_buffers`.

- **`quietmem warm` also prewarms the table's TOAST**, where embeddings and long contents live. A hybrid search
  reads the embedding of each text candidate; with only the indexes warm, each new question read 135–350 pages
  from disk and took 0.5–1.7 s on a 60k corpus. Now 22–165 ms, if it fits in memory (next point).
- **`doctor` checks that the whole table fits in `shared_buffers`**, not just the vector index, and warns when
  it does not. The sizing advice in docs/performance.md and docker-compose.yml changed accordingly: ~11 KB per
  chunk in all, so the bundled 512MB covers ~40k chunks.

## 0.5.0 — 2026-12-09

No schema change: upgrade and keep going. To get recall's previous candidates back, set `recall.hybrid: false`.

- **Security:** `cross-spawn` 7.1.2 in the lockfile (Dependabot alerts on 7.0.6, command injection on Windows;
  transitive through the MCP SDK, whose server side quietmem uses does not spawn processes).
- **Recall uses hybrid search.** The hook's candidates now come from the same hybrid search as `quietmem search`
  (vector + the prompt's rare words, fused by rank) instead of the nearest vectors plus an exact-match lane. Only
  words in fewer than 1% of chunks count there (`recall.hybridRarePct`), to stay within the budget. The gates
  that decide what is injected do not change. On a real corpus (23 questions with a known answer): 6 → 7 right
  answers, 9 once the names asked about were configured as entities; still 0 of 14 everyday prompts injected
  anything; same latency. `recall.hybrid: false` restores the previous candidates.
- **Hybrid search is faster when cold.** The text score was computed by testing each word against every chunk
  that held any of them, which read each chunk's text (and its embedding, for the tie-break). It is now one
  index scan per word, summed, and only the best 300 by text get a vector distance. With 8 words near 1% of a
  60k corpus: 450–680 ms cold before, 26–92 ms now, same order. No schema change.
- **`quietmem warm` also prewarms the database** (vector, text and dense indexes and the table) when `pg_prewarm`
  is installed (the bundled docker-compose has it). A recall that runs out of budget after its embedding arrived
  starts it, as it already did when the embedding was late.
- **`stats` and `doctor` warn when recall stops working**: more than 30% of the last 40 searches out of budget,
  or none of them injecting anything.

## 0.4.0 — 2026-12-08

**Upgrading:** run `quietmem init`, then `quietmem tf`. Indexing and recall keep working before that, but
the exact-match lane for Chinese, Japanese and Thai needs the new column.

- **Any alphabet.** Terms, rarity and the entity gate used to keep only `a–z` and digits once accents were
  stripped: Cyrillic, Greek, Arabic, Hebrew, Devanagari, Hangul, Chinese, Japanese and Thai produced no terms
  at all, so recall never fired, and letters like ß or ł broke words apart. Now any alphabet works, and those
  letters are folded (ß → ss, ł → l). Terms of Latin-script text are unchanged (checked on every line of
  this repository against the previous tokenizer), so existing term frequencies stay valid.
- **Chinese and Japanese as character pairs, Thai, Lao, Khmer and Myanmar with `Intl.Segmenter`.** Pairs
  rather than a segmenter for Chinese and Japanese, because the segmenter splits names (王伟 → 王 | 伟).
  Entity names in these scripts match anywhere in the prompt. The short-prompt gate counts one of their
  characters as three Latin ones.
- **`chunks.dense`**: the pairs and segmented words, GIN-indexed, for the exact-match lane (Postgres' text
  search sees a whole Chinese sentence as one word). 0.5 ms on 60k chunks, against 0.3–1.2 s for a substring
  scan. `quietmem tf` fills it for chunks indexed before; `doctor` warns until `init` has added it.
- **Search finds rare names.** `quietmem search` and the MCP `search_memory` are now hybrid: the nearest
  vectors and the chunks that contain the query's rare words, fused by rank (Reciprocal Rank Fusion, k = 60).
  Each word weighs by its IDF from `quietmem tf`, so a common word does not count like a proper name. An
  embedding gives little weight to a short, unusual name: on a real corpus, sections that such a name should
  find moved from rank 250 and 21 to 3. Words of 3 letters and up count in any alphabet, minus a short stopword list;
  Chinese, Japanese and Thai go through `chunks.dense`.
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
- **Intent patterns and stopwords in ten languages**: English and Spanish as before, plus Portuguese, French,
  German, Italian, Russian, Chinese, Japanese and Korean ("o que decidimos", "qu'est-ce qu'on a décidé",
  "was haben wir beschlossen", "что мы решили", "我们决定了", "何を決めた", "어떻게 결정했지"...).
  None of 30 everyday English and Spanish prompts opens the gate, as before, and the stopwords drop no
  English or Spanish content word. See docs/design.md, "Languages".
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
