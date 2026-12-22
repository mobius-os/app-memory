"""Revision isolation and language-neutral ranking through the recall shortlist."""

import importlib
import json
import os
import sys
from unittest import mock

import pytest

import memory_runner


@pytest.fixture
def memory(tmp_path):
  for name in ("memory_search", "memory_store", "memory_index"):
    sys.modules.pop(name, None)
  with mock.patch.dict(os.environ, {"DATA_DIR": str(tmp_path)}):
    store = importlib.import_module("memory_store")
    index = importlib.import_module("memory_index")
    search = importlib.import_module("memory_search")
  return store, index, search


NOTES = {
  "quiet-ui": ("Quiet interface", "A durable interface preference",
               "The partner prefers muted colours."),
  "trains": ("Travels by train", "Commute habit", "Takes the early train to Leeds."),
  "tea": ("Drinks tea", "Morning routine", "Earl grey, no sugar."),
}


def _publish(store, notes=NOTES, cues=None, *, unlinked=()):
  """Publish one complete commit holding exactly `notes`."""
  cues = cues or {}
  seed = store.ROOT / "seed"
  (seed / "mocs").mkdir(parents=True, exist_ok=True)
  (seed / "notes").mkdir(exist_ok=True)
  (seed / "index.md").write_text("# Memory\n\n- [[life]]\n", encoding="utf-8")
  _, staging = store.start_staging(seed)
  for stale in (staging / "notes").glob("*.md"):
    stale.unlink()
  (staging / "mocs" / "life.md").write_text("# Life\n\n" + "".join(
    f"- [[{node_id}]] {cues.get(node_id, '')}\n" for node_id in notes if node_id not in unlinked
  ), encoding="utf-8")
  nodes = [
    {"id": "index", "type": "moc", "title": "Memory", "path": "index.md"},
    {"id": "life", "type": "moc", "title": "Life", "path": "mocs/life.md"},
  ]
  for node_id, (title, description, body) in notes.items():
    (staging / "notes" / f"{node_id}.md").write_text(
      f"---\ntype: note\ntitle: {title}\ndescription: {description}\n---\n\n"
      f"{body}\n",
      encoding="utf-8",
    )
    nodes.append({
      "id": node_id, "type": "note", "title": title,
      "description": description, "path": f"notes/{node_id}.md",
    })
  (staging / "graph.json").write_text(json.dumps({
    "nodes": nodes, "problems": [], "edges": [
      {"kind": "link", "source": "index", "target": "life"},
      {"kind": "link", "source": "life", "target": "index"},
      *({"kind": "link", "source": "life", "target": node_id}
        for node_id in notes if node_id not in unlinked),
    ],
  }), encoding="utf-8")
  return store.publish(staging)


def _ids(index, commit, question):
  return [item.id for item in index.shortlist(commit, question)]


def test_only_lookup_builds_a_disposable_index(memory):
  store, index, _search = memory
  pointer = _publish(store, cues={"trains": "how they commute"})
  before = set(store.ROOT.rglob("*.sqlite"))
  # Title, description, map cue and body are each searchable.
  assert _ids(index, pointer["commit"], "quiet") == ["quiet-ui"]
  assert _ids(index, pointer["commit"], "routine") == ["tea"]
  assert _ids(index, pointer["commit"], "commute") == ["trains"]
  assert _ids(index, pointer["commit"], "Leeds") == ["trains"]
  assert index.shortlist(pointer["commit"], "muted")[0] == index.Candidate(
    "quiet-ui", "notes/quiet-ui.md", "Quiet interface",
    "A durable interface preference",
  )
  assert set(store.ROOT.rglob("*.sqlite")) == before


def test_readers_stay_on_their_commit_while_writer_edits_and_publishes(memory):
  store, index, _search = memory
  old = _publish(store)["commit"]
  staging = store.REPOSITORY
  note = staging / "notes/tea.md"
  note.write_text(note.read_text().replace("Earl grey", "Green tea"))

  assert _ids(index, old, "earl") == ["tea"]
  assert _ids(index, old, "green") == []
  assert [item.id for item in index.shortlist_worktree(staging, ["green"])] == ["tea"]
  new = store.publish(staging)["commit"]
  assert new != old
  assert _ids(index, old, "green") == []
  assert _ids(index, new, "green") == ["tea"]
  assert _ids(index, new, "earl") == []


