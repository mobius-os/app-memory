from __future__ import annotations

import json
import sqlite3

import pytest

from memory_index import Candidate
import memory_runner
import memory_search
from memory_text_provider import ProviderFailure, TextResult
import memory_store


def _candidates(*ids: str) -> list[Candidate]:
  return [
    Candidate(node_id, f"notes/{node_id}.md", node_id.upper(), f"route to {node_id}")
    for node_id in ids
  ]


@pytest.fixture
def shortlisted(monkeypatch):
  """Stand in for the index so these tests exercise only the pick."""
  found = _candidates("b", "a-two", "c-one", "c-two")
  monkeypatch.setattr(memory_search, "catalogue", lambda _commit, _question: (found, [], True))
  monkeypatch.setattr(memory_search, "load_recall_guidance", lambda: None)
  return found


def test_pick_sees_only_summaries_and_returns_its_choice_as_a_catalogue(shortlisted):
  prompts = []
  result = memory_search.lookup(
    "What is the complete detailed answer?",
    "0" * 40,
    text_call=lambda prompt: prompts.append(prompt) or json.dumps({
      "selected": ["b", "notes/a-two.md", "unknown", "b"],
      "reason": "Both apply.",
    }),
  )

  assert len(prompts) == 1
  assert "b | B | route to b" in prompts[0]
  assert "Missing a note the work needed is costlier" in prompts[0]
  assert [item.id for item in result.selected] == ["b", "a-two"]
  assert result.stop_reason == "selector_finished"
  [decision] = result.decisions
  assert decision["source"] == "model"
  assert decision["selected"] == ["b", "a-two"]
  assert decision["reason"] == "Both apply."
  recall = memory_search._answer(result)
  assert recall.files == ("notes/b.md", "notes/a-two.md")
  assert recall.notes[0] == {
    "id": "b", "path": "notes/b.md", "title": "B", "excerpt": "route to b",
  }


def test_trace_keeps_the_nightly_audit_shape(shortlisted):
  result = memory_search.lookup(
    "detail", "0" * 40,
    text_call=lambda _prompt: json.dumps({"selected": ["c-one"]}),
  )
  trace = result.trace()

  assert trace["method"] == "search_pick"
  assert trace["opened"] == [
    {"id": item.id, "path": item.path, "rank": rank}
    for rank, item in enumerate(shortlisted, 1)
  ]
  assert trace["selected"] == ["notes/c-one.md"]
  assert trace["frontier_at_stop"] == []
  # A missed note the selector was shown is a selection miss; the runner's
  # override check still reads the final model decision against `opened`.
  assert memory_runner._host_selection_override(trace, ["notes/c-one.md"]) is False
  assert memory_runner._host_selection_override(trace, ["notes/b.md"]) is True


def test_pick_applies_and_traces_nightly_guidance(shortlisted, monkeypatch):
  guidance = {
    "schema": 1,
    "run_id": "night-1",
    "instruction": (
      "Reject title-word collisions unless the remembered fact can change "
      "the task decision."
    ),
  }
  monkeypatch.setattr(memory_search, "load_recall_guidance", lambda: guidance)
  prompts = []

  result = memory_search.lookup(
    "What is the complete detailed answer?",
    "0" * 40,
    text_call=lambda prompt: prompts.append(prompt) or '{"selected":["b"]}',
  )

  assert "Reject title-word collisions" in prompts[0]
  assert "there is no count target" in prompts[0]
  assert result.decisions[0]["selection_guidance"] == {
    "run_id": "night-1", "instruction": guidance["instruction"],
  }


def test_valid_empty_pick_is_not_padded(shortlisted):
  result = memory_search.lookup(
    "route b", "0" * 40,
    text_call=lambda _prompt: '{"selected":[],"reason":"nothing applies"}',
  )

  assert result.status == memory_search.RESULT_EMPTY
  assert result.selected == ()
  assert result.decisions[0]["source"] == "model"
  assert memory_search._answer(result).status == memory_search.RESULT_EMPTY


@pytest.mark.parametrize("reply", [
  "not json", '{"selected":"b"}', '{"finish":true}', None,
  '{"selected":["unknown","notes/other.md"]}', '{"selected":[false,7]}',
])
def test_invalid_pick_uses_lexical_choice_over_the_same_shortlist(shortlisted, reply):
  result = memory_search.lookup(
    "route a-two", "0" * 40, text_call=lambda _prompt: reply,
  )

  assert [item.id for item in result.selected] == ["a-two"]
  assert result.decisions[0]["source"] == "lexical_fallback"
  assert result.stop_reason == "selector_unavailable"


