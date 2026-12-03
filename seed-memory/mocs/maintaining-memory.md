---
title: Maintaining memory
type: moc
tags: [meta]
managed_by: memory
managed_schema: 1
---
# Maintaining memory

How the installed Memory app grows this knowledge graph. The app's scheduled,
filesystem-confined consolidator owns writes. A chat agent requests focused,
read-only recall through Memory's system-prompt contribution and uses only the
returned text and verified file pointers.

## The system

- [[how-the-memory-graph-works]] — the separation between platform chat
  summaries, the optional graph, scheduled consolidation, and focused recall.
- [[memory-is-visible-to-the-partner]] — when installed, the Memory app shows
  every note to the partner; write as if you'd stand behind it when quoted back.

## The short version

- **Promote sparingly.** The scheduled pass records durable, future-useful facts
  *about the user and this instance* (preferences, decisions and their reasons,
  working style, where things live, and the partner-facing impact of past
  problems, never a bug's mechanism or fix), with chat provenance. It defaults to no
  graph change.
- **Keep continuity separate.** The base platform owns each chat's short
  Summary and cumulative Digest. They remain available when Memory is removed
  and are never graph startup context.
- **Keep provenance inspectable.** A fact cites the supporting chat. Memory
  keeps compact source metadata, not a second copy of the conversation. When
  a source chat is deleted, its current backlink becomes an opaque marker.
- **One idea per note.** Title it as the specific claim. Link every note into
  at least one map ([[index]] → maps → notes). No orphans.
- **Recall deliberately.** Search from a focused request. Only root-linked
  notes are eligible; the agent reads useful catalogue entries from the
  same pinned revision.
- **Learn from misses.** Compare live selections with a reference, then
  distinguish a note the search missed from one the selector saw and passed
  over. Correct outdated claims and improve descriptions and routing cues.
