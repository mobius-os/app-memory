"""Replay benchmark: hindsight expectations and scoring stay honest."""

from __future__ import annotations

import json

from types import SimpleNamespace

import pytest

import memory_benchmark
from memory_benchmark import ReplayRead
from memory_search import RESULT_FAILED, RESULT_HIT


@pytest.fixture
def state(monkeypatch, tmp_path):
  monkeypatch.setattr(memory_benchmark, "STATE", tmp_path)
  monkeypatch.setattr(memory_benchmark, "BENCHMARK", tmp_path / "benchmark")
  monkeypatch.setattr(
    memory_benchmark, "REPLAY_SET", tmp_path / "benchmark" / "replay-set.json",
  )
  monkeypatch.setattr(memory_benchmark, "RUNS", tmp_path / "benchmark" / "runs")
  monkeypatch.setattr(
    memory_benchmark, "_current_note_paths",
    lambda _commit: {"notes/a.md", "notes/b.md", "notes/c.md", "notes/noise.md"},
  )
  monkeypatch.setattr(
    memory_benchmark, "ready_pointer", lambda: {"commit": "c" * 40},
  )
  return tmp_path


def _write(path, rows):
  path.parent.mkdir(parents=True, exist_ok=True)
  path.write_text("".join(json.dumps(row) + "\n" for row in rows))


def test_expected_notes_are_hindsight_needs_not_raw_selection(state):
  _write(state / "read-log" / "d.jsonl", [
    {"read_id": "r1", "question": "Where does the partner live?"},
    {"read_id": "r2", "question": "Nothing useful here"},
    {"read_id": "r3", "question": "Mostly merged away"},
    {"read_id": "r4", "question": "A superseded assessment"},
  ])
  _write(state / "recall-audit" / "d.jsonl", [
    {"read_id": "r1", "at": "2026-09-01", "outcome": "miss",
     "live_selected": ["notes/a.md", "notes/noise.md"],
     "overselected_nodes": ["notes/noise.md"],
     "missed_nodes": ["notes/b.md"]},
    {"read_id": "r4", "at": "2026-09-01", "outcome": "ok",
     "live_selected": ["notes/b.md"]},
    {"read_id": "r4", "at": "2026-09-01", "outcome": "no_memory"},
    {"read_id": "r2", "at": "2026-09-02", "outcome": "no_memory",
     "live_selected": [], "missed_nodes": []},
    {"read_id": "r3", "at": "2026-09-03", "outcome": "ok",
     "live_selected": ["notes/gone-1.md", "notes/gone-2.md", "notes/c.md"]},
  ])

  cases = memory_benchmark.freeze()["cases"]

  assert [case["read_id"] for case in cases] == ["r1"]
  assert cases[0]["expected"] == ["notes/a.md", "notes/b.md"]


def test_run_scores_recall_and_noise_against_expectations(monkeypatch, state):
  (state / "benchmark").mkdir()
  memory_benchmark.REPLAY_SET.write_text(json.dumps({
    "frozen_at": "t0",
    "cases": [{"read_id": "r1", "question": "q", "expected": [
      "notes/a.md", "notes/b.md", "notes/merged-since.md",
    ]}],
  }))
  monkeypatch.setitem(memory_benchmark.READERS, "live", lambda _q, _c, _g: ReplayRead(
    RESULT_HIT, ("notes/a.md", "notes/noise.md"),
  ))

  record = memory_benchmark.run(parallel=1)

  result = record["results"][0]
  assert (result["expected"], result["found"]) == (2, 1)
  assert result["missed"] == ["notes/b.md"]
  assert result["extra"] == ["notes/noise.md"]
  assert record["summary"]["mean_recall"] == 0.5
  assert record["summary"]["noise"] == 0.5
  assert list(memory_benchmark.RUNS.glob("*.json"))


def test_deep_batch_maps_numbered_answers_and_drops_invented_or_map_ids(
  monkeypatch,
):
  import memory_search

  graph = {
    "nodes": [
      {"id": "index", "path": "index.md", "type": "moc", "title": "Home"},
      {"id": "likes-ramen", "path": "notes/likes-ramen.md", "type": "note",
       "title": "Partner loves ramen", "description": "Favourite dinner."},
    ],
    "edges": [],
  }
  monkeypatch.setattr(
    memory_search, "read_revision_file", lambda _c, _p: json.dumps(graph),
  )
  prompts = []
  monkeypatch.setattr(memory_search, "_live_text_call", lambda: (
    lambda prompt: prompts.append(prompt) or memory_search.NavigatorCall(
      '{"results":[{"n":1,"selected":["likes-ramen","index","made-up"]}]}',
    )
  ))

  results, _attempts = memory_search.deep_replay_batch(["dinner?", "q2"], "c")

  assert results == [{"selected": ["notes/likes-ramen.md"], "reason": ""}, None]
  assert prompts[0].count("Partner loves ramen") == 1
  assert "[1] dinner?" in prompts[0] and "[2] q2" in prompts[0]


