# Architecture

How quietmem is put together, the rules every change keeps, and where new code goes. Read it before adding a
feature or a command. [design.md](design.md) explains *why* recall works the way it does (the gates, the
hybrid search). This page explains *how* the code is organized so it stays that way.

## Layers

```
bin/quietmem.js          thin dispatcher: parse args, load config, run one command
  └─ src/cli/*.js        one module per command: reads args, calls the core, prints
       └─ src/*.js       the core: recall, indexer, chunker, terms, redact, notes, distill, ...
            └─ leaves    config, db, embedder, log, redact, terms, projects, chunker (import no other src module)
```

Rules that keep the layers honest:

- **Imports go downward only.** `src/` never imports `src/cli/` or `bin/`. A core module never prints and never
  calls `process.exit`. It returns data or throws, and the command decides what the user sees.
- **Commands stay thin.** If two commands need the same logic, it belongs in `src/`, not in `src/cli/util.js`.
  `util.js` is only for CLI concerns: error messages, hints, atomic writes of user files.
- **Lazy loading.** `commands.js` imports each command when it runs, and commands import the core with dynamic
  `import()`. The recall hook loads only what it needs, so a heavy dependency never slows every prompt.
- **Three runtime dependencies** (`pg`, `zod`, `@modelcontextprotocol/sdk`) and no build step. A new dependency
  needs a strong reason in the PR.

## Module map

| Module | Responsibility | Depends on |
|---|---|---|
| `src/config.js` | Defaults, config file discovery, env overrides, `maskUrl` | — |
| `src/db.js` | Connection, schema SQL, prewarm, FTS expression, `hasDense` cache | — |
| `src/embedder.js` | Ollama or OpenAI-compatible embeddings; halves a failing batch; timeouts | — |
| `src/log.js` | JSONL logs with a lock between processes and size rotation; `readLog` | — |
| `src/redact.js` | Secret patterns: `redact` for output, `looksLikeSecret` to refuse | — |
| `src/terms.js` | Tokenizer and stopwords for ten languages; dense scripts (CJK, Thai) | — |
| `src/projects.js` | `projectOf(cwd)` from config rules; `safeLabel` for file names | — |
| `src/chunker.js` | Split messages into chunks; drop degenerate text | — |
| `src/adapters/` | Harness formats (`claude-code`, `jsonl`): prompt and stop events, transcript lines | — |
| `src/recall.js` | Gates (`prepare`), candidates (hybrid RRF with a vector-only fallback), `pick`, `render` | db, redact, terms |
| `src/indexer.js` | Incremental indexing by byte offset; duplicate check; source listing | chunker, config, db, notes, projects, terms |
| `src/notes.js` | `save_memory` notes and claude.ai imports, written as JSONL | projects, redact |
| `src/context.js` | What `get_context` returns: date and context files | config, proposals |
| `src/distill.js`, `src/proposals.js` | Nightly memory proposals through a configurable command; expiry and status | config, projects, redact |
| `src/stats.js` | Summary and warnings from `recall.log.jsonl` | — |
| `src/mcp.js` | MCP server: `search_memory`, `recall_memory`, `get_context`, `save_memory` | recall, indexer, notes, context, db, embedder, redact |
| `src/cli/` | `commands.js` (table), `args.js` (parser), `help.js`, `util.js`, one file per command | the core |

## Data flow

1. **Recall hook** (`src/cli/recall-hook.js`, every prompt). The budget is `recall.budgetMs`, counted from
   process start.
   1. Read the event.
   2. Gates (`prepare`): length, a named entity or an intent to remember, rare terms. Most prompts stop here
      without any I/O.
   3. Embed and connect in parallel.
   4. Hybrid query, cut short at the budget minus `fallbackReserveMs`, then vector-only if the hybrid query was
      too slow.
   5. `pick` (similarity thresholds, shared distinctive terms), then `render` (with `redact`), then stdout.
   6. One log line, with no text in it.
2. **Index hook** (`index --hook`, end of every turn).
   1. Read the stop event and spawn a detached `index <file>`, then exit at once.
   2. The child reads from the stored byte offset and splits the new lines into chunks.
   3. It skips chunks the session already has (checked in batches), embeds each batch and inserts it. No
      transaction stays open while embedding.
   4. It advances `index_state` at the end of the block.
   5. A failure mid-block leaves the offset where it was. The next run skips what was inserted, so there are no
      duplicates and nothing is lost.