@pytest.mark.parametrize("title,body,question", [
  ("Bilješke s putovanja", "Posjećuje Sarajevo svake zime.", "biljeske Sarajevo"),
  ("Visitas a Bogotá", "Viaja a Colombia en verano.", "Bogota Colombia"),
  ("Зимний поезд", "Отправляется в Тверь.", "Тверь"),
  ("قطار الصباح", "القطار يغادر من محطة المدينة.", "محطة المدينة"),
])
def test_matches_multilingual_text_without_an_english_dictionary(memory, title, body, question):
  store, index, _search = memory
  commit = _publish(store, {**NOTES, "trip": (title, title, body)})["commit"]

  assert _ids(index, commit, question)[0] == "trip"


def test_informative_non_english_terms_rank_above_common_words(memory):
  store, index, _search = memory
  notes = {key: ("putovanje " + title, description, body)
           for key, (title, description, body) in NOTES.items()}
  commit = _publish(store, notes)["commit"]

  assert _ids(index, commit, "putovanje Leeds")[0] == "trains"
  assert set(_ids(index, commit, "putovanje")) == set(notes)


def test_shortlist_ranks_better_matches_first_and_bounds_its_size(memory):
  store, index, _search = memory
  notes = {
    f"note-{number}": (f"Shared word {number}", "shared", "shared")
    for number in range(5)
  }
  notes["best"] = ("Shared rare word", "shared rare", "rare rare")
  commit = _publish(store, notes)["commit"]

  ranked = index.shortlist(commit, "shared rare", limit=3)
  assert len(ranked) == 3
  assert ranked[0].id == "best"

def test_only_root_linked_notes_enter_the_published_shortlist(memory):
  store, index, search = memory
  notes = {**NOTES, "unlinked": ("Unlinked", "Whale fact", "Whales migrate.")}
  pointer = _publish(store, notes, unlinked=("unlinked",))

  commit = pointer["commit"]
  assert _ids(index, commit, "quiet") == ["quiet-ui"]
  assert _ids(index, commit, "whale") == []

  prompts = []
  result = search.lookup(
    "whale", commit, text_call=lambda prompt: prompts.append(prompt) or '{"selected":["unlinked"]}',
  )
  # The selector sees every linked note by title, never the unlinked one,
  # and cannot pick a note it was not shown.
  assert "quiet-ui | Quiet interface" in prompts[0]
  assert "unlinked" not in prompts[0] and "Whale" not in prompts[0]
  assert result.status == search.RESULT_EMPTY

def test_candidate_prompt_keeps_distinct_metadata_without_repeating_identical_text():
  from memory_index import Candidate, format_candidates

  rows, complete = format_candidates([
    Candidate("a", "notes/a.md", "図書館", "図書館"),
    Candidate("b", "notes/b.md", "Stanica", "Vozni red"),
  ])
  assert complete
  assert rows.splitlines() == ["a | 図書館", "b | Stanica | Vozni red"]

def test_writer_shortlist_gives_separate_facts_a_turn_before_the_cutoff(memory):
  store, index, _ = memory
  notes = {f"route-{n}": ("Railway timetable", "Train schedule", "") for n in range(5)}
  notes["tea"] = ("Čaj", "Jutarnji ritual", "")
  _publish(store, notes)

  combined = index.shortlist_worktree(store.REPOSITORY, ["railway timetable", "jutarnji"], limit=2)
  assert len(combined) == 2
  assert combined[0].id.startswith("route-")
  assert combined[1].id == "tea"