def test_no_provider_uses_lexical_choice_without_a_prompt(shortlisted):
  result = memory_search.lookup("route c-two", "0" * 40, text_call=None)

  assert [item.id for item in result.selected] == ["c-two"]
  assert result.decisions[0]["attempts"] == []


def test_empty_graph_is_an_empty_result_without_a_model_call(monkeypatch):
  monkeypatch.setattr(memory_search, "catalogue", lambda _commit, _question: ([], [], True))
  monkeypatch.setattr(memory_search, "load_recall_guidance", lambda: None)

  def never(_prompt):
    raise AssertionError("the selector must not run without candidates")

  result = memory_search.lookup("anything", "0" * 40, text_call=never)

  assert result.status == memory_search.RESULT_EMPTY
  assert result.stop_reason == "no_search_match"
  assert result.decisions[0]["source"] == "search"
  assert result.trace()["opened"] == []


def test_parse_pick_accepts_ids_or_paths_and_rejects_non_decisions():
  candidates = _candidates("b", "a-two")
  assert memory_search._parse_pick(
    '```json\n{"selected":["notes/b.md"," a-two ","../../secret",7]}\n```',
    candidates,
  ) == ["b", "a-two"]
  assert memory_search._parse_pick('{"selected":[]}', candidates) == []
  for raw in (None, "", "[]", '{"selected":null}', '{"reason":"x"}'):
    assert memory_search._parse_pick(raw, candidates) is None


def test_live_reader_auto_fails_over_before_lexical_fallback(monkeypatch):
  calls = []
  monkeypatch.setattr(memory_search, "available_provider", lambda _requested: "claude")
  monkeypatch.setattr(
    memory_search,
    "run_text",
    lambda provider, _prompt, **_kwargs: (
      calls.append(provider)
      or (
        TextResult(None, ProviderFailure("timeout"))
        if provider == "claude"
        else TextResult('{"finish":true}', receipt={
          "input_chars": 100, "output_chars": 15,
          "usage": {"input_tokens": 30, "output_tokens": 4},
          "cost_usd": None,
        })
      )
    ),
  )
  monkeypatch.setenv("MEMORY_READER_PROVIDER", "auto")

  text_call = memory_search._live_text_call()

  assert text_call is not None
  result = text_call("navigate")
  assert result.text == '{"finish":true}'
  assert [attempt["outcome"] for attempt in result.attempts] == [
    "timeout", "ok",
  ]
  assert all(attempt["elapsed_ms"] >= 0 for attempt in result.attempts)
  assert result.attempts[1]["usage_receipt"]["usage"] == {
    "input_tokens": 30, "output_tokens": 4,
  }
  assert calls == ["claude", "codex"]


def test_live_reader_remembers_terminal_provider_failure(monkeypatch):
  calls = []
  monkeypatch.setattr(memory_search, "available_provider", lambda _requested: "claude")

  def run(provider, _prompt, **_kwargs):
    calls.append(provider)
    if provider == "claude":
      return TextResult(
        None, ProviderFailure("usage_limit", terminal=True, scope="provider"),
      )
    return TextResult('{"finish":true}')

  monkeypatch.setattr(memory_search, "run_text", run)
  monkeypatch.setenv("MEMORY_READER_PROVIDER", "auto")
  text_call = memory_search._live_text_call()

  assert text_call is not None
  first = text_call("first")
  second = text_call("second")
  assert first.text == second.text == '{"finish":true}'
  assert first.attempts[0]["outcome"] == "usage_limit"
  assert second.attempts[0]["skipped"] is True
  assert second.attempts[0]["outcome"] == "usage_limit"
  assert calls == ["claude", "codex", "codex"]