3. **Sweep, tf, distill** (scheduled by the user):
   - `index --sweep` catches anything a hook missed.
   - `tf` rebuilds term frequencies, written atomically.
   - `distill` writes proposals to `distill.outDir`.
4. **MCP** (`quietmem mcp`). The same search, privacy rules and redaction as the hook. Term frequencies reload
   when the file changes.

## Contracts

These hold for every change. Tests guard most of them; a PR that breaks one needs a very good reason in its
description.

1. **Hooks are fail-silent.** In hook mode any failure ends in exit 0 and no output: a broken config, a bad
   regex in `projects.rules`, an unknown adapter, a half-written file, no database. Recall logs
   `reason: "hook_error"`. (`test/hook.test.js`)
2. **The hot path is cheap.** No synchronous reads of large files, no network beyond the embedder and the
   database, and imports deferred until after the gates. Recall-path changes come with `quietmem doctor`
   timings before and after ([performance.md](performance.md)).
3. **Precision over recall.** Gates and thresholds change only with measurements on a real corpus
   ([design.md](design.md#tuning-on-your-corpus)).
4. **No secret leaves.**
   - Everything printed, injected or returned over MCP goes through `redact`.
   - Notes and proposals are refused when `looksLikeSecret`.
   - URLs are shown masked (`maskUrl`).
   - A new key format gets a pattern **and** a test with a fake key built at runtime.
5. **Privacy.**
   - `recall.private` labels are recalled only inside their own project.
   - `recall.scope: "project"` limits recall to the current project.
   - `index.exclude` is never indexed.
   - The search and the hook apply the same rules.
6. **Logs hold counts and timings only**, never prompt or fragment text. Writes go through `src/log.js`
   (locked, rotated).
7. **Project labels are data.** `chunks.project` stores the label as given. Where a label becomes part of a
   path, it goes through `safeLabel`.
8. **User files are written atomically** (temp file and rename) and backed up before they are changed
   (`install --write`).
9. **No resident processes and no cloud calls by default.** Anything that needs a server or a paid API is
   opt-in through config.
10. **Portable.** Windows, macOS and Linux on Node 20 and 22. CI runs the unit tests on Linux and Windows; macOS
    has its own workflow (`macos.yml`: pushes to main, weekly and by hand), because hosted macOS runners are often
    unavailable. Spawn Node with `process.execPath`; do not rely on shell globbing.

## Schema and compatibility

- `quietmem init` creates or extends the schema with additive, idempotent statements
  (`CREATE … IF NOT EXISTS`, `ALTER … ADD COLUMN IF NOT EXISTS`).
- A change that needs `init` again, or `tf` again, raises the **minor** version and says so in the CHANGELOG.
- Never make a destructive migration in a minor or patch release.
- The public surface is the CLI (commands, flags, output that scripts may parse), the MCP tool names and
  arguments, the config keys and the log record fields. Internal modules under `src/` are not a public API.

## Where new code goes

| You want to… | Put it in | Also |
|---|---|---|
| Add a command | `src/cli/<name>.js` exporting `async (cfg, args)`, plus a line in `commands.js` and `help.js` | A test; docs if it is user-facing |
| Support another harness | `src/adapters/<name>.js`, registered in `adapters/index.js` | [adapters.md](adapters.md), fixture-based test |
| Change gates, scoring or the search | `src/recall.js` (and `src/terms.js` for language rules) | Before/after numbers on a corpus; unit tests for the gate |
| Add a config option | `DEFAULTS` in `src/config.js` with a comment | [configuration.md](configuration.md); CHANGELOG |
| Add an MCP tool | `src/mcp.js`, logic in a core module | Tool description; e2e if it touches the DB |
| Mask a new secret format | `src/redact.js` (STRONG if unambiguous, GENERIC otherwise) | Test with a runtime-built fake |
| Touch the schema | `schemaSql` in `src/db.js`, additive only | Minor version bump; CHANGELOG says to run `init` |

## Tests

| Command | What | Needs |
|---|---|---|
| `npm test` | Unit, hook-process, log and CLI tests (`scripts/test.js` runs `test/*.test.js`) | Nothing |
| `QUIETMEM_TEST_DATABASE_URL=… npm test` | Plus end-to-end with a fake embedder | A **throwaway** Postgres with pgvector (the test drops and recreates the tables) |
| `npm run check-secrets` | No secrets or private markers in tracked files | — (runs as a pre-commit hook and in CI with gitleaks) |

**Every behavior change comes with a test**, and where it makes sense the test fails on the old code. Every
user-visible change gets a line under `## Unreleased` in `CHANGELOG.md`.
