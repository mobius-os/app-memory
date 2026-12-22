"""Rank notes in a disposable, revision-local Unicode FTS5 index."""

from __future__ import annotations

import json
import re
import sqlite3
import unicodedata
from contextlib import closing
from dataclasses import dataclass
from itertools import zip_longest
from pathlib import Path

from memory_graph import reachable_from_root, recall_nodes


# The selector's input list, not a target for returned notes.
SHORTLIST_SIZE = 200

_WIKILINK = re.compile(r"\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]")
_TERM = re.compile(r"[^\W_]+(?:[-_][^\W_]+)*")


@dataclass(frozen=True)
class Candidate:
  """One shortlisted note, as the pick sees it."""

  id: str
  path: str
  title: str
  description: str


# Inherited from the old reader's host context bound. Ordinary shortlists
# use whole descriptions; oversized metadata must not exhaust the model.
_MAX_PICK_CONTEXT_CHARS = 160_000


def format_candidates(candidates: list[Candidate]) -> tuple[str, bool]:
  """Return prompt rows and whether all candidate summaries fit intact."""
  rows = [
    f"{item.id} | {item.title}" + (
      f" | {item.description}" if item.description and item.description != item.title else ""
    )
    for item in candidates
  ]
  if sum(map(len, rows)) + len(rows) - 1 <= _MAX_PICK_CONTEXT_CHARS:
    return "\n".join(rows), True
  # The graph IDs are filename stems. Each still fits its row at the
  # shortlist size, even if a single summary exhausts the context budget.
  width = _MAX_PICK_CONTEXT_CHARS // len(rows) - 1
  return "\n".join(row[:width] for row in rows), False


@dataclass(frozen=True)
class _Document:
  path: str
  title: str
  description: str
  cues: str
  body: str


def query_terms(question: str) -> list[str]:
  terms = list(dict.fromkeys(_TERM.findall(unicodedata.normalize("NFC", question).lower())))
  # A single-letter hint has little value beside whole words; keep it when
  # it is the query itself (e.g. a one-character name).
  return [term for term in terms if len(term) > 1] or terms


def shortlist(
  commit: str, question: str, limit: int = SHORTLIST_SIZE,
) -> list[Candidate]:
  """Rank a pinned commit, without creating or changing files."""
  return _rank(_documents(commit), [question], limit)


def catalogue(
  commit: str, question: str, limit: int = SHORTLIST_SIZE,
) -> tuple[list[Candidate], list[Candidate], bool]:
  """The ranked shortlist, every other reachable note by title, and whether
  every note made it in.

  Word search ranks a note only by words it shares with the request, so the
  pick also sees the titles of the notes outside the shortlist: one phrased
  differently, or written in another language, can still be chosen. The
  titles come in id order, all of them while they fit the pick's context
  bound; past it the lowest-ranked titles are left out first.
  """
  documents = _documents(commit)
  ordered = _rank(documents, [question], len(documents))
  ranked = ordered[:limit]
  seen = {item.id for item in ordered}
  rest = [*ordered[limit:], *(
    Candidate(node_id, item.path, item.title, "")
    for node_id, item in sorted(documents.items()) if node_id not in seen
  )]
  others, used = [], 0
  for item in rest:
    used += len(item.id) + len(item.title) + 4
    if used > _MAX_PICK_CONTEXT_CHARS:
      break
    others.append(Candidate(item.id, item.path, item.title, ""))
  return ranked, sorted(others, key=lambda item: item.id), len(others) == len(rest)


def format_titles(candidates: list[Candidate]) -> str:
  return "\n".join(f"{item.id} | {item.title}" for item in candidates)


def shortlist_worktree(
  root: Path, facts: list[str], limit: int = SHORTLIST_SIZE,
) -> list[Candidate]:
  """Rank the writer's staging tree without leaking it to live readers."""
  graph = json.loads((root / "graph.json").read_text(encoding="utf-8"))
  files = {}
  for path in [root / "index.md", *sorted((root / "mocs").glob("*.md")),
               *sorted((root / "notes").glob("*.md"))]:
    if path.is_symlink() or not path.is_file():
      continue
    try:
      files[path.relative_to(root).as_posix()] = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError):
      continue
  return _rank(_documents_from(graph, files), facts, limit)