def test_run_pins_one_graph_even_if_another_is_published(monkeypatch, state):
  (state / "benchmark").mkdir()
  memory_benchmark.REPLAY_SET.write_text(json.dumps({
    "frozen_at": "t0", "cases": [
      {"read_id": "r1", "question": "q1", "expected": ["notes/a.md"]},
      {"read_id": "r2", "question": "q2", "expected": ["notes/a.md"]},
    ],
  }))
  seen = []
  def reader(question, commit, guidance):
    seen.append(commit)
    monkeypatch.setattr(memory_benchmark, "ready_pointer", lambda: {"commit": "d" * 40})
    return ReplayRead(RESULT_HIT, ("notes/a.md",))
  monkeypatch.setitem(memory_benchmark.READERS, "live", reader)
  assert memory_benchmark.run(parallel=1)["graph_commit"] == "c" * 40
  assert seen == ["c" * 40, "c" * 40]


def test_deep_unavailable_is_failed_with_attempt_receipts(monkeypatch):
  monkeypatch.setattr(memory_benchmark, "deep_replay_batch", lambda _q, _c: (
    [None], [{"provider": "codex", "outcome": "usage_limit", "skipped": False}],
  ))
  result = memory_benchmark.retrieve_deep("q", "c" * 40, {})
  assert result.status == RESULT_FAILED
  assert memory_benchmark._usage(result) == (None, 1, [])
  replay = memory_benchmark._replay({
    "read_id": "r", "question": "q", "expected": ["notes/a.md"],
  }, {"notes/a.md"}, lambda _q: result)
  assert replay["recall"] is None
  assert replay["tokens"] is None
  assert memory_benchmark._summary([replay])["mean_recall"] is None


def test_usage_counts_non_overlapping_provider_buckets_only():
  attempts = [
    {"provider": "codex", "outcome": "ok", "skipped": False,
     "usage_receipt": {"usage": {"input_tokens": 120,
                                   "cached_input_tokens": 40,
                                   "output_tokens": 12,
                                   "total_tokens": 132}}},
    {"provider": "claude", "outcome": "ok", "skipped": False,
     "usage_receipt": {"usage": {"input_tokens": 10,
                                   "cache_creation_input_tokens": 3,
                                   "cache_read_input_tokens": 5,
                                   "output_tokens": 2}}},
    {"provider": "claude", "skipped": True, "outcome": "usage_limit"},
  ]
  assert memory_benchmark._usage(ReplayRead(RESULT_HIT, (), tuple(attempts))) == (
    152, 2, ["claude", "codex"],
  )
  assert memory_benchmark._usage(ReplayRead(RESULT_HIT, ())) == (0, 0, [])



def test_previous_summary_requires_same_graph_reader_and_replay(monkeypatch, state):
  (state / "benchmark").mkdir()
  memory_benchmark.REPLAY_SET.write_text(json.dumps({
    "frozen_at": "t0", "cases": [{"read_id": "r", "question": "q",
                                   "expected": ["notes/a.md"]}],
  }))
  monkeypatch.setitem(memory_benchmark.READERS, "live", lambda _q, _c, _g: ReplayRead(
    RESULT_HIT, ("notes/a.md",),
  ))
  memory_benchmark.RUNS.mkdir()
  prior = memory_benchmark.RUNS / "prior.json"
  for graph, reader, frozen, comparable in [
    ("d" * 40, "live", "t0", False),
    ("c" * 40, "deep", "t0", False),
    ("c" * 40, "live", "t1", False),
    ("c" * 40, "live", "t0", True),
  ]:
    prior.write_text(json.dumps({"schema": 3, "guidance": "", "graph_commit": graph, "reader": reader,
                                 "replay_frozen_at": frozen,
                                 "summary": {"marker": True}}))
    record = memory_benchmark.run(parallel=1)
    assert ("previous_summary" in record) is comparable

def test_shortlist_mode_measures_candidates_without_calling_a_selector(monkeypatch):
  monkeypatch.setattr(memory_benchmark, "catalogue", lambda q, c: (
    [SimpleNamespace(path="notes/route.md")], [SimpleNamespace(path="notes/title.md")], True,
  ))
  reader = memory_benchmark.READERS["shortlist"]
  result = reader("route", "c" * 40, {})
  assert result.files == ("notes/route.md", "notes/title.md")
  assert memory_benchmark._usage(result) == (0, 0, [])