def test_live_reader_skips_providers_the_host_reports_limited(monkeypatch):
  calls = []
  monkeypatch.setattr(memory_search, "available_provider", lambda _requested: "claude")
  monkeypatch.setattr(
    memory_search,
    "run_text",
    lambda provider, _prompt, **_kwargs: (
      calls.append(provider) or TextResult('{"finish":true}')
    ),
  )
  monkeypatch.setenv("MEMORY_READER_PROVIDER", "auto")
  monkeypatch.setenv("MOBIUS_LIMITED_PROVIDERS", "claude")

  result = memory_search._live_text_call()("navigate")

  assert calls == ["codex"]
  assert result.attempts[0] == {
    "provider": "claude", "outcome": "host_limited",
    "skipped": True, "elapsed_ms": 0,
  }
  assert result.attempts[1]["outcome"] == "ok"


def test_record_read_separates_opened_and_selected_and_keeps_replay_query(
  monkeypatch, tmp_path,
):
  monkeypatch.setattr(memory_store, "STATE", tmp_path / "app-state")
  traversal = {
    "breadth": 4,
    "depth_limit": 4,
    "opened": [
      {"id": "index", "path": "index.md", "depth": 0, "parent": None},
      {"id": "a", "path": "mocs/a.md", "depth": 1, "parent": "index"},
      {"id": "b", "path": "notes/b.md", "depth": 2, "parent": "a"},
    ],
    "selected": ["notes/b.md"],
  }
  memory_store.record_read(
    "0" * 40,
    "Which detailed fact matters?",
    ["notes/b.md"],
    "chat:unsafe/id",
    traversal=traversal,
  )

  latest = json.loads(next((tmp_path / "app-state" / "read-trace").glob("*.json")).read_text())
  logged = json.loads(next((tmp_path / "app-state" / "read-log").glob("*.jsonl")).read_text())
  assert latest == logged
  assert logged["schema"] == 4
  assert logged["status"] == "completed"
  assert logged["question"] == "Which detailed fact matters?"
  assert "files" not in logged
  assert logged["candidates"] == ["notes/b.md"]
  assert logged["traversal"]["opened"][1]["path"] == "mocs/a.md"
  assert logged["traversal"]["selected"] == ["notes/b.md"]


def test_failed_read_is_observable_without_affecting_usage(monkeypatch, tmp_path):
  monkeypatch.setattr(memory_store, "STATE", tmp_path / "app-state")

  memory_store.record_read(
    None,
    "What should have been recalled?",
    [],
    "chat-1",
    status="failed",
    reason="not_ready",
  )

  trace = json.loads(
    (tmp_path / "app-state" / "read-trace" / "chat-1.json").read_text()
  )
  assert trace["status"] == "failed"
  assert trace["reason"] == "not_ready"
  assert trace["commit"] is None
  assert "files" not in trace
  assert trace["traversal"] == {}
  assert not (tmp_path / "app-state" / "usage.json").exists()
  assert not (tmp_path / "app-state" / "read-log").exists()


def test_retrieve_distinguishes_not_ready_from_a_graph_read_failure(monkeypatch):
  monkeypatch.setattr(memory_search, "ready_pointer", lambda: None)
  not_ready = memory_search.retrieve("what did we decide")
  assert not_ready.status == memory_search.RESULT_FAILED
  assert not_ready.reason == memory_search.RESULT_REASON_NOT_READY

  monkeypatch.setattr(
    memory_search,
    "ready_pointer",
    lambda: {"commit": "0" * 40},
  )

  for failure in (OSError("private internal detail"),
                  sqlite3.DatabaseError("index unusable")):
    def fail_read(*_args, _failure=failure, **_kwargs):
      raise _failure

    monkeypatch.setattr(memory_search, "lookup", fail_read)
    read_failed = memory_search.retrieve("what did we decide")
    assert read_failed.status == memory_search.RESULT_FAILED
    assert read_failed.reason == memory_search.RESULT_REASON_READ_FAILED


def test_failed_receipt_exposes_only_a_safe_reason_enum():
  assert memory_search._result_payload(memory_search.RecallResult(
    memory_search.RESULT_FAILED,
    "Memory lookup failed.",
    reason=memory_search.RESULT_REASON_NOT_READY,
  )) == {
    "activity_id": memory_search.SEARCH_ACTIVITY_ID,
    "status": "failed",
    "outcome": memory_search.RESULT_FAILED,
    "label": "Memory isn't ready yet",
    "phase": "catalog",
    "lookup_id": None,
    "reason": memory_search.RESULT_REASON_NOT_READY,
    "discovery_complete": True,
  }
  assert memory_search._result_payload(memory_search.RecallResult(
    memory_search.RESULT_FAILED,
    "Memory lookup failed.",
    reason="/private/path",
  )) == {
    "activity_id": memory_search.SEARCH_ACTIVITY_ID,
    "status": "failed",
    "outcome": memory_search.RESULT_FAILED,
    "label": "Memory lookup failed",
    "phase": "catalog",
    "lookup_id": None,
    "discovery_complete": True,
  }


