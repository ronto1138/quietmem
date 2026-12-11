# Performance

Recall runs inside a prompt hook, so it has a hard budget (`recall.budgetMs`, 500 ms). Past it, quietmem
injects nothing and the message goes through. Every recall writes its phase timings to
`recall.log.jsonl` (`ph`: milliseconds since start when stdin was read, the embedding arrived, the
database connection was ready and the query returned), including the ones that ran out of budget, so a
slowdown is visible instead of silent.

Measured on the author's laptop (Windows host; Postgres and Ollama on GPU inside WSL; ~52k chunks; warm
index): total 210–500 ms, median ~320 ms. Embedding and connection run in parallel; the connection across
the VM boundary is the largest phase (110–330 ms), the vector query itself 10–70 ms. Please share your
numbers (`quietmem doctor`) in an issue, especially on macOS and native Linux.

## Keep the whole table in memory, not just the index

This is the one that bit us. The vector query is fast only if the index pages are in memory. If the index
does not fit in Postgres `shared_buffers`, each query after a pause reads it from disk: we measured
280–2,300 ms cold against 10–70 ms warm, and recall silently stopped working for days. It gets worse on
machines that reclaim the OS page cache aggressively (WSL with `autoMemoryReclaim`, laptops under memory
pressure).

- The bundled `docker-compose.yml` sets `shared_buffers=512MB` and enables `pg_prewarm` with autoprewarm,
  which reloads the cached pages after a restart.
- `quietmem doctor` prints the total size of `chunks` (table, indexes and TOAST) against `shared_buffers`,
  warns when it does not fit, and shows how many blocks a cold query read from disk.
- **Size `shared_buffers` for the whole table, not the vector index.** Embeddings (3 KB at 768 dims) and long
  contents are stored in the table's TOAST, and a hybrid search reads the embedding of each text candidate and
  the content of what it returns. With the index warm but the TOAST cold, each new question read 135–350 pages
  from disk and took 0.5–1.7 s (60k chunks: 670 MB in all, 308 MB of it TOAST, `shared_buffers` 512 MB);
  every read also pushed warm index pages out. With `shared_buffers` at 1 GB and everything prewarmed:
  22–165 ms, and the whole hook 316–416 ms. Rough sizing with 768-dim embeddings: ~11 KB per chunk in all
  (HNSW index ~4 KB of it). Leave headroom: the corpus grows.
- To warm it by hand: `quietmem warm` (since 0.5.0 it also prewarms the vector and text indexes and the
  table and its TOAST, when `pg_prewarm` is installed), or `SELECT pg_prewarm('chunks_embedding_idx');`. When a recall runs
  out of budget after its embedding arrived (a cold index), the hook starts a detached `quietmem warm`. On a
  machine that reclaims memory hard, scheduling `quietmem warm` every few minutes keeps recall fast.
- `quietmem stats` and `quietmem doctor` warn when more than 30% of the last 40 searches ran out of budget,
  or none of them injected anything.

## Swap: "cached" is not always in RAM

A full swap breaks recall in a way that looks like a cold cache but is not. With the machine short of memory,
the kernel swaps out part of Postgres' shared memory; a page "hit" in `shared_buffers` is then a page fault.
We measured 0.6–1.7 s per query with **zero** blocks read from disk, and 24–63 ms once the pages were back in
RAM. In our case the swap was filled by long-forgotten processes (an MCP server spawned by every editor session,
~800 MB each).

- `quietmem doctor` tells the two apart: slow with blocks read from disk is a cold cache (`quietmem warm`,
  more `shared_buffers`); slow with nothing read is memory in swap. On Linux it also prints swap use and warns
  from 80%.
- On Linux, `vm.swappiness = 10` (default 60) makes the kernel drop file cache before swapping out process
  memory: `echo 'vm.swappiness = 10' | sudo tee /etc/sysctl.d/90-quietmem.conf && sudo sysctl --system`.
- For a hard guarantee, huge pages for Postgres (`huge_pages = on` plus `vm.nr_hugepages`) cannot be swapped
  out, at the cost of reserving that memory.
- Recall degrades instead of failing: if the hybrid query runs past the budget minus `recall.fallbackReserveMs`,
  Postgres cancels it and the vector-only query runs (`fallback: "vector"` in the log).
- Each hybrid query reads as few TOAST values (embeddings, contents) as it can: ~120 instead of ~450,
  which is less memory touched per query.

## HNSW over IVFFlat, and `efSearch`

On a 57,830-chunk corpus (768 dims) we measured 30 queries against an exact scan:

| Index | Share of the true top 30 found | Warm query |
|---|---|---|
| IVFFlat, `lists=100`, `probes=10` | 84% | 80–100 ms |
| HNSW, `ef_search=40` | 85% | 10–30 ms |
| HNSW, `ef_search=100` (default since 0.2.2) | 92–95% | 15–40 ms |
| HNSW, `ef_search=200` | 96–97% | 20–55 ms |

IVFFlat also has to be rebuilt as the corpus grows: its centroids are fixed at build time. HNSW updates on
insert. A rebuild of HNSW is only worth it after deleting or reloading a large share of rows:
`REINDEX INDEX CONCURRENTLY chunks_embedding_idx` keeps recall working while it runs. Building it on 58k
chunks took about 6 minutes with `maintenance_work_mem=1GB`; with the default 64 MB it is much slower.
After a large delete, run `VACUUM ANALYZE chunks`: until then, queries can miss the latency budget.

**Searching one project.** Both indexes filter *after* collecting their candidates, so `WHERE project = …`
can return far fewer rows than asked when the project is a small share of the corpus (we saw 4 of 60).
`quietmem search --project` and the MCP `search_memory` with `project` therefore scan that project exactly
(`ORDER BY (embedding <=> q) + 0`): 75–250 ms on a 21k-chunk project, and always the number asked. The recall
hook stays on the index because of its budget; with `recall.scope: 'project'` on pgvector 0.8 or later,
`SET hnsw.iterative_scan = relaxed_order` is the better fix.

## The embedding model must stay loaded

Ollama unloads idle models; loading one takes seconds, far over budget. quietmem asks Ollama to keep the model
loaded (`embedder.keepAlive`, 4 h). When an embedding misses the budget anyway, quietmem starts a detached
`quietmem warm` so the next prompt finds the model loaded.

## Connection cost

Opening a Postgres connection is a large part of the budget, especially across a VM boundary (Windows to
WSL, a container on another host). Run the database on the same side as the agent when you can.