def test_freeze_keeps_the_lookup_commit_confirmed_misses_and_a_stable_split(state):
  _write(state / "read-log" / "d.jsonl", [
    {"read_id": "r1", "question": "Where does the partner live?", "commit": "a" * 40},
  ])
  _write(state / "recall-audit" / "d.jsonl", [
    {"read_id": "r1", "at": "2026-09-01", "outcome": "miss",
     "live_selected": ["notes/a.md"], "missed_nodes": ["notes/b.md", "notes/gone.md"]},
  ])

  [case] = memory_benchmark.freeze()["cases"]

  assert case["commit"] == "a" * 40
  assert case["missed"] == ["notes/b.md"]
  assert case["split"] == memory_benchmark.split_of("r1") in {"dev", "test"}


def test_recorded_replay_reads_each_case_at_its_own_commit(monkeypatch, state):
  (state / "benchmark").mkdir()
  memory_benchmark.REPLAY_SET.write_text(json.dumps({
    "frozen_at": "t0", "cases": [
      {"read_id": "r1", "question": "q1", "expected": ["notes/a.md", "notes/b.md"],
       "missed": ["notes/b.md"], "commit": "1" * 40, "split": "dev"},
      {"read_id": "r2", "question": "q2", "expected": ["notes/a.md"],
       "commit": "2" * 40, "split": "test"},
      {"read_id": "r3", "question": "q3", "expected": ["notes/a.md"]},
    ],
  }))
  seen = []
  receipt = {"provider": "claude", "outcome": "ok", "skipped": False,
             "usage_receipt": {"cost_usd": 0.25, "usage": {
               "input_tokens": 1, "output_tokens": 1}}}

  def reader(question, commit, _guidance):
    seen.append((question, commit))
    return ReplayRead(RESULT_HIT, ("notes/a.md", "notes/b.md"), (receipt,))
  monkeypatch.setitem(memory_benchmark.READERS, "live", reader)

  record = memory_benchmark.run(parallel=1, at="recorded")

  # A case frozen before commits were recorded cannot be replayed as recorded.
  assert seen == [("q1", "1" * 40), ("q2", "2" * 40)]
  summary = record["summary"]
  assert summary["previously_missed_found"] == "1/1"
  assert summary["cost_usd"] == 0.5
  assert summary["dev"]["cases"] == summary["test"]["cases"] == 1


def test_benchmark_output_can_live_outside_the_memory_state(monkeypatch, tmp_path):
  import importlib
  monkeypatch.setenv("MEMORY_BENCHMARK_DIR", str(tmp_path / "scratch"))
  module = importlib.reload(memory_benchmark)
  try:
    assert module.REPLAY_SET == tmp_path / "scratch" / "replay-set.json"
    assert module.RUNS == tmp_path / "scratch" / "runs"
  finally:
    monkeypatch.delenv("MEMORY_BENCHMARK_DIR")
    importlib.reload(memory_benchmark)


def test_synthetic_multilingual_set_pairs_every_note_in_both_languages():
  fixture = json.loads(memory_benchmark.SYNTHETIC_SET.read_text(encoding="utf-8"))
  language = {note["id"]: note["lang"] for note in fixture["notes"]}
  pairs = {"same": set(), "cross": set()}
  for lookup in fixture["lookups"]:
    assert lookup["expected"] and set(lookup["expected"]) <= language.keys()
    same = all(language[note] == lookup["lang"] for note in lookup["expected"])
    pairs["same" if same else "cross"].update(
      (note, lookup["lang"]) for note in lookup["expected"]
    )
  # Each note is asked for once in its own language and once in the other.
  assert pairs["same"] == {(note, lang) for note, lang in language.items()}
  assert pairs["cross"] == {
    (note, "bs" if lang == "en" else "en") for note, lang in language.items()
  }


def test_synthetic_replay_reports_same_and_cross_language_apart():
  record = memory_benchmark.synthetic("shortlist", parallel=2)

  summary = record["summary"]
  assert summary["same"]["cases"] == summary["cross"]["cases"] == 24
  assert summary["same"]["cost_usd"] == summary["cross"]["cost_usd"] == 0
  # The selector is shown every note, so no lookup's target is out of its
  # reach in either language; word search alone reached 0.04 cross-language.
  assert summary["same"]["mean_recall"] == summary["cross"]["mean_recall"] == 1.0