def test_empty_receipt_is_an_explicit_no_relevant_result():
  assert memory_search._result_payload(memory_search.RecallResult(
    memory_search.RESULT_EMPTY,
    "No relevant memories.",
  )) == {
    "activity_id": memory_search.SEARCH_ACTIVITY_ID,
    "status": "empty",
    "outcome": memory_search.RESULT_EMPTY,
    "label": "Searched Memory — nothing relevant",
    "detail": "Nothing relevant is recorded yet.",
    "phase": "catalog",
    "lookup_id": None,
    "reason": memory_search.RESULT_REASON_NO_RELEVANT_RESULT,
    "discovery_complete": True,
  }


def test_live_reader_uses_the_cli_default_model_unless_settings_name_one(monkeypatch, tmp_path):
  models = []
  monkeypatch.setattr(memory_search, "available_provider", lambda _requested: "claude")
  monkeypatch.setattr(
    memory_search,
    "run_text",
    lambda provider, _prompt, **kwargs: (
      models.append((provider, kwargs.get("model"))) or TextResult('{"finish":true}')
    ),
  )
  monkeypatch.setenv("MEMORY_READER_PROVIDER", "claude")
  monkeypatch.setenv("APP_STORAGE_DIR", str(tmp_path))

  # No benchmark has justified a cheaper reader, so the default is the CLI's.
  result = memory_search._live_text_call()("navigate")
  assert "model" not in result.attempts[0]

  (tmp_path / "settings.json").write_text(json.dumps({
    "model": "claude-opus-4-7",
    "reader_models": {"claude": "sonnet"},
  }))
  memory_search._live_text_call()("navigate")
  (tmp_path / "settings.json").write_text(json.dumps({"reader_models": {"claude": ""}}))
  memory_search._live_text_call()("navigate")

  # The nightly writer's `model` never leaks into live navigation.
  assert models == [("claude", None), ("claude", "sonnet"), ("claude", None)]


def test_live_reader_retries_on_cli_default_when_reader_model_is_unavailable(
  monkeypatch, tmp_path,
):
  calls = []
  monkeypatch.setattr(memory_search, "available_provider", lambda _requested: "claude")
  monkeypatch.setenv("APP_STORAGE_DIR", str(tmp_path))
  (tmp_path / "settings.json").write_text(json.dumps({"reader_models": {"claude": "haiku"}}))

  def run(provider, _prompt, **kwargs):
    calls.append((provider, kwargs.get("model")))
    if kwargs.get("model") == "haiku":
      return TextResult(
        None, ProviderFailure("model_unavailable", terminal=True, scope="choice"),
      )
    return TextResult('{"finish":true}')

  monkeypatch.setattr(memory_search, "run_text", run)
  monkeypatch.setenv("MEMORY_READER_PROVIDER", "claude")
  text_call = memory_search._live_text_call()

  first = text_call("first")
  second = text_call("second")
  assert first.text == second.text == '{"finish":true}'
  assert [attempt["outcome"] for attempt in first.attempts] == ["model_unavailable", "ok"]
  assert calls == [("claude", "haiku"), ("claude", None), ("claude", None)]

def test_overlong_candidate_metadata_preserves_ids_and_marks_discovery_partial(monkeypatch):
  candidates = [
    Candidate(f"note-{i}", f"notes/note-{i}.md", "Project", "x" * 10_000)
    for i in range(200)
  ]
  monkeypatch.setattr(memory_search, "catalogue", lambda *_args: (candidates, [], True))
  prompts = []
  result = memory_search.lookup(
    "project", "0" * 40,
    text_call=lambda prompt: prompts.append(prompt) or '{"selected":["note-199"]}',
    guidance_record={},
  )

  assert len(prompts[0].split("CANDIDATES", 1)[1]) < 160_100
  assert "\nnote-199 | Project" in prompts[0]
  assert memory_search._answer(result).files == ("notes/note-199.md",)
  assert memory_search._answer(result).discovery_complete is False
