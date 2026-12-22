# Memory

An Obsidian-style view of what [Möbius](https://github.com/mobius-os) knows about you. Memory renders the agent's knowledge graph as a force-directed view: each node is a small markdown note or a map-of-content, and the links between them are the connections the agent drew as it learned. Tap any node to read the note behind it.

The graph starts from Memory's small seed map and fills in over time — Möbius writes a note when it learns something durable about you, your apps, or how you like to work, and links it into the web. Memory is both the window onto that knowledge and the app that owns scheduled graph maintenance.

## Install

### Via the App Store (recommended)

Open the **App Store** mini-app in Möbius, find **Memory**, tap **Install**.

### Via paste-a-URL

In the App Store, choose **Install from URL** and paste:

```
https://raw.githubusercontent.com/mobius-os/app-memory/main/mobius.json
```

Möbius will fetch the manifest, show you the requested permissions and schedule, and install with one tap.

## What you'll see

- **The graph** — notes and maps-of-content as nodes, sized by how often they're touched; `moc` links (a note belongs to a map) and `link` links (one note references another) as edges.
- **Node detail** — tap a node to read its markdown (frontmatter + body), rendered safely.
- **Health hints** — dangling links, orphans, and other graph problems surface so the agent (and you) can see where the graph needs tidying.

Memory reads `.ready` from shared storage, then reads `graph.json` and individual notes from that exact Git commit through Möbius’s confined shared-Git endpoint. The visible app is a read-only viewer; its scheduled job defaults to 05:30 and can be rescheduled from Memory’s Maintenance settings.

On first install, the job publishes a complete deterministic seed graph before it starts the background-agent review. It then tries Möbius’s configured Background agents in order, files the facts agents saved with the `remember` tool, rebuilds `graph.json`, commits changed files, and appends a record of the writer's work under `shared/memory/app-state/update-log/`. The agents use confined text-only Claude and Codex adapters. A night without writer work appends no writer record. Deterministic maintenance, including the graph rebuild, can still create a commit.

The latest operational outcome is written atomically to `app-state/run-status.json`, with append-only history under `app-state/run-log/`. If no provider is usable, the run reports a degraded outcome and leaves the initial seed readable without proposed agent changes.

Analysts cite short, closed-set source handles; trusted runner code expands them to canonical chat IDs before applying the same strict provenance check. A semantically invalid primary result is recorded with a safe rejection code and does not suppress a configured fallback. The runner rotates between recall audits, one chat's saved facts, and one map neighbourhood until its actual schedule window approaches, then publishes once. A night with no saved facts, no lookups to check and no changed or newly used maps publishes without a model call. Saved facts stay queued until a successful run files them, so a failed night loses nothing.

On upgrade from the retired generation-directory format, Memory validates the complete shape of every legacy generation, imports each one as a Git commit, puts the formerly published generation at the branch tip, atomically switches `.ready`, and then removes the redundant full-copy directory tree. If validation or import fails, the pointer and legacy copies remain untouched.

The repository is `shared/memory/repository`. Standard Git history is available for inspection. To roll the published graph back without rewriting history, run `python3 memory_store.py rollback <commit>` from the installed Memory source; this creates a new commit with the selected historical tree and atomically advances `.ready`. Consolidation also refuses to demote a surviving, specifically filed node into the generated Unfiled fallback.

Installing Memory also contributes a small system-prompt fragment and graph skill. Möbius captures installed system-app fragments once when a chat starts; that immutable chat prompt activates an app-local, prompt-scoped reader. The chat agent states what prior context it needs; Memory ranks notes with a disposable, in-memory Unicode full-text index of the pinned commit, a read-only background agent picks the relevant ones from the top 200 by title and description and every other note by title, and the result comes back with verified markdown file pointers. The graph is never injected wholesale. Installing or uninstalling Memory changes future chats, while an already-started chat retains the prompt it began with. Uninstalling also removes Memory's schedule while preserving the owner's shared Git repository for recovery/reinstall. The deterministic graph indexer and Git publisher are app-owned.

### Recall performance

In a paired replay of the preceding keyword ranker on 40 audited lookups, a 200-note shortlist contained 89%
of needed notes and the selector picked 78%, against 84% and 73% for a
150-note shortlist. Precision against the replay's answer key was 56% for
both. Median selector time went from about 8 to 10 seconds. Each variant
ran once; the comparison does not separate sampling variance from shortlist
effects. Historical walk results used a different graph and a key biased
toward the walk, so they are not a controlled comparison.

A separate replay of 289 audited lookups (predominantly English) compared
shortlists only: the Unicode ranker found 87.3% of needed notes at 200, versus
88.9% for the English-tuned version. Building and querying a disposable
index of 530 notes took about 153 ms median on the test instance. Tests
cover same-language matching in Bosnian, Spanish, Russian and Arabic.
Cross-language matching is not provided by this lexical ranker.

A separate eight-case final-selection replay compared the installed English-tuned
reader with the proposed Unicode reader on the same questions, graph revisions,
and selector guidance. Each arm ran once per case on the configured Claude
default, alternating which ran first. Across 82 judged needed-note occurrences,
the shortlists contained 80 versus 75; the final picks contained 75 versus 71
needed notes and 30 versus 26 extras. Mean per-question recall was 94.3% versus
90.9%; pooled precision was 71.4% versus 73.2%. Provider-reported tokens
fell from 408,692 to 389,518 (4.7%). This small positive-case replay measures
a tradeoff, not equivalent quality, general multilingual accuracy, or a billing
guarantee. Labels came from audits of installed reads, not a blind human panel.

Unicode word matching is not word segmentation for every writing system:
a short term inside an uninterrupted Chinese or Japanese sentence can be
missed. A trigram index would change short-term and accent matching, not
just add segmentation. Keep language-specific and translated-query checks
separate. An embedding service would have to respect the same revision,
writer isolation, and access boundaries before it could supply candidates.

**Reproducing the comparison.** `python3 memory_benchmark.py freeze` saves
a private set of audited positive cases. `run 1 shortlist` (with the same
script) measures word search alone, without calling a model; `run 1 live`
or `run 1 deep` also invokes the configured provider and can incur cost.
Each run pins one published graph and keeps the case results local. Compare
like readers, revisions, cases, guidance, and provider settings. A shortlist
hit means the selector saw the note's description, not that it picked it;
notes outside it are shown by title. Failed
calls and missing token receipts are not successful empty reads or measured
zero tokens. Positive cases alone do not measure false positives on unrelated
requests. The source tests use synthetic examples; do not commit a private
replay set, note text, or run receipts.

Set `MEMORY_BENCHMARK_DIR` to keep the replay set and runs out of the live
state. The nightly writer rewrites the description and cue of a note a lookup
missed, so on today's graph most past shortlist misses no longer reproduce;
`run 4 live recorded` replays each lookup at the commit it read. Every case
has a stable `dev`/`test` half (tune on one, report the other), and the
summary scores the notes the audit confirmed live recall lost
(`previously_missed_found`) apart from those it already returned, plus
provider-reported list-price cost. `synthetic [shortlist|live]` replays
invented English and Bosnian notes and lookups
(`tests/fixtures/multilingual-recall.json`) in a throwaway graph and reports
same-language and cross-language lookups separately. On it the word-search
shortlist finds 0.71 of same-language and 0.04 of cross-language targets.

**Titles beyond the shortlist (2026-12).** Of 55 notes that 37 audited
lookups missed because the shortlist never surfaced them, 51 shared only
words like "and" with the request. Showing the pick every other reachable
note's title, after the unchanged top 200, was replayed at each lookup's
recorded commit on 30 held-out lookups, twice per arm, and every pooled pick
was labelled blind (request plus full note, method hidden). Against today's
shortlist alone: judged recall 0.83-0.84 vs 0.71-0.74 (paired mean +0.106,
95% interval +0.06 to +0.15), already-returned notes kept 0.86-0.88 vs
0.83-0.86, confirmed misses found 29/41 vs 12-14/41, judged precision
0.80-0.81 vs 0.84 (paired -0.038, interval -0.076 to +0.001), 1.8 more picks
per lookup, about 45% more list-price cost and 1 s more. The judge agreed
with the audit on 82% of its needed notes but on only 10 of 19 overreach
notes. On the synthetic English/Bosnian set recall went from 0.71 to 1.0
same-language and 0.04 to 1.0 cross-language. Titles take about 180
characters each, so every note fits the pick's bound until roughly 1,080
notes; past that the lowest-ranked titles are left out first and discovery
is marked partial.

## License

MIT

### Writer correction integrity

Related note bodies include their incoming routing lines. The existing `links`
operation now adds a missing route or explicitly updates a dedicated link
bullet's cue; unrelated map prose, formatting and sibling routes remain intact.
Contextual prose containing links requires map consolidation rather than a
partial guessed rewrite. Corrections must propose contradicted cue changes
alongside the note. Publication remains transactional; there is no automatic
semantic rewriting or second writer.

Source checks cover every entry in the provenance list. A malformed new handle
cannot be accepted just because an older citation is valid; explicit examples
show fully prefixed handles. Failure rejects the proposal without publishing
partial work. Existing memories are not migrated by this source update.

`tests/test_writer_integrity.py` reproduces the private evaluation's correction
and provenance failures, including unrelated-content preservation, valid/deleted
source expansion, protected maps, idempotence and whole-batch rollback. These
are offline host tests, not evidence that every future model proposal will
choose the right correction.