def _documents(commit: str) -> dict[str, _Document]:
  """Every note's searchable text at this commit, keyed by graph id."""
  # The store owns paths and exact-revision Git reads.
  import memory_store as store
  return _documents_from(
    json.loads(store.read_revision_file(commit, "graph.json")),
    store.read_revision_files(commit, "index.md", "mocs", "notes"),
  )


def _documents_from(graph: object, files: dict[str, str]) -> dict[str, _Document]:
  """Every note's searchable text from one graph and its map and note files."""
  by_id = recall_nodes(graph)
  reachable = reachable_from_root(graph["edges"], set(by_id))
  notes = {
    node_id: node for node_id, node in by_id.items()
    if node.get("type") != "moc" and node_id in reachable
    and node_id == Path(node["path"]).stem
    and node["path"].startswith("notes/") and node["path"] in files
  }
  cues: dict[str, list[str]] = {node_id: [] for node_id in notes}
  for path, text in files.items():
    if path != "index.md" and not path.startswith("mocs/"):
      continue
    for line in text.splitlines():
      targets = {
        Path(raw.strip()).stem for raw in _WIKILINK.findall(line) if raw.strip()
      }
      cue = _WIKILINK.sub(" ", line).strip(" \t-*")
      for target in targets & cues.keys():
        if cue:
          cues[target].append(cue)
  return {
    node_id: _Document(
      path=node["path"],
      title=str(node.get("title") or node_id),
      description=str(node.get("description") or ""),
      cues="\n".join(cues[node_id]),
      body=_body(files[node["path"]]),
    )
    for node_id, node in notes.items()
  }


def _body(text: str) -> str:
  if text.startswith("---\n"):
    end = text.find("\n---", 4)
    if end >= 0:
      text = text[end + 4:]
  return _WIKILINK.sub(
    lambda match: Path(match.group(1).strip()).stem.replace("-", " "), text,
  ).strip()


def _make_index(connection: sqlite3.Connection, documents: dict[str, _Document]) -> None:
  connection.execute("""
    CREATE VIRTUAL TABLE note_text USING fts5(
      id UNINDEXED, path UNINDEXED, title, description, cues, body,
      tokenize='unicode61 remove_diacritics 2'
    )
  """)
  connection.executemany(
    "INSERT INTO note_text(id,path,title,description,cues,body) VALUES (?,?,?,?,?,?)",
    ((key, item.path, *(unicodedata.normalize("NFC", text)
                        for text in (item.title, item.description, item.cues, item.body)))
     for key, item in sorted(documents.items())),
  )


def _rank(documents: dict[str, _Document], questions: list[str], limit: int) -> list[Candidate]:
  terms = [t for q in questions if (t := query_terms(q))]
  if not terms:
    return []
  with closing(sqlite3.connect(":memory:")) as connection:
    _make_index(connection, documents)
    ranked = [_query(connection, query, limit) for query in terms]
  if len(ranked) == 1:
    return ranked[0]
  # One writer pick handles a chat's independent facts. Interleave their
  # rankings before capping so a broad fact cannot take every slot.
  unique = {}
  for row in zip_longest(*ranked):
    for item in row:
      if item is not None:
        unique[item.id] = item
        if len(unique) == limit:
          return list(unique.values())
  return list(unique.values())


def _query(connection: sqlite3.Connection, terms: list[str], limit: int) -> list[Candidate]:
  # BM25 discounts frequent words regardless of language. Downweight long
  # bodies to balance their coverage against the shorter routing summaries.
  match = " OR ".join(f'"{term}"' for term in terms)
  rows = connection.execute(
    "SELECT id, path, title, description FROM note_text WHERE note_text MATCH ? "
    "ORDER BY bm25(note_text, 0, 0, 1, 1, 1, 0.5), id LIMIT ?",
    (match, limit),
  )
  return [Candidate(*row) for row in rows]