def test_live_reader_distinguishes_broken_root_from_no_matches(memory, monkeypatch):
  store, index, search = memory
  good = _publish(store)["commit"]
  monkeypatch.setattr(search, "_live_text_call", lambda: None)
  assert search.retrieve_at("unmatchedword", good, {}).status == search.RESULT_EMPTY

  staging = store.REPOSITORY
  (staging / "graph.json").write_text(json.dumps({"nodes": [], "edges": []}))
  with pytest.raises(ValueError, match="no root"):
    index.shortlist_worktree(staging, ["unmatchedword"])
  broken = store.publish(staging)["commit"]
  answer = search.retrieve_at("unmatchedword", broken, {})
  assert (answer.status, answer.reason) == (search.RESULT_FAILED, search.RESULT_REASON_READ_FAILED)
  assert search.retrieve_at("unmatchedword", good, {}).status == search.RESULT_EMPTY

@pytest.mark.parametrize("roots", [
  [("index", "notes/index.md", "moc")],
  [("index", "index.md", "note")],
  [("other", "index.md", "moc")],
  [("index", "index.md", "moc"), ("index", "notes/index.md", "note")],
  [("index", "notes/index.md", "note"), ("index", "index.md", "moc")],
  [("index", "index.md", "moc"), ("alias", "index.md", "moc")],
  [("index", "index.md", "moc")] * 2,
])
def test_substitute_and_ambiguous_roots_cannot_route_recall(memory, roots, monkeypatch):
  store, index, search = memory
  _publish(store)
  staging = store.REPOSITORY
  path = staging / "graph.json"
  graph = json.loads(path.read_text())
  graph["nodes"] = [
    {"id": key, "path": source, "type": kind} for key, source, kind in roots
  ] + [node for node in graph["nodes"] if node["id"] != "index"]
  path.write_text(json.dumps(graph))
  with pytest.raises(ValueError, match="root"):
    index.shortlist_worktree(staging, ["tea"])
  commit = store.publish(staging)["commit"]
  monkeypatch.setattr(search, "_live_text_call", lambda: None)
  assert search.retrieve_at("tea", commit, {}).reason == search.RESULT_REASON_READ_FAILED


def test_pick_sees_unranked_notes_by_title_in_any_language(memory):
  store, index, search = memory
  notes = {**NOTES, "zubar": ("Stomatolog samo subotom", "Termini subotom ujutro", "Radnim danima ne može.")}
  commit = _publish(store, notes)["commit"]
  ranked, others, complete = index.catalogue(commit, "When should I book the dentist?")
  assert complete
  assert "zubar" not in {item.id for item in ranked}
  assert index.Candidate("zubar", "notes/zubar.md", "Stomatolog samo subotom", "") in others
  prompts = []
  result = search.lookup(
    "When should I book the dentist?", commit,
    text_call=lambda prompt: prompts.append(prompt) or '{"selected":["zubar"]}',
  )
  assert "OTHER NOTES" in prompts[0] and "zubar | Stomatolog samo subotom" in prompts[0]
  assert search._answer(result).files == ("notes/zubar.md",)
  trace = result.trace()
  assert trace["title_only"] == [item.path for item in others]
  # A pick by title is the model's own, not one the host put in its place.
  assert memory_runner._host_selection_override(trace, ["notes/zubar.md"]) is False
  assert memory_runner._host_selection_override(trace, []) is True


def test_titles_past_the_pick_bound_drop_lowest_ranked_first(memory, monkeypatch):
  store, index, search = memory
  notes = {
    f"n{number:02d}": (f"Train note {number}" if number < 3 else f"Other {number}", "d", "b")
    for number in range(10)
  }
  commit = _publish(store, notes)["commit"]
  # Room for the two other word matches and one more title.
  matched, unmatched = len("n01 | Train note 1") + 2, len("n03 | Other 3") + 2
  monkeypatch.setattr(index, "_MAX_PICK_CONTEXT_CHARS", 2 * matched + unmatched + 5)
  ranked, others, complete = index.catalogue(commit, "train", limit=1)
  assert len(ranked) == 1 and ranked[0].id in {"n00", "n01", "n02"}
  # Word-matched notes outrank the unmatched ones, so they are kept.
  assert not complete and len(others) == 3
  assert {"n00", "n01", "n02"} - {ranked[0].id} <= {item.id for item in others}
  assert [item.id for item in others] == sorted(item.id for item in others)
  result = search.lookup("train", commit, text_call=lambda _prompt: '{"selected":["n00"]}')
  assert result.discovery_complete is False
