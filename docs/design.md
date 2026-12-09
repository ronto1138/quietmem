# Design

## The problem with "just embed and retrieve"

A memory that injects past fragments into every prompt has two failure modes. Too little, and it is
useless. Too much, and it is worse than useless: it fills the context with tangents and nudges the model
toward stale decisions. The second failure is the common one, because cosine similarity is a poor judge
of relevance for short conversational messages:

- "yes, go ahead" scores ~0.74 against hundreds of past fragments that also say "yes";
- "how did the backfill go?" and "check the file and fix it" are indistinguishable by similarity,
  word rarity or word concentration (we measured all three on a labeled battery of real prompts);
- a brand-new proper name ("zorvantil") embeds poorly, so the one fragment that mentions it may not even
  be among the 30 nearest vectors.

So quietmem treats retrieval as a precision problem and stacks cheap filters.

## The gates

In order, for every prompt (`src/recall.js`):

0. **Machine events never search.** Harnesses deliver task notifications and system reminders as if they
   were user messages; searching with them only retrieves other notifications, at 0.90+ similarity.
1. **Short prompts never search** (`minChars`, `minWords`).
2. **The entity gate.** The prompt must name a configured entity (a project, client, service, person) or
   explicitly ask to remember ("what did we decide", "last time", "remind me", and Spanish equivalents).
   This is the filter that does most of the work. With no entities configured, any rare term opens the
   gate instead, which is noticeably looser.
3. **Candidates:** the top `candidates` (30) of hybrid search on the prompt (see "Explicit search is hybrid"
   below), with terms under `hybridRarePct` (1%) of chunks; at 3%, common-ish words made the query too slow
   for the budget. A new name embeds poorly and may not be among the nearest vectors; the text half finds it.
   On a real corpus (23 questions with a known answer), hybrid candidates took recall from 6 to 7 right
   answers, and to 9 once the names asked about were entities, with no more noise: 0 of 14 everyday prompts
   injected anything, as before. With `hybrid: false`: the top `candidates` by vector plus up to 10 by exact
   match on *very rare* terms.
4. **A fragment passes** by one of three paths:
   - a) similarity ≥ `minSimilarity` (0.72), ≥ `minSharedTerms` (2) shared terms, at least one *rare*;
   - b) ≥ 2 shared *very rare* terms, whatever the similarity above `lowSimilarity` (0.5);
   - c) the prompt names an entity, similarity ≥ `minSimilarity` and ≥ 1 shared very rare term.
5. **Exclusions:** the current session (already in context), duplicates, fragments that are themselves
   machine events.
6. **Budgets:** at most `maxFragments` fragments, `fragmentChars` each, `maxChars` total (~1,200 tokens),
   and a hard wall-clock limit `budgetMs`.

"Rare" and "very rare" come from document frequency over your own corpus (`quietmem tf`): a term is rare if it
appears in fewer than `rarePct` (3%) of chunks, very rare under `veryRarePct` (0.3%). Any term seen in
fewer than `minDf` (30) chunks counts as both, so a young corpus still works.

## Tuning on your corpus

The defaults were calibrated on one corpus: ~50k chunks, Spanish and English, software and business work.
Yours will differ. To tune:

1. Write 30–50 real prompts you would have wanted memory for, and 30–50 you would not ("run the tests",
   "fix the typo"). Real ones, from your history, not invented.
2. Run `quietmem recall "<prompt>" --debug` on each. The debug lines show, per candidate, the similarity and
   the shared and rare terms, so you can see which gate decided.
3. Adjust `minSimilarity` first, then `lowSimilarity`, then the rarity percentages. Add entities before
   touching thresholds: a missing entity is the most common cause of a miss.

If you do this on a corpus in another language, please share the numbers in an issue: it is the most
useful contribution after adapters.

## Explicit search is hybrid

`quietmem search` and the MCP `search_memory` answer a question someone asked on purpose, so they skip the
gates. They do not rely on the vector alone, though. An embedding model gives little weight to a short,
unusual name: a summary section titled with a client's name ranked around 4,000th for a question that named
that client. Two ranked lists are fused by position (Reciprocal Rank Fusion, k = 60):

