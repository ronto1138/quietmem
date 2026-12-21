# Notes for AI coding agents (and humans in a hurry)

Before changing quietmem, read [docs/architecture.md](docs/architecture.md): layers, module map, the contracts
every change keeps, and where new code goes. [CONTRIBUTING.md](CONTRIBUTING.md) has the ground rules.

The ones that break most often:

- **Hooks are fail-silent.** `recall --hook` and `index --hook` exit 0 and print nothing on any failure.
- **Layers.** `bin/` dispatches, `src/cli/` holds one module per command, `src/` holds the logic. Imports go
  downward only. A core module never prints or exits.
- **The recall path is hot.** No large synchronous reads, imports after the gates, and timings from
  `quietmem doctor` before and after any change.
- **Secrets and text.** Everything shown goes through `src/redact.js`, and logs hold counts and timings only.
  Fake keys in tests are built at runtime.
- **Schema.** Additive and idempotent only; a change that needs `init` raises the minor version.
- **Tests and changelog.** Every behavior change comes with a test, and every user-visible change gets a
  `## Unreleased` entry in `CHANGELOG.md`. Run `npm test` and `npm run check-secrets`.
- **Synthetic fixtures only.** No real transcripts, logs or configs, ever.