- **vector:** the 50 nearest chunks (exact within one project, see `docs/performance.md`);
- **lexical:** the chunks that contain the query's rare words (3 letters and up in any alphabet, 2 in Hangul;
  pairs and segmented words of Chinese, Japanese or Thai through `chunks.dense`; stopwords out; rare by the
  same `rarePct` rule as above). Each word counts with its IDF, `ln(N / (df + 1))`; Postgres' `ts_rank` has
  no IDF and would weigh a common word like a name. Ties go to the nearer vector. The score is one index scan
  per word, summed, so Postgres never reads a chunk's text to score it; only the 300 best by text get a vector
  distance for the tie-break.

A chunk high on either list surfaces; one high on both comes first. A query with no rare words is plain vector
search. `quietmem search` prints the words it used and each hit's rank in both lists (`vector 3 · text 1`),
which is the quickest way to see why something did or did not come up.

One pitfall when you feed quietmem from other tools: a header repeated in every chunk (say, the list of
clients on a call, written into each block of its transcript) makes all those chunks tie on the lexical
list, and the one chunk that is really about that name sinks. Name things where they are discussed.
## Languages

Terms come from any alphabet: Latin, Cyrillic, Greek, Devanagari, Arabic, Hebrew, Hangul (Hangul words
count from two syllables; the others from five letters, like Latin). Accents are folded, and so are the
letters that are not "letter + accent" (ß → ss, ł → l, ø → o, æ → ae...).

Scripts written without spaces need another split. Chinese and Japanese kanji and katakana become
overlapping character pairs (王伟决定 → 王伟 · 伟决 · 决定): a word segmenter splits names apart
(王伟 → 王 | 伟), while pairs keep every name of two characters or more, and rarity discards the pairs that
straddle two words. Hiragana is grammar and is skipped. Thai, Lao, Khmer and Myanmar are split with
`Intl.Segmenter`. For the short-prompt gate, a character of these scripts counts as three Latin ones and two
make a word.

In the database, words of spaced scripts go through the same full-text index as before. Postgres sees a
whole Chinese or Thai sentence as one word, so pairs and segmented words are stored in `chunks.dense`
(a GIN-indexed `text[]`, filled at indexing time) and the exact-match lane queries it. On 60k chunks of
~1,200 characters, that lookup takes under a millisecond; a substring scan without it took 0.3–1.2 s, over
the recall budget.

Intent patterns ("what did we decide", "qué decidimos", "o que decidimos", "qu'est-ce qu'on a décidé",
"was haben wir beschlossen", "cosa abbiamo deciso", "что мы решили", "我们决定了", "何を決めた",
"어떻게 결정했지") and stopwords cover English, Spanish, Portuguese, French, German, Italian, Russian,
Chinese, Japanese and Korean. French and Italian patterns accept the curly apostrophe phone keyboards type.
They were checked against 30 everyday English and Spanish prompts: none of them asks to remember, and none
opens the gate, as before. No stopword is a content word in another of these languages (Italian "prima" is
left out: it is a Spanish insurance term). In any other language, configure entities, which open the gate
in any script, or `recall.intentPatterns` (which replaces the built-in list, so copy it first).

The thresholds were calibrated on Spanish and English only; calibration numbers from other languages are
very welcome.

## Indexing

Transcripts are read incrementally from the last byte offset (`index_state`), in 64 MB blocks, so a
long-lived session of hundreds of MB costs only its new lines. Messages become chunks of ~1,200 characters
with 150 of overlap; tool results and machine tags are dropped; degenerate text (base64, repeated logs) is
detected by compression ratio and skipped. Embedding batches split in half on failure.

## Proposals

`quietmem distill` reads one day of conversation per project and asks a model, through the command you
configure, to propose at most 5 memories in a fixed JSON shape (`prompts/distill.md`). Proposals that look
like secrets are discarded. Output is one Markdown file per project and day, each proposal ending in
`**Decision:** pending`. A project with `maxPending` undecided proposals is skipped (no point generating
more nobody reads), and proposals pending for `expireDays` move to `expired/` so a busy week does not stop
distillation forever.
