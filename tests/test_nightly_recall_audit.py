from __future__ import annotations

import asyncio
import json
import re
import urllib.parse
from pathlib import Path

import pytest

import memory_graph
import memory_runner
import memory_store
from memory_text_provider import TextResult, classify_process_failure


MEMORY_CORE_PROMPT = " ".join(
  (Path(memory_runner.__file__).parent / "memory-core.md").read_text().split()
)


def _self_review():
  return {
    "hardest_decision": "Distinguishing durable facts from transient context.",
    "possibly_missed": "none",
    "prompt_change": "none",
    "next_experiment": "none",
  }


def _reviewed(fields: dict) -> dict:
  return {
    "summary": "reviewed",
    "self_review": _self_review(),
    "read_audits": [],
    "recall_guidance": None,
    "followups": [],
    "updates": [],
    "links": [],
    "deletes": [],
    **fields,
  }


def _memory_contract():
  return {
    "schema": 5,
    "data": {"shared_memory": "write"},
    "background": {
      "job": "fetch.sh",
      "mode": "scheduled",
    },
  }


def test_app_active_requires_current_memory_permissions_and_scheduled_job(
  monkeypatch,
):
  app = {
    "id": 57,
    "capability_contract": _memory_contract(),
  }
  monkeypatch.setattr(memory_runner, "_api_json", lambda _path: app)
  assert memory_runner._app_active(57) is True

  future_additive_contract = {
    **app,
    "capability_contract": {**_memory_contract(), "schema": 6},
  }
  monkeypatch.setattr(
    memory_runner, "_api_json", lambda _path: future_additive_contract,
  )
  assert memory_runner._app_active(57) is True

  legacy_receipt = {
    **app,
    "capability_contract": {
      **_memory_contract(),
      "schema": 2,
      "background": {
        "job": "fetch.sh",
        "mode": "scheduled",
        "agent": True,
        "authority": "scoped_system_job",
      },
    },
  }
  monkeypatch.setattr(memory_runner, "_api_json", lambda _path: legacy_receipt)
  assert memory_runner._app_active(57) is False

  wrong_permission = {
    **app,
    "capability_contract": {
      **_memory_contract(),
      "data": {"shared_memory": "read"},
    },
  }
  monkeypatch.setattr(memory_runner, "_api_json", lambda _path: wrong_permission)
  assert memory_runner._app_active(57) is False


def test_preflight_failure_replaces_stale_run_status(monkeypatch, tmp_path):
  recorded = []
  # Read no live run journal: an orphaned "running" entry there would be
  # closed first and add a record this test is not about.
  monkeypatch.setattr(memory_runner, "STATE", tmp_path)
  monkeypatch.setattr(memory_runner, "_app_id", lambda: 57)
  monkeypatch.setattr(memory_runner, "APP_TOKEN", "")
  monkeypatch.setattr(
    memory_runner, "ready_pointer", lambda: {"commit": "ready-commit"},
  )
  monkeypatch.setattr(
    memory_runner, "_record_run_status", lambda record: recorded.append(record),
  )

  assert asyncio.run(memory_runner.run()) == 1
  assert len(recorded) == 1
  assert recorded[0]["status"] == "failed"
  assert recorded[0]["error_code"] == "missing_app_token"
  assert recorded[0]["commit"] == "ready-commit"
  assert recorded[0]["run_id"].startswith("preflight-")


def test_orphaned_running_status_is_closed_before_the_next_run(
  monkeypatch, tmp_path,
):
  state = tmp_path / "app-state"
  state.mkdir()
  (state / "run-status.json").write_text(json.dumps({
    "schema": 1,
    "run_id": "orphaned-run",
    "status": "running",
    "started_at": "2026-07-29T05:30:00+00:00",
    "commit": "ready-before",
  }))
  recorded = []
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(
    memory_runner, "_record_run_status", lambda item: recorded.append(item),
  )

  memory_runner._reconcile_interrupted_run("2026-07-30T05:30:00+00:00")

  assert recorded == [{
    "schema": 1,
    "run_id": "orphaned-run",
    "status": "abandoned",
    "started_at": "2026-07-29T05:30:00+00:00",
    "finished_at": "2026-07-30T05:30:00+00:00",
    "commit": "ready-before",
    "error_code": "previous_run_interrupted",
  }]


def test_deleted_chat_prompt_uses_non_linking_provenance(tmp_path):
  chat = {
    "id": "deleted-chat-id",
    "title": "A deleted conversation",
    "updated_at": "2026-07-30T00:00:00",
    "deleted_at": "2026-07-30T01:00:00",
    "messages": [{"role": "user", "text": "I prefer concise reports."}],
  }
  encoded, included = memory_runner._proposal_envelope(tmp_path, [chat], [])
  payload = json.loads(encoded)

  assert included == [chat]
  staged = payload["captured_chats"][0]
  assert staged["source_handle"] == "deleted:d01"
  assert "deleted-chat-id" not in encoded
  assert memory_runner._source_handles([chat]) == {}


def test_deleted_chat_handle_is_expanded_during_provider_validation(
  monkeypatch, tmp_path,
):
  chat = {
    "id": "deleted-chat-id",
    "title": "A deleted conversation",
    "updated_at": "2026-07-30T00:00:00",
    "deleted_at": "2026-07-30T01:00:00",
    "messages": [{"role": "user", "text": "I prefer concise reports."}],
  }
  proposal = {
    "updates": [{
      "path": "notes/concise.md",
      "content": (
        "---\ntype: note\ntitle: Concise reports are preferred\n"
        "source: [deleted:d01]\n---\nConcise reports are preferred.\n"
      ),
    }],
    "deletes": [],
    "followups": [],
    "read_audits": [],
    "self_review": _self_review(),
  }
  providers = memory_runner.ProviderPool([
    {"provider": "codex", "model": "gpt-test", "effort": None},
  ])
  monkeypatch.setattr(memory_runner, "_SOURCE_ARCHIVE_KEY", tmp_path / "key")
  monkeypatch.setattr(memory_runner, "_proposal_prompt", lambda *_args, **_kwargs: "prompt")
  monkeypatch.setattr(memory_runner, "_known_chat_sources", lambda _path: set())
  monkeypatch.setattr(memory_runner, "_known_deleted_source_ids", lambda _path: set())
  monkeypatch.setattr(memory_runner, "_known_deleted_source", lambda _path: False)
  monkeypatch.setattr(
    memory_runner, "run_text", lambda *_args, **_kwargs: TextResult(json.dumps(proposal)),
  )

  outcome = memory_runner._proposal(57, tmp_path, [chat], [], providers)

  assert outcome.status == "ok"
  content = outcome.proposal["updates"][0]["content"]
  assert "source: [deleted-chat:" in content
  assert "deleted:d01" not in content
  assert chat["id"] not in content


def test_deleted_chat_source_is_accepted_only_when_available():
  proposal = {
    "updates": [{
      "path": "notes/concise.md",
      "content": (
        "---\n"
        "type: note\n"
        "title: Concise reports are preferred\n"
        "source: [deleted-chat]\n"
        "---\n"
        "Concise reports are preferred.\n"
      ),
    }],
    "deletes": [],
    "followups": [],
    "read_audits": [],
    "self_review": _self_review(),
  }

  normalized = memory_runner._normalize_proposal(
    proposal,
    allowed_chat_ids=set(),
    source_handles={},
    allow_deleted_source=True,
  )
  assert normalized["updates"] == proposal["updates"]

  with pytest.raises(memory_runner.ProposalValidationError) as raised:
    memory_runner._normalize_proposal(
      proposal,
      allowed_chat_ids=set(),
      source_handles={},
      allow_deleted_source=False,
    )
  assert raised.value.code == "unverified_chat_provenance"

  leaked_body = {
    **proposal,
    "updates": [{
      **proposal["updates"][0],
      "content": proposal["updates"][0]["content"].replace(
        "Concise reports are preferred.",
        "Concise reports are preferred (deleted-chat-id).",
      ),
    }],
  }
  with pytest.raises(memory_runner.ProposalValidationError) as raised:
    memory_runner._normalize_proposal(
      leaked_body,
      allowed_chat_ids=set(),
      source_handles={},
      allow_deleted_source=True,
      forbidden_chat_ids={"deleted-chat-id"},
    )
  assert raised.value.code == "deleted_chat_identifier"

  raw_id = {
    **proposal,
    "updates": [{
      **proposal["updates"][0],
      "content": proposal["updates"][0]["content"].replace(
        "deleted-chat", "chat:deleted-chat-id",
      ),
    }],
  }
  with pytest.raises(memory_runner.ProposalValidationError) as raised:
    memory_runner._normalize_proposal(
      raw_id,
      allowed_chat_ids=set(),
      source_handles={},
      allow_deleted_source=True,
    )
  assert raised.value.code == "unverified_chat_provenance"

  marker_outside_source = {
    **proposal,
    "updates": [{
      **proposal["updates"][0],
      "content": (
        "---\n"
        "type: note\n"
        "description: learned from deleted-chat\n"
        "source: []\n"
        "---\n"
        "Concise reports are preferred.\n"
      ),
    }],
  }
  with pytest.raises(memory_runner.ProposalValidationError) as raised:
    memory_runner._normalize_proposal(
      marker_outside_source,
      allowed_chat_ids=set(),
      source_handles={},
      allow_deleted_source=True,
    )
  assert raised.value.code == "unverified_chat_provenance"


def test_deleted_chat_backlinks_are_anonymized_and_deduplicated(
  tmp_path, monkeypatch,
):
  monkeypatch.setattr(
    memory_runner, "_SOURCE_ARCHIVE_KEY", tmp_path / "source-key.json",
  )
  notes = tmp_path / "notes"
  notes.mkdir()
  note = notes / "preference.md"
  note.write_text(
    "---\n"
    "type: note\n"
    "source: [chat:deleted-one, chat:active, chat:deleted-two]\n"
    "---\n"
    "A durable preference.\n",
    encoding="utf-8",
  )

  changed = memory_runner._anonymize_deleted_chat_sources(
    tmp_path, {"deleted-one", "deleted-two"},
  )

  assert changed == ["notes/preference.md"]
  text = note.read_text(encoding="utf-8")
  assert "chat:deleted-one" not in text
  assert "chat:deleted-two" not in text
  assert re.search(
    r"source: \[deleted-chat:[0-9a-f]{32}, chat:active, "
    r"deleted-chat:[0-9a-f]{32}\]",
    text,
  )
  assert memory_runner._known_deleted_source(tmp_path) is True


def test_source_record_keeps_metadata_only_and_scrubs_deleted_chat_identity(
  tmp_path, monkeypatch,
):
  monkeypatch.setattr(
    memory_runner, "_SOURCE_ARCHIVE_KEY", tmp_path / "source-key.json",
  )
  staging = tmp_path / "repository"
  (staging / "sources").mkdir(parents=True)
  active = {
    "id": "chat-source-one",
    "title": "A useful conversation",
    "updated_at": "2026-07-30T00:00:00",
    "deleted_at": None,
    "messages": [
      {"role": "user", "text": "I prefer concise reports."},
      {"role": "assistant", "text": "Understood."},
    ],
  }

  source_id, changed = memory_runner._record_chat_source(staging, active)
  assert changed is True
  path = staging / "sources" / f"{source_id}.json"
  record = json.loads(path.read_text())
  assert record["chat_id"] == "chat-source-one"
  assert record["title"] == "A useful conversation"
  assert record["last_activity"] == "2026-07-30T00:00:00"
  assert "snapshots" not in record
  assert "messages" not in path.read_text()

  deleted = {
    **active,
    "deleted_at": "2026-07-31T00:00:00",
  }
  next_source_id, changed = memory_runner._record_chat_source(staging, deleted)
  assert next_source_id == source_id
  assert changed is True
  record = json.loads(path.read_text())
  assert "chat_id" not in record
  assert "title" not in record
  assert "chat-source-one" not in path.read_text()
  assert record["deleted_at"] == "2026-07-31T00:00:00"
  assert record["last_activity"] == "2026-07-30T00:00:00"


def test_source_record_migration_removes_historical_excerpt_data(tmp_path):
  staging = tmp_path / "repository"
  (staging / "sources").mkdir(parents=True)
  source_id = "a" * 32
  path = staging / "sources" / f"{source_id}.json"
  path.write_text(json.dumps({
    "schema": 1,
    "source_id": source_id,
    "chat_id": "active-chat",
    "title": "A useful chat",
    "updated_at": "2026-08-19T12:00:00+00:00",
    "deleted_at": None,
    "snapshots": [{
      "input": {"messages": [{"role": "user", "text": "private excerpt"}]},
    }],
  }))

  changed = memory_runner._migrate_source_records(staging)

  assert changed == [f"sources/{source_id}.json"]
  record = json.loads(path.read_text())
  assert record == {
    "schema": 2,
    "source_id": source_id,
    "chat_id": "active-chat",
    "title": "A useful chat",
    "last_activity": "2026-08-19T12:00:00+00:00",
    "deleted_at": None,
  }
  assert "private excerpt" not in path.read_text()


def test_purged_source_retirement_scrubs_chat_id_without_a_detail_record(
  tmp_path, monkeypatch,
):
  monkeypatch.setattr(
    memory_runner, "_SOURCE_ARCHIVE_KEY", tmp_path / "source-key.json",
  )
  staging = tmp_path / "repository"
  (staging / "sources").mkdir(parents=True)
  chat = {
    "id": "purged-source",
    "title": "A retained source",
    "updated_at": "2026-07-30T00:00:00",
    "deleted_at": None,
    "messages": [{"role": "user", "text": "A durable fact."}],
  }
  source_id, _ = memory_runner._record_chat_source(staging, chat)

  next_source_id, changed = memory_runner._retire_unavailable_chat_source(
    staging, "purged-source",
  )

  assert next_source_id == source_id
  assert changed is True
  record = json.loads(
    (staging / "sources" / f"{source_id}.json").read_text(),
  )
  assert "chat_id" not in record
  assert record["source_unavailable_at"]
  assert "purged-source" not in json.dumps(record)


def test_archived_source_lifecycle_detects_deleted_and_purged_chats(
  tmp_path, monkeypatch,
):
  monkeypatch.setattr(
    memory_runner,
    "_archived_active_chat_ids",
    lambda _staging: {"active", "deleted", "purged", "already-checked"},
  )

  def detail(chat_id):
    if chat_id == "purged":
      return None, 404
    return ({
      "id": chat_id,
      "deleted_at": "2026-08-01T00:00:00" if chat_id == "deleted" else None,
    }, 200)

  monkeypatch.setattr(memory_runner, "_fetch_chat_detail", detail)

  deleted, unavailable = memory_runner._collect_archived_source_lifecycle(
    tmp_path, {"already-checked"},
  )

  assert deleted == [{
    "id": "deleted", "deleted_at": "2026-08-01T00:00:00",
  }]
  assert unavailable == {"purged"}


def test_source_catalog_marks_a_scrubbed_archive_deleted(tmp_path):
  (tmp_path / "sources").mkdir()
  source_id = "c" * 32
  (tmp_path / "sources" / f"{source_id}.json").write_text(json.dumps({
    "schema": 1,
    "source_id": source_id,
    "title": "Purged source",
    "deleted_at": None,
    "source_unavailable_at": "2026-08-01T00:00:00+00:00",
    "last_activity": "2026-07-30T00:00:00+00:00",
  }))

  by_id, by_chat_id = memory_graph._source_catalog(tmp_path)

  assert by_id[source_id]["kind"] == "deleted"
  assert by_chat_id == {}


def test_deleted_source_handle_expands_to_opaque_retained_source():
  source_id = "a" * 32
  proposal = {
    "updates": [{
      "path": "notes/concise.md",
      "content": (
        "---\n"
        "type: note\n"
        "title: Concise reports are preferred\n"
        "source: [deleted:d01]\n"
        "---\n"
        "Concise reports are preferred.\n"
      ),
    }],
    "deletes": [],
    "followups": [],
    "read_audits": [],
    "self_review": _self_review(),
  }

  normalized = memory_runner._normalize_proposal(
    proposal,
    allowed_chat_ids=set(),
    deleted_source_handles={"d01": source_id},
    allowed_deleted_source_ids={source_id},
    allow_deleted_source=True,
  )
  assert f"source: [deleted-chat:{source_id}]" in (
    normalized["updates"][0]["content"]
  )


def test_graph_catalog_links_note_to_source_archive(tmp_path):
  (tmp_path / "mocs").mkdir()
  (tmp_path / "notes").mkdir()
  (tmp_path / "sources").mkdir()
  (tmp_path / "index.md").write_text(
    "---\ntype: moc\ntitle: Memory\n---\n[[topic]]\n",
  )
  (tmp_path / "mocs" / "topic.md").write_text(
    "---\ntype: moc\ntitle: Topic\n---\n[[fact]]\n",
  )
  (tmp_path / "notes" / "fact.md").write_text(
    "---\ntype: note\ntitle: A fact\nsource: [chat:active-chat]\n"
    "mocs: [topic]\nimportance: 5\n---\nA fact.\n",
  )
  source_id = "b" * 32
  (tmp_path / "sources" / f"{source_id}.json").write_text(json.dumps({
    "schema": 1,
    "source_id": source_id,
    "chat_id": "active-chat",
    "title": "Source conversation",
    "last_activity": "2026-08-01T12:00:00+00:00",
    "deleted_at": None,
  }))

  graph = memory_graph.build(tmp_path)
  fact = next(node for node in graph["nodes"] if node["id"] == "fact")
  assert "importance" not in fact
  assert fact["source_refs"] == [{
    "source_id": source_id,
    "kind": "active",
    "chat_id": "active-chat",
    "title": "Source conversation",
    "last_activity": "2026-08-01T12:00:00+00:00",
  }]


def test_maintenance_routes_app_owned_warnings_without_repeated_writer_work(
  tmp_path,
):
  (tmp_path / "notes").mkdir()
  (tmp_path / "mocs").mkdir()
  (tmp_path / "index.md").write_text(
    "---\ntype: moc\ntitle: Memory\n---\n"
    "[[maintaining-memory]]\n[[writer-owned]]\n",
    encoding="utf-8",
  )
  (tmp_path / "mocs" / "maintaining-memory.md").write_text(
    "---\ntype: note\ntitle: Owned\nmanaged_by: memory\n---\nOwned.\n",
    encoding="utf-8",
  )
  (tmp_path / "notes" / "writer-owned.md").write_text(
    "---\ntype: note\ntitle: Writer owned\n---\nWriter owned.\n",
    encoding="utf-8",
  )
  graph = memory_graph.build(tmp_path)
  graph["problems"].extend([
    {
      "kind": "missing_description",
      "severity": "warning",
      "node": "maintaining-memory",
    },
    {
      "kind": "missing_description",
      "severity": "warning",
      "node": "writer-owned",
    },
    {
      "kind": "missing_description",
      "severity": "warning",
      "node": "maintaining-memory",
    },
  ])
  (tmp_path / "graph.json").write_text(json.dumps(graph), encoding="utf-8")

  diagnostics = memory_runner._maintenance_diagnostics(tmp_path)
  flags = memory_runner._maintenance_flags(tmp_path)

  owned = [
    item for item in diagnostics
    if item["path"] == "mocs/maintaining-memory.md"
  ]
  assert owned == [{
    "code": "graph.missing_description",
    "kind": "missing_description",
    "severity": "warning",
    "node": "maintaining-memory",
    "path": "mocs/maintaining-memory.md",
    "owner": "memory",
    "actionable_by_writer": False,
  }]
  assert [item["path"] for item in flags] == ["notes/writer-owned.md"]
  assert flags[0]["code"] == "graph.missing_description"


def test_audit_reads_loads_selected_nodes_from_trace_revision(monkeypatch):
  loaded = []

  def read_revision(commit, path):
    loaded.append((commit, path))
    return "---\ntitle: Quiet UI\n---\nThe partner prefers calm interfaces.\n"

  monkeypatch.setattr(memory_runner, "read_revision_file", read_revision)

  audits = memory_runner._audit_reads("fallback-commit", [{
    "read_id": "read-1",
    "at": "2026-08-27T05:00:00+00:00",
    "question": "What interface style does the partner prefer?",
    "chat_id": "chat-1",
    "commit": "trace-commit",
    "files": ["notes/quiet-ui.md"],
    "traversal": {"opened": [], "frontier_at_stop": []},
  }], [{"read_id": "read-1", "selected": ["notes/quiet-ui.md"], "reason": ""}])

  assert loaded == []
  audits = [memory_runner._hydrate_audit(audits[0])]
  assert loaded == [("trace-commit", "notes/quiet-ui.md")]
  assert audits[0]["deep"]["missed"] == []
  assert audits[0]["deep"]["overreach"] == []
  assert audits[0]["live"]["selected_nodes"] == [{
    "path": "notes/quiet-ui.md",
    "title": "quiet ui",
    "content": (
      "---\ntitle: Quiet UI\n---\n"
      "The partner prefers calm interfaces.\n"
    ),
  }]


def test_audit_prompt_view_preserves_grouped_frontier_route_references():
  audit = {
    "live": {"frontier_at_stop": [{
      "depth": 1, "from": "index", "description": "drop",
      "nodes": [{
        "id": "useful", "path": "notes/useful.md",
        "title": "Useful", "description": "drop",
      }],
    }]},
    "deep": {"frontier_at_stop": []},
  }

  supplied = memory_runner._audit_prompt_view(audit)

  assert supplied["live"]["frontier_at_stop"] == [{
    "depth": 1, "from": "index",
    "nodes": [{"id": "useful"}],
  }]
  assert audit["live"]["frontier_at_stop"][0]["nodes"][0]["title"] == "Useful"


def test_combined_proposal_preserves_each_batch_report():
  combined = memory_runner._combined_proposal([
    {
      "summary": "  First   batch. ",
      "followups": ["Check this", "Shared"],
      "read_audits": [{"read_id": "one"}],
      "self_review": _self_review(),
      "recall_guidance": {
        "action": "replace", "instruction": "First lesson.",
        "reason": "Older evidence.", "evidence_read_ids": ["one"],
      },
    },
    {
      "summary": "Second batch.",
      "followups": ["Shared", "Check that"],
      "read_audits": [{"read_id": "two"}],
      "self_review": _self_review(),
      "recall_guidance": {
        "action": "replace", "instruction": "Fresh lesson.",
        "reason": "Newer evidence.", "evidence_read_ids": ["two"],
      },
    },
  ])

  assert combined == {
    "summary": "First batch. Second batch.",
    "followups": ["Check this", "Shared", "Check that"],
    "read_audits": [{"read_id": "one"}, {"read_id": "two"}],
    "writer_self_reviews": [_self_review(), _self_review()],
    "recall_guidance": {
      "action": "replace", "instruction": "Fresh lesson.",
      "reason": "Newer evidence.", "evidence_read_ids": ["two"],
    },
  }


def test_keep_does_not_erase_accepted_coaching_change():
  replacement = {"action": "replace", "instruction": "Open the relevant branch.",
                 "reason": "Reviewed misses", "evidence_read_ids": ["one"]}
  assert memory_runner._combined_proposal([
    {"recall_guidance": replacement},
    {"recall_guidance": {"action": "keep", "reason": "No new evidence",
                         "evidence_read_ids": []}},
  ])["recall_guidance"] == replacement
  assert memory_runner._combined_proposal([
    {"recall_guidance": replacement},
    {"recall_guidance": {"action": "clear", "reason": "Stale",
                         "evidence_read_ids": ["two"]}},
    {"recall_guidance": {"action": "keep", "reason": "Mixed",
                         "evidence_read_ids": []}},
  ])["recall_guidance"]["action"] == "clear"


def test_unreviewed_log_requeues_rows_with_their_replay_revision(monkeypatch, tmp_path):
  state = tmp_path / "app-state"
  (state / "read-log").mkdir(parents=True)
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")
  monkeypatch.setattr(memory_runner, "read_revision_file",
                      lambda commit, path: f"{path}@{commit}")
  traces = [
    {"schema": 4, "read_id": read_id, "at": "2026-09-01T00:00:00+00:00",
     "question": "Relevant fact?", "commit": "a" * 40, "files": []}
    for read_id in ("legacy", "pending")
  ]
  (state / "read-log" / "2026-09-01.jsonl").write_text(
    "".join(json.dumps(trace) + "\n" for trace in traces),
  )
  graph = {"nodes": [], "edges": []}
  # A row without its replay revision cannot show the replayed bodies, so it
  # stays provisional.
  (state / "recall-audit").mkdir()
  (state / "recall-audit" / "2026-09-01.jsonl").write_text(json.dumps({
    "read_id": "legacy", "at": traces[0]["at"],
    "verdict_source": "deep_replay_unreviewed",
    "deep_selected": ["notes/answer.md"],
  }) + "\n")
  # The unreachable disagreement is recorded exactly as run() records it.
  audit = memory_runner._audit_reads("b" * 40, [traces[1]], [{
    "read_id": "pending", "selected": ["notes/answer.md"], "reason": "fact",
  }])[0]
  memory_runner._record_recall_audits("run-1", [audit], {"read_audits": [
    memory_runner._unreviewed_verdict(audit),
  ]}, graph)

  for _night in range(2):
    recovered = memory_runner._unreviewed_read_audits()
    assert [item["read_id"] for item in recovered] == ["pending"]
    assert recovered[0]["deep"]["revision"] == "b" * 40
    assert recovered[0]["deep"]["missed_nodes"] == []
    assert memory_runner._hydrate_audit(recovered[0])["deep"]["missed_nodes"][0]["content"] == (
      "notes/answer.md@" + "b" * 40
    )

  memory_runner._record_recall_audits("run-2", recovered, {"read_audits": [{
    "read_id": "pending", "outcome": "miss", "overreach": False,
    "missed_nodes": ["notes/answer.md"], "overselected_nodes": [],
    "reason": "fact existed", "verdict_source": "writer",
  }]}, graph)
  assert memory_runner._unreviewed_read_audits() == []
  stats = json.loads((state / "recall-stats.json").read_text())
  assert (stats["reads_audited"], stats["reads_judged"],
          stats["provisional_reads"]) == (2, 1, 1)


def test_provisional_stats_are_not_judged_and_review_supersedes(monkeypatch, tmp_path):
  state = tmp_path / "app-state"
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")
  audit = {"read_id": "pending", "at": "2026-09-01T00:00:00+00:00",
           "question": "Relevant fact?", "live": {"selected": [], "opened": [],
           "frontier_at_stop": []}, "deep": {"selected": ["notes/answer.md"],
           "missed": ["notes/answer.md"], "overreach": []}}
  graph = {"nodes": [], "edges": []}
  memory_runner._record_recall_audits("run-1", [audit], {"read_audits": [
    memory_runner._unreviewed_verdict(audit),
  ]}, graph)
  first = json.loads((state / "recall-stats.json").read_text())
  assert (first["reads_audited"], first["reads_judged"], first["provisional_reads"],
          first["misses"]) == (1, 0, 1, 0)
  memory_runner._record_recall_audits("run-2", [audit], {"read_audits": [{
    "read_id": "pending", "outcome": "ok", "overreach": False,
    "missed_nodes": [], "overselected_nodes": [], "verdict_source": "writer",
  }]}, graph)
  second = json.loads((state / "recall-stats.json").read_text())
  assert (second["reads_audited"], second["reads_judged"],
          second["provisional_reads"], second["misses"]) == (1, 1, 0, 0)


def test_audit_rows_drop_the_live_frontier_without_changing_any_result(
  monkeypatch, tmp_path,
):
  # The live frontier is most of each logged row; holding the whole history
  # of it in memory grew every nightly run with no reader needing it.
  state = tmp_path / "app-state"
  (state / "read-log").mkdir(parents=True)
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_store, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")
  monkeypatch.setattr(memory_runner, "read_revision_file",
                      lambda commit, path: f"{path}@{commit}")
  monkeypatch.setattr(memory_store, "_note_creation_times",
                      lambda: {"notes/answer.md": "2026-08-01T00:00:00+00:00"})
  frontier = [{"path": "mocs/big.md", "nodes": [
    {"path": f"notes/n{index}.md", "title": "x" * 200} for index in range(50)
  ]}]
  traces = [
    {"schema": 4, "read_id": read_id, "at": f"2026-09-01T00:00:0{index}+00:00",
     "question": "Relevant fact?", "commit": "a" * 40, "files": [],
     "frontier_at_stop": frontier}
    for index, read_id in enumerate(("judged", "pending"))
  ]
  (state / "read-log" / "2026-09-01.jsonl").write_text(
    "".join(json.dumps(trace) + "\n" for trace in traces),
  )
  graph = {"nodes": [], "edges": []}
  audits = memory_runner._audit_reads("b" * 40, traces, [
    {"read_id": trace["read_id"], "selected": ["notes/answer.md"], "reason": "fact"}
    for trace in traces
  ])
  for audit in audits:
    audit["live"]["frontier_at_stop"] = frontier
  memory_runner._record_recall_audits("run-1", audits, {"read_audits": [
    {"read_id": "judged", "outcome": "miss", "overreach": True,
     "missed_nodes": ["notes/answer.md"], "overselected_nodes": ["notes/n1.md"],
     "reason": "fact existed", "usefulness": "mixed", "verdict_source": "writer"},
    memory_runner._unreviewed_verdict(audits[1]),
  ]}, graph)

  logged = memory_store.read_jsonl(state / "recall-audit" / next(
    path.name for path in (state / "recall-audit").glob("*.jsonl")
  ))
  assert {key for row in logged for key in row} - memory_store.AUDIT_ROW_FIELDS == {
    "live_frontier_at_stop", "live_stop_reason",
  }
  assert all("live_frontier_at_stop" not in row
             for row in memory_store.latest_audit_rows(state))

  def results() -> dict:
    stats = memory_runner._recall_stats_from_log({}, graph)
    stats.pop("updated_at")
    return {
      "usage": memory_store.note_usage_evidence(),
      "stats": stats,
      "requeued": memory_runner._unreviewed_read_audits(),
    }

  trimmed = results()
  monkeypatch.setattr(memory_store, "AUDIT_ROW_FIELDS",
                      frozenset(key for row in logged for key in row))
  assert results() == trimmed
  assert trimmed["usage"]["notes/answer.md"]["needed"] == 2
  assert [item["read_id"] for item in trimmed["requeued"]] == ["pending"]


def test_later_audit_item_sees_staged_coaching_without_publishing(monkeypatch, tmp_path):
  graph = {"nodes": [], "edges": [], "problems": []}
  seen = []
  writes = []
  monkeypatch.setattr(memory_runner, "_consolidation_candidates", lambda *_args: [])
  monkeypatch.setattr(memory_runner, "write_recall_guidance", writes.append)
  monkeypatch.setattr(memory_runner, "load_recall_guidance", lambda: {
    "instruction": "Old lesson", "evidence_read_ids": ["old"],
  })
  monkeypatch.setattr(memory_runner, "_apply_validated_proposal",
                      lambda _path, value, **_kwargs: (value, [], [], graph))
  def propose(_app, _path, _chats, audits, _providers, _deadline, **kwargs):
    seen.append(kwargs["current_recall_guidance"])
    read_id = audits[0]["read_id"]
    guidance = ({"action": "replace", "instruction": "New lesson",
                 "reason": "Reviewed", "evidence_read_ids": [read_id]}
                if read_id == "one" else
                {"action": "keep", "instruction": "", "reason": "Mixed",
                 "evidence_read_ids": []})
    return memory_runner.ProposalOutcome("ok", {
      "updates": [], "deletes": [], "read_audits": [{"read_id": read_id}],
      "recall_guidance": guidance,
    }, "codex", "test", [])
  monkeypatch.setattr(memory_runner, "_proposal", propose)
  result = memory_runner._consolidate_batches(
    57, tmp_path, graph, [], [{"read_id": "one"}, {"read_id": "two"}],
    memory_runner.ProviderPool([]),
  )
  assert seen == [None, {"instruction": "New lesson", "reason": "Reviewed",
                           "evidence_read_ids": ["one"]}]
  assert memory_runner._combined_proposal(result.proposals)["recall_guidance"]["instruction"] == "New lesson"
  assert writes == []


def test_legacy_stats_migration_with_no_valid_audit_rows_keeps_cursor(monkeypatch, tmp_path):
  state = tmp_path / "app-state"
  log = state / "recall-audit" / "old.jsonl"
  log.parent.mkdir(parents=True)
  log.write_text("not json\n")
  target = state / "recall-stats.json"
  cursor = "2026-09-01T00:00:00+00:00"
  target.write_text(json.dumps({"recent": [], "last_audited_at": cursor}))
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", target)
  assert memory_runner._migrate_recall_stats() is True
  migrated = json.loads(target.read_text())
  assert migrated["last_audited_at"] == cursor
  assert (migrated["reads_judged"], migrated["provisional_reads"]) == (0, 0)


def test_failed_publication_does_not_apply_coaching_or_settle_review(monkeypatch, tmp_path):
  graph = {"nodes": [], "edges": [], "problems": []}
  audit = {"read_id": "old", "at": "2026-09-01T00:00:00+00:00",
           "question": "Fact?", "live": {"selected": []},
           "deep": {"selected": ["notes/fact.md"], "missed": ["notes/fact.md"]}}
  verdict = {"read_id": "old", "outcome": "miss", "overreach": False,
             "missed_nodes": ["notes/fact.md"], "overselected_nodes": []}
  fresh = {**audit, "read_id": "fresh", "at": "2026-09-02T00:00:00+00:00"}
  audit["previous_review"] = {"source": "deep_replay_unreviewed"}
  proposal = {"read_audits": [verdict], "updates": [], "deletes": [],
              "recall_guidance": {"action": "replace", "instruction": "Find facts",
                                  "reason": "Reviewed", "evidence_read_ids": ["old"]}}
  outcome = memory_runner.ProposalOutcome("ok", proposal, "codex", "test", [])
  consolidation = memory_runner.BatchConsolidation(
    [proposal], [outcome], graph, [], [], [], [audit], [], [], None, None,
    0, [], 1, 0,
  )
  applied = []
  recorded = []
  monkeypatch.setattr(memory_runner, "_app_id", lambda: 57)
  monkeypatch.setattr(memory_runner, "APP_TOKEN", "scoped-token")
  monkeypatch.setattr(memory_runner, "_app_active", lambda _app: True)
  monkeypatch.setattr(memory_runner, "ready_pointer", lambda: {"commit": "ready"})
  monkeypatch.setattr(memory_runner, "start_staging", lambda _seed: ("run", tmp_path))
  monkeypatch.setattr(memory_runner, "discard_staging", lambda _path: None)
  monkeypatch.setattr(memory_runner, "_migrate_recall_stats", lambda: False)
  monkeypatch.setattr(memory_runner, "_migrate_source_records", lambda _path: [])
  monkeypatch.setattr(memory_runner, "build_graph", lambda *_a, **_k: graph)
  monkeypatch.setattr(memory_runner, "_reconcile_app_owned_docs", lambda *_a: ([], []))
  monkeypatch.setattr(memory_runner, "_collect_capture_intake",
                      lambda: memory_runner.CaptureIntake([]))
  monkeypatch.setattr(memory_runner, "_known_chat_sources", lambda _path: set())
  monkeypatch.setattr(memory_runner, "_archived_active_chat_ids", lambda _path: set())
  monkeypatch.setattr(memory_runner, "_collect_archived_source_lifecycle",
                      lambda *_a: ([], []))
  monkeypatch.setattr(memory_runner, "_anonymize_deleted_chat_sources",
                      lambda *_a: [])
  monkeypatch.setattr(memory_runner, "_pending_read_traces", lambda: [fresh])
  monkeypatch.setattr(memory_runner, "_unreviewed_read_audits", lambda: [audit])
  monkeypatch.setattr(memory_runner, "_deep_replays", lambda *_a: [])
  monkeypatch.setattr(memory_runner, "_audit_reads", lambda *_a: [fresh])
  queued = []
  def consolidate(*args):
    queued.append([item["read_id"] for item in args[4]])
    return consolidation
  monkeypatch.setattr(memory_runner, "_consolidate_batches", consolidate)
  monkeypatch.setattr(memory_runner, "_repair_orphans", lambda *_a: [])
  monkeypatch.setattr(memory_runner, "_record_run_status", lambda *_a: None)
  monkeypatch.setattr(memory_runner, "_apply_recall_guidance", lambda *_a: applied.append(1))
  monkeypatch.setattr(memory_runner, "_record_recall_audits", lambda *_a: recorded.append(_a))
  def fail_publish(_path):
    raise RuntimeError("publication failed")
  monkeypatch.setattr(memory_runner, "publish", fail_publish)
  assert asyncio.run(memory_runner.run()) == 1
  assert applied == recorded == []
  monkeypatch.setattr(memory_runner, "publish", lambda _path: {"commit": "next", "changed": True})
  monkeypatch.setattr(memory_runner, "refresh_profile", lambda **_kwargs: {})
  monkeypatch.setattr(memory_runner, "consume_captures", lambda *_a: None)
  monkeypatch.setattr(memory_runner, "_append_update_log", lambda *_a, **_k: None)
  monkeypatch.setattr(memory_runner, "_mark_consolidated_through_publication", lambda *_a, **_kw: None)
  assert asyncio.run(memory_runner.run()) == 0
  assert len(recorded) == 1
  final_verdicts = recorded[0][2]["read_audits"]
  assert [(item["read_id"], item["verdict_source"]) for item in final_verdicts] == [
    ("fresh", "deep_replay_unreviewed"), ("old", "writer"),
  ]
  # Tonight's disagreement precedes the older backlog; size is not a priority score.
  assert queued == [["fresh", "old"], ["fresh", "old"]]


@pytest.mark.parametrize("failure", [
  {"provider": "x", "rejection_code": "unknown_read_audit"},
  {"provider": "codex", "failure_code": "invalid_output"},
  {"provider": "codex", "failure_code": "timeout"},
])
def test_failed_audits_are_retained_without_starving_unattempted_reads(
  monkeypatch, tmp_path, failure,
):
  # Failed work is retained, but attempted failures move behind unattempted
  # reads. The existing consecutive-failure stop still bounds each night.
  state = tmp_path / "app-state"
  (state / "read-log").mkdir(parents=True)
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")
  monkeypatch.setattr(memory_runner, "read_revision_file",
                      lambda commit, path: f"{path}@{commit}")
  graph = {"nodes": [], "edges": [], "problems": []}

  def trace(read_id):
    return {"schema": 4, "read_id": read_id, "at": "2026-09-01T00:00:10+00:00" if read_id == "fresh" else "2026-09-01T00:00:00+00:00",
            "question": "Relevant fact?", "commit": "a" * 40, "files": []}

  def replay(read_id, size):
    return {"read_id": read_id, "reason": "fact", "attempts": [],
            "selected": [f"notes/{read_id}-{index}.md" for index in range(size)]}

  sizes = {"poison1": 5, "poison2": 4, "poison3": 3, "poison4": 2, "fresh": 1,
           "fresh2": 1}
  (state / "read-log" / "2026-09-01.jsonl").write_text(
    "".join(json.dumps(trace(read_id)) + "\n" for read_id in sizes),
  )
  backlog = memory_runner._audit_reads(
    "b" * 40, [trace(f"poison{index}") for index in (1, 2, 3)],
    [replay(f"poison{index}", sizes[f"poison{index}"]) for index in (1, 2, 3)],
  )
  memory_runner._record_recall_audits("run-0", backlog, {"read_audits": [
    *map(memory_runner._unreviewed_verdict, backlog),
  ]}, graph)
  # A failure from before attempts were counted is final history.
  (state / "recall-audit" / "2026-08-31.jsonl").write_text(json.dumps({
    "read_id": "lost", "at": "2026-08-31T00:00:00+00:00",
    "verdict_source": "writer_failed", "deep_revision": "b" * 40,
    "deep_selected": ["notes/answer.md"],
  }) + "\n")

  nights = [["fresh"], ["poison4"], ["fresh2"]]
  calls = []
  statuses = []
  def propose(_app, _path, _chats, audits, _providers, _deadline, **_kwargs):
    read_id = audits[0]["read_id"]
    calls[-1].append(read_id)
    if read_id.startswith("poison"):
      return memory_runner.ProposalOutcome(
        "degraded", None, None, None,
        [dict(failure)],
      )
    return memory_runner.ProposalOutcome("ok", {
      "updates": [], "deletes": [], "recall_guidance": None,
      "read_audits": [{"read_id": read_id, "outcome": "miss", "overreach": False,
                       "missed_nodes": ["notes/fresh-0.md"],
                       "overselected_nodes": [], "reason": "fact existed"}],
    }, "codex", "test", [])
  monkeypatch.setattr(memory_runner, "_proposal", propose)
  monkeypatch.setattr(memory_runner, "_consolidation_candidates", lambda *_args: [])
  monkeypatch.setattr(memory_runner, "_apply_validated_proposal",
                      lambda _path, value, **_kwargs: (value, [], [], graph))
  monkeypatch.setattr(memory_runner, "_pending_read_traces",
                      lambda: [trace(read_id) for read_id in nights[len(calls) - 1]])
  monkeypatch.setattr(memory_runner, "_deep_replays", lambda _commit, traces, _deadline: [
    replay(item["read_id"], sizes[item["read_id"]]) for item in traces
  ])
  monkeypatch.setattr(memory_runner, "_app_id", lambda: 57)
  monkeypatch.setattr(memory_runner, "APP_TOKEN", "scoped-token")
  monkeypatch.setattr(memory_runner, "_app_active", lambda _app: True)
  monkeypatch.setattr(memory_runner, "ready_pointer", lambda: {"commit": "c" * 40})
  monkeypatch.setattr(memory_runner, "start_staging", lambda _seed: ("run", tmp_path))
  monkeypatch.setattr(memory_runner, "discard_staging", lambda _path: None)
  monkeypatch.setattr(memory_runner, "_migrate_recall_stats", lambda: False)
  monkeypatch.setattr(memory_runner, "_migrate_source_records", lambda _path: [])
  monkeypatch.setattr(memory_runner, "build_graph", lambda *_a, **_k: graph)
  monkeypatch.setattr(memory_runner, "_reconcile_app_owned_docs", lambda *_a: ([], []))
  monkeypatch.setattr(memory_runner, "_collect_capture_intake",
                      lambda: memory_runner.CaptureIntake([]))
  monkeypatch.setattr(memory_runner, "_known_chat_sources", lambda _path: set())
  monkeypatch.setattr(memory_runner, "_archived_active_chat_ids", lambda _path: set())
  monkeypatch.setattr(memory_runner, "_collect_archived_source_lifecycle",
                      lambda *_a: ([], []))
  monkeypatch.setattr(memory_runner, "_anonymize_deleted_chat_sources", lambda *_a: [])
  monkeypatch.setattr(memory_runner, "_repair_orphans", lambda *_a: [])
  monkeypatch.setattr(memory_runner, "_record_run_status", statuses.append)
  monkeypatch.setattr(memory_runner, "_apply_recall_guidance", lambda *_a: {"status": "kept"})
  monkeypatch.setattr(memory_runner, "publish", lambda _path: {"commit": "c" * 40, "changed": True})
  monkeypatch.setattr(memory_runner, "refresh_profile", lambda **_kwargs: {})
  monkeypatch.setattr(memory_runner, "consume_captures", lambda *_a: None)
  monkeypatch.setattr(memory_runner, "_append_update_log", lambda *_a, **_k: None)
  monkeypatch.setattr(memory_runner, "_mark_consolidated_through_publication", lambda *_a, **_kw: None)

  calls.append([])
  assert asyncio.run(memory_runner.run()) == 0
  # Tonight's evidenced disagreement precedes the older retained backlog, and
  # the legacy failure is not re-queued.
  assert calls[0] == ["fresh", "poison1", "poison2", "poison3"]
  assert (statuses[-1]["writer_reviewed_read_audit_count"],
          statuses[-1]["deferred_read_audit_count"]) == (1, 3)
  calls.append([])
  assert asyncio.run(memory_runner.run()) == 2
  # Night two: the new read precedes retained failures, which run once until
  # the consecutive-failure stop. Only poison3 (never reached) and poison4
  # (one failure) are still deferred; poison1 and poison2 used their attempts.
  assert calls[1] == ["poison4", "poison1", "poison2"]
  assert statuses[-1]["deferred_read_audit_count"] == 2
  pending = memory_runner._unreviewed_read_audits()
  # poison1 and poison2 failed their second review, so they are final.
  assert {item["read_id"] for item in pending} == {"poison3", "poison4"}
  assert all(item["last_attempt_at"] and item["previous_review"]["failure"] for item in pending)
  calls.append([])
  assert asyncio.run(memory_runner.run()) == 0
  assert calls[2] == ["fresh2", "poison3", "poison4"]
  # Published: the reviewed read and both final failures defer nothing.
  assert (statuses[-1]["writer_reviewed_read_audit_count"],
          statuses[-1]["deferred_read_audit_count"]) == (1, 0)
  assert memory_runner._unreviewed_read_audits() == []
  rows = {row["read_id"]: row for row in memory_runner.latest_audit_rows(state)}
  assert {read_id: row["verdict_source"] for read_id, row in rows.items()} == {
    "poison1": "writer_failed", "poison2": "writer_failed",
    "poison3": "writer_failed", "poison4": "writer_failed",
    "fresh": "writer", "fresh2": "writer", "lost": "writer_failed",
  }
  assert all(rows[f"poison{index}"]["review_attempts"] == 2 for index in range(1, 5))
  stats = json.loads((state / "recall-stats.json").read_text())
  assert (stats["reads_judged"], stats["provisional_reads"]) == (2, 5)


def test_backlog_keeps_queued_legacy_reads_but_not_legacy_or_exhausted_failures(monkeypatch, tmp_path):
  state = tmp_path / "state"
  (state / "recall-audit").mkdir(parents=True)
  (state / "read-log").mkdir()
  monkeypatch.setattr(memory_runner, "STATE", state)
  rows = [
    # Written before attempts were counted: a failure is final history, but a
    # reading the base queue still held stays queued after the upgrade.
    {"read_id": "legacy-failed", "at": "2026-08-01T00:00:00+00:00",
     "verdict_source": "writer_failed"},
    {"read_id": "legacy-unreviewed", "at": "2026-08-02T00:00:00+00:00",
     "verdict_source": "deep_replay_unreviewed"},
    {"read_id": "unattempted", "at": "2026-08-15T00:00:00+00:00",
     "verdict_source": "deep_replay_unreviewed", "review_attempts": 0},
    {"read_id": "failed-once", "at": "2026-07-01T00:00:00+00:00",
     "verdict_source": "writer_failed", "review_attempts": 1,
     "last_attempt_at": "2026-10-01T00:00:00+00:00"},
    {"read_id": "exhausted", "at": "2026-07-02T00:00:00+00:00",
     "verdict_source": "writer_failed",
     "review_attempts": memory_runner._AUDIT_REVIEW_ATTEMPTS,
     "last_attempt_at": "2026-10-02T00:00:00+00:00"},
  ]
  for row in rows:
    row["deep_revision"] = "b" * 40
    row["deep_selected"] = ["notes/answer.md"]
    (state / "recall-audit" / f"{row['at'][:10]}.jsonl").write_text(json.dumps(row) + "\n")
    (state / "read-log" / f"{row['at'][:10]}.jsonl").write_text(json.dumps({
      "schema": 4, "read_id": row["read_id"], "at": row["at"],
      "question": "Relevant fact?", "commit": "a" * 40, "files": [],
    }) + "\n")
  recovered = memory_runner._unreviewed_read_audits()
  assert [audit["read_id"] for audit in memory_runner._review_order([], recovered)] == [
    "legacy-unreviewed", "unattempted", "failed-once",
  ]
  assert {audit["read_id"]: audit["review_attempts"] for audit in recovered}[
    "legacy-unreviewed"
  ] == 0


def test_failure_detail_is_kept_for_the_next_writer(monkeypatch, tmp_path):
  monkeypatch.setattr(memory_runner, "_consolidation_candidates", lambda _path, _usage=None: [])
  monkeypatch.setattr(memory_runner, "_proposal", lambda *_a, **_k: memory_runner.ProposalOutcome(
    "degraded", None, None, None,
    [{"provider": "codex", "failure_code": "invalid_output", "failure_detail": "unclosed brace"}],
  ))
  result = memory_runner._consolidate_batches(
    57, tmp_path, {"nodes": [], "edges": [], "problems": []}, [], [{"read_id": "a"}],
    memory_runner.ProviderPool([]),
  )
  [failed] = result.failed_audits
  assert failed["review_failure"]["attempts"] == [
    {"provider": "codex", "failure_code": "invalid_output", "failure_detail": "unclosed brace"},
  ]


@pytest.mark.parametrize("attempts", [
  [],  # no provider configured
  [{"provider": "codex", "skipped_reason": "provider_unavailable"},
   {"provider": "claude", "skipped_reason": "provider_unavailable"}],
  [{"provider": "codex", "skipped_reason": "provider_unavailable"},
   {"provider": "claude", "failure_code": "work_window_elapsed"}],
  # out of quota, logged out, missing CLI: the provider is disabled for the run
  [{"provider": "codex", "failure_code": "usage_limit", "disabled_for_run": True},
   {"provider": "claude", "failure_code": "authentication", "disabled_for_run": True}],
])
def test_audits_no_model_ran_on_stay_queued(monkeypatch, tmp_path, attempts):
  graph = {"nodes": [], "edges": [], "problems": []}
  monkeypatch.setattr(memory_runner, "_consolidation_candidates", lambda *_args: [])
  monkeypatch.setattr(memory_runner, "_proposal", lambda *_a, **_k: (
    memory_runner.ProposalOutcome("degraded", None, None, None, list(attempts))
  ))
  result = memory_runner._consolidate_batches(
    57, tmp_path, graph, [], [{"read_id": read_id} for read_id in ("a", "b", "c", "d")],
    memory_runner.ProviderPool([]),
  )
  assert result.failed_audits == []
  assert result.accepted_audits == []


def test_attempted_failures_are_reported_for_durable_retry_evidence(monkeypatch, tmp_path):
  graph = {"nodes": [], "edges": [], "problems": []}
  monkeypatch.setattr(memory_runner, "_consolidation_candidates", lambda *_args: [])
  failures = {
    "unparseable": [{"provider": "codex", "failure_code": "invalid_output"}],
    "crashed": [{"provider": "codex", "failure_code": "process_exit_1"},
                {"provider": "claude", "failure_code": "work_window_elapsed"}],
  }

  def propose(_app, _path, _chats, audits, *_a, **_k):
    if audits[0]["read_id"] in failures:
      return memory_runner.ProposalOutcome(
        "degraded", None, None, None, failures[audits[0]["read_id"]],
      )
    return memory_runner.ProposalOutcome("ok", {
      "updates": [], "deletes": [], "read_audits": [{"read_id": audits[0]["read_id"]}],
    }, "codex", "test", [{"provider": "codex"}])

  def apply(_path, _value, **_kwargs):
    raise memory_runner.ProposalValidationError("topology_regression", "demoted")

  monkeypatch.setattr(memory_runner, "_proposal", propose)
  monkeypatch.setattr(memory_runner, "_apply_validated_proposal", apply)
  result = memory_runner._consolidate_batches(
    57, tmp_path, graph, [],
    [{"read_id": read_id} for read_id in ("unparseable", "regression", "crashed")],
    memory_runner.ProviderPool([]),
  )
  assert [audit["read_id"] for audit in result.failed_audits] == [
    "unparseable", "regression", "crashed",
  ]


def test_unreviewed_backlog_keeps_the_newest_reads_and_loads_only_selected_bodies(monkeypatch, tmp_path):
  state = tmp_path / "app-state"
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")
  revisions = []
  monkeypatch.setattr(memory_runner, "read_revision_file",
                      lambda commit, path: revisions.append(path) or f"{path}@{commit}")
  limit = memory_runner._AUDIT_BACKLOG_LIMIT
  days = [f"2026-09-{day:02d}" for day in range(1, limit + 3)]
  traces = [
    {"schema": 4, "read_id": f"read-{day}", "at": f"{day}T00:00:00+00:00",
     "question": "Relevant fact?", "commit": "a" * 40, "files": []}
    for day in days
  ]
  (state / "read-log").mkdir(parents=True)
  for trace in traces:
    (state / "read-log" / f"{trace['at'][:10]}.jsonl").write_text(json.dumps(trace) + "\n")
  audits = memory_runner._audit_reads("b" * 40, traces, [
    {"read_id": trace["read_id"], "selected": [f"notes/{trace['read_id']}.md"],
     "reason": "fact"} for trace in traces
  ])
  memory_runner._record_recall_audits("run-1", audits, {"read_audits": [
    *map(memory_runner._unreviewed_verdict, audits),
  ]}, {"nodes": [], "edges": []})
  revisions.clear()
  # The two oldest readings age out of the queue (they stay provisional), and
  # their read-log days are not re-read.
  logs = []
  read_jsonl = memory_runner.read_jsonl
  monkeypatch.setattr(memory_runner, "read_jsonl",
                      lambda path: logs.append(path.name) or read_jsonl(path))
  recovered = memory_runner._unreviewed_read_audits()
  assert logs == [f"{day}.jsonl" for day in days[2:]]
  assert [item["read_id"] for item in recovered] == [f"read-{day}" for day in days[2:]]
  assert revisions == []
  selected = memory_runner._hydrate_audit(recovered[0])
  assert revisions == [f"notes/read-{days[2]}.md"]
  assert selected["deep"]["missed_nodes"][0]["content"].endswith("@" + "b" * 40)


def test_log_scanners_skip_a_torn_multibyte_line(monkeypatch, tmp_path):
  state = tmp_path / "app-state"
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")
  monkeypatch.setattr(memory_runner, "read_revision_file",
                      lambda commit, path: f"{path}@{commit}")
  trace = {"schema": 4, "read_id": "pending", "at": "2026-09-01T00:00:00+00:00",
           "question": "Café fact?", "commit": "a" * 40, "files": []}
  audit = memory_runner._audit_reads("b" * 40, [trace], [{
    "read_id": "pending", "selected": ["notes/answer.md"], "reason": "fact",
  }])[0]
  memory_runner._record_recall_audits("run-1", [audit], {"read_audits": [
    memory_runner._unreviewed_verdict(audit),
  ]}, {"nodes": [], "edges": []})
  # An append cut off inside a multibyte character is not valid UTF-8.
  torn = json.dumps({"read_id": "torn", "reason": "naïve"}, ensure_ascii=False)
  torn = torn.encode("utf-8")[:torn.index("ï") + 1] + b"\n"
  read_log = state / "read-log" / "2026-09-01.jsonl"
  read_log.parent.mkdir(parents=True)
  read_log.write_bytes(torn + (json.dumps(trace, ensure_ascii=False) + "\n").encode())
  audit_log = next((state / "recall-audit").glob("*.jsonl"))
  audit_log.write_bytes(audit_log.read_bytes() + torn)

  assert [item["read_id"] for item in memory_runner._unreviewed_read_audits()] == ["pending"]
  stats = memory_runner._recall_stats_from_log({})
  assert (stats["reads_audited"], stats["provisional_reads"]) == (1, 1)


def test_updated_note_text_preserves_updates_from_every_batch():
  proposals = [
    {
      "updates": [
        {"path": "notes/first.md", "content": "first source"},
        {"path": "mocs/topic.md", "content": "not a note"},
      ],
    },
    {
      "updates": [
        {"path": "notes/second.md", "content": "second source"},
      ],
    },
  ]

  assert memory_runner._updated_note_text(proposals) == [
    "first source", "second source",
  ]


def test_writer_self_review_is_required_and_normalized():
  proposal = {
    "updates": [], "deletes": [], "followups": [], "read_audits": [],
  }
  with pytest.raises(memory_runner.ProposalValidationError) as raised:
    memory_runner._normalize_proposal(
      proposal, allowed_chat_ids=set(), source_handles={},
    )
  assert raised.value.code == "invalid_self_review"

  proposal["self_review"] = {
    "hardest_decision": "  Pick   the durable route. ",
    "possibly_missed": " none ",
    "prompt_change": " none ",
    "next_experiment": " Try   a clearer route; expect fewer misses. ",
  }
  normalized = memory_runner._normalize_proposal(
    proposal, allowed_chat_ids=set(), source_handles={},
  )
  assert normalized["self_review"] == {
    "hardest_decision": "Pick the durable route.",
    "possibly_missed": "none",
    "prompt_change": "none",
    "next_experiment": "Try a clearer route; expect fewer misses.",
  }


def test_terminal_provider_failure_is_skipped_for_later_proposal_batches(
  monkeypatch, tmp_path,
):
  calls = []
  providers = memory_runner.ProviderPool([
    {"provider": "claude", "model": "claude-test", "effort": None},
    {"provider": "codex", "model": "gpt-test", "effort": None},
  ])
  proposal = {
    "updates": [],
    "deletes": [],
    "summary": "No durable changes.",
    "followups": [],
    "read_audits": [],
    "self_review": _self_review(),
  }
  monkeypatch.setattr(memory_runner, "_proposal_prompt", lambda *_args, **_kwargs: "prompt")
  monkeypatch.setattr(memory_runner, "_known_chat_sources", lambda _path: set())
  def text(provider, _prompt, **_kwargs):
    calls.append(provider)
    if provider == "claude":
      return TextResult(
        None,
        memory_runner.ProviderFailure("usage_limit", True, "provider"),
      )
    return TextResult(json.dumps(proposal))

  monkeypatch.setattr(memory_runner, "run_text", text)

  first = memory_runner._proposal(57, tmp_path, [], [], providers)
  second = memory_runner._proposal(57, tmp_path, [], [], providers)

  assert first.status == second.status == "ok"
  assert calls == ["claude", "codex", "codex"]
  assert second.attempted_agents[0]["skipped_reason"] == "usage_limit"


def test_transient_provider_failure_is_retried_on_the_next_batch(
  monkeypatch, tmp_path,
):
  calls = []
  providers = memory_runner.ProviderPool([
    {"provider": "claude", "model": "claude-test", "effort": None},
    {"provider": "codex", "model": "gpt-test", "effort": None},
  ])
  proposal = {
    "updates": [], "deletes": [], "summary": "No durable changes.",
    "followups": [], "read_audits": [],
    "self_review": _self_review(),
  }
  monkeypatch.setattr(memory_runner, "_proposal_prompt", lambda *_args, **_kwargs: "prompt")
  monkeypatch.setattr(memory_runner, "_known_chat_sources", lambda _path: set())
  def text(provider, _prompt, **_kwargs):
    calls.append(provider)
    if provider == "claude":
      return TextResult(None, memory_runner.ProviderFailure("timeout"))
    return TextResult(json.dumps(proposal))

  monkeypatch.setattr(memory_runner, "run_text", text)

  memory_runner._proposal(57, tmp_path, [], [], providers)
  memory_runner._proposal(57, tmp_path, [], [], providers)

  assert calls == ["claude", "codex", "claude", "codex"]


def test_timeout_cut_short_by_the_work_window_is_not_the_items_fault(
  monkeypatch, tmp_path,
):
  providers = memory_runner.ProviderPool([
    {"provider": "codex", "model": "gpt-test", "effort": None},
  ])
  timeouts = []
  monkeypatch.setattr(memory_runner, "_proposal_prompt", lambda *_args, **_kwargs: "prompt")
  monkeypatch.setattr(memory_runner, "_known_chat_sources", lambda _path: set())
  def text(_provider, _prompt, *, timeout, **_kwargs):
    timeouts.append(timeout)
    return TextResult(None, memory_runner.ProviderFailure("timeout"))

  monkeypatch.setattr(memory_runner, "run_text", text)

  short = memory_runner._proposal(
    57, tmp_path, [], [], providers, memory_runner.time.monotonic() + 30,
  )
  full = memory_runner._proposal(57, tmp_path, [], [], providers)

  assert timeouts[0] < memory_runner.TIMEOUT == timeouts[1]
  assert short.attempted_agents[0]["failure_code"] == "work_window_elapsed"
  assert not memory_runner._model_ran(short.attempted_agents)
  assert full.attempted_agents[0]["failure_code"] == "timeout"
  assert memory_runner._model_ran(full.attempted_agents)


def test_batch_coordinator_combines_terminal_fallback_and_topology_rollback(
  monkeypatch, tmp_path,
):
  chats = [
    {"id": f"chat-{index}", "captures": [{"id": f"chat-{index}"}]}
    for index in range(5)
  ]
  providers = memory_runner.ProviderPool([
    {"provider": "claude", "model": "claude-test", "effort": None},
    {"provider": "codex", "model": "gpt-test", "effort": None},
  ])
  calls = []
  apply_count = 0
  graph = {"nodes": [], "edges": [], "problems": []}
  proposal = {
    "updates": [], "deletes": [], "summary": "Processed a batch.",
    "followups": [], "read_audits": [],
    "self_review": _self_review(),
  }
  monkeypatch.setattr(memory_runner, "_proposal_prompt", lambda *_args, **_kwargs: "prompt")
  monkeypatch.setattr(memory_runner, "_known_chat_sources", lambda _path: set())
  monkeypatch.setattr(
    memory_runner,
    "_proposal_batch",
    lambda remaining: remaining[:2],
  )
  def text(provider, _prompt, **_kwargs):
    calls.append(provider)
    if provider == "claude":
      return TextResult(
        None,
        memory_runner.ProviderFailure("usage_limit", True, "provider"),
      )
    return TextResult(json.dumps(proposal))

  monkeypatch.setattr(memory_runner, "run_text", text)

  def apply(_staging, value, **_kwargs):
    nonlocal apply_count
    apply_count += 1
    if apply_count == 3:
      raise memory_runner.ProposalValidationError(
        "topology_regression", "specific routing would regress",
      )
    return value, [], [], graph

  monkeypatch.setattr(memory_runner, "_apply_validated_proposal", apply)

  result = memory_runner._consolidate_batches(
    57, tmp_path, graph, chats, [], providers,
  )

  assert calls == ["claude", "codex", "codex", "codex"]
  assert [chat["id"] for chat in result.accepted_chats] == [
    "chat-0", "chat-1", "chat-2", "chat-3",
  ]
  assert [chat["id"] for chat in result.remaining_chats] == ["chat-4"]
  assert len(result.proposals) == 2
  assert result.deferred_reason == "topology_regression"
  assert result.deferred_attempts[-1]["rejection_code"] == "topology_regression"


@pytest.mark.parametrize(
  ("message", "code", "scope"),
  [
    ("Monthly usage limit reached", "usage_limit", "provider"),
    ("You've hit your session limit · resets 9pm (UTC)", "usage_limit", "provider"),
    ("Authentication failed: please login", "authentication", "provider"),
    ("Unknown model claude-future", "model_unavailable", "choice"),
  ],
)
def test_terminal_provider_errors_have_typed_scope(message, code, scope):
  failure = classify_process_failure(1, stderr=message)

  assert failure.code == code
  assert failure.terminal is True
  assert failure.scope == scope


def test_rate_limit_is_not_cached_as_a_terminal_failure():
  failure = classify_process_failure(
    1, stderr="Temporary rate limit; retry later",
  )

  assert failure.code == "process_exit_1"
  assert failure.terminal is False
  assert failure.detail == "Temporary rate limit; retry later"


def test_provider_summary_keeps_failures_skips_and_successes_from_all_batches():
  outcomes = [
    memory_runner.ProposalOutcome(
      "ok", {}, "codex", "gpt-test", [
        {
          "provider": "claude", "model": "opus", "supported": True,
          "failure_code": "usage_limit", "disabled_for_run": True,
        },
        {
          "provider": "codex", "model": "gpt-test", "supported": True,
          "outcome": "accepted",
        },
      ],
    ),
    memory_runner.ProposalOutcome(
      "ok", {}, "codex", "gpt-test", [
        {
          "provider": "claude", "model": "opus", "supported": True,
          "skipped_reason": "usage_limit",
        },
        {
          "provider": "codex", "model": "gpt-test", "supported": True,
          "outcome": "accepted",
        },
      ],
    ),
  ]

  summary = {
    (item["provider"], item["model"]): item
    for item in memory_runner._provider_summary(outcomes)
  }

  assert summary[("claude", "opus")]["failures"] == {"usage_limit": 1}
  assert summary[("claude", "opus")]["skips"] == {"usage_limit": 1}
  assert summary[("claude", "opus")]["invoked"] == 1
  assert summary[("codex", "gpt-test")]["accepted"] == 2
  assert summary[("codex", "gpt-test")]["invoked"] == 2


def test_model_work_receipt_aggregates_batches_without_inventing_missing_cost():
  calls = [
    {"batch": 1, "item_outcome": "accepted", "attempt": {
      "provider": "claude", "model": "opus", "outcome": "accepted",
      "usage_receipt": {
        "input_chars": 1000, "output_chars": 200,
        "usage": {"input_tokens": 300, "output_tokens": 40},
        "cost_usd": 0.8,
      },
    }},
    {"batch": 2, "item_outcome": "accepted", "attempt": {
      "provider": "codex", "model": "gpt", "outcome": "accepted",
      "usage_receipt": {
        "input_chars": 900, "output_chars": 150,
        "usage": {"input_tokens": 250, "output_tokens": 30},
        "cost_usd": None,
      },
    }},
  ]

  receipt = memory_runner._model_work_receipt(calls)

  assert receipt["attempt_count"] == 2
  assert receipt["usage_reported_attempts"] == 2
  assert receipt["cost_reported_attempts"] == 1
  assert receipt["reported_cost_usd"] == 0.8
  assert receipt["input_chars"] == 1900
  assert receipt["output_chars"] == 350
  assert receipt["token_usage"] == {
    "input_tokens": 550, "output_tokens": 70,
  }
  assert [item["batch"] for item in receipt["attempts"]] == [1, 2]


def test_model_work_receipt_keeps_fully_unreported_cost_unknown():
  receipt = memory_runner._aggregate_model_work([{
    "provider": "codex",
    "receipt": {
      "input_chars": 100,
      "output_chars": 20,
      "usage": {"input_tokens": 30},
      "cost_usd": None,
    },
  }])

  assert receipt["cost_reported_attempts"] == 0
  assert receipt["reported_cost_usd"] is None


def test_recall_model_work_uses_original_live_recall_receipts():
  receipt = memory_runner._recall_model_work([{
    "read_id": "read-1",
    "traversal": {"decisions": [{"attempts": [{
      "provider": "claude", "outcome": "ok",
      "usage_receipt": {
        "input_chars": 300, "output_chars": 60,
        "usage": {"input_tokens": 90, "output_tokens": 12},
        "cost_usd": 0.2,
      },
    }]}]},
  }, {"read_id": "read-2", "traversal": {"decisions": []}}])

  assert receipt["attempt_count"] == 1
  assert receipt["reported_cost_usd"] == 0.2
  assert receipt["token_usage"] == {
    "input_tokens": 90, "output_tokens": 12,
  }
  assert receipt["attempts"][0]["read_id"] == "read-1"


def test_rejected_batch_restores_files_and_derived_graph(monkeypatch, tmp_path):
  mocs = tmp_path / "mocs"
  mocs.mkdir()
  topic = mocs / "topic.md"
  original = "# Topic\n\n- [[kept-note]]\n"
  topic.write_text(original)
  baseline = {
    "nodes": [
      {"id": "index"},
      {"id": "topic"},
      {"id": "kept-note"},
    ],
    "edges": [
      {"source": "index", "target": "topic"},
      {"source": "topic", "target": "kept-note"},
    ],
    "problems": [],
  }
  regressed = {
    **baseline,
    "edges": [{"source": "index", "target": "topic"}],
  }
  builds = [regressed, baseline]
  monkeypatch.setattr(
    memory_runner,
    "build_graph",
    lambda *_args, **_kwargs: builds.pop(0),
  )
  proposal = {
    "updates": [{"path": "mocs/topic.md", "content": "# Topic\n"}],
    "deletes": [],
    "followups": [],
    "self_review": _self_review(),
  }

  with pytest.raises(memory_runner.ProposalValidationError) as raised:
    memory_runner._apply_validated_proposal(
      tmp_path,
      proposal,
      baseline=baseline,
    )

  assert raised.value.code == "topology_regression"
  assert topic.read_text() == original
  assert builds == []


def test_structurally_invalid_batch_restores_files_and_derived_graph(
  monkeypatch, tmp_path,
):
  mocs = tmp_path / "mocs"
  mocs.mkdir()
  topic = mocs / "topic.md"
  original = "# Topic\n"
  topic.write_text(original)
  baseline = {
    "nodes": [{"id": "index"}, {"id": "topic"}],
    "edges": [{"source": "index", "target": "topic"}],
    "problems": [],
  }
  invalid = {
    "nodes": baseline["nodes"],
    "edges": baseline["edges"],
    "problems": [{
      "kind": "dangling_link", "source": "topic", "target": "missing",
      "severity": "error",
    }],
  }
  builds = [invalid, baseline]
  monkeypatch.setattr(
    memory_runner,
    "build_graph",
    lambda *_args, **_kwargs: builds.pop(0),
  )
  proposal = {
    "updates": [{
      "path": "mocs/topic.md", "content": "# Topic\n\n- [[missing]]\n",
    }],
    "deletes": [],
    "followups": [],
    "self_review": _self_review(),
  }

  with pytest.raises(memory_runner.ProposalValidationError) as raised:
    memory_runner._apply_validated_proposal(
      tmp_path,
      proposal,
      baseline=baseline,
    )

  assert raised.value.code == "invalid_graph"
  assert topic.read_text() == original
  assert builds == []


def test_run_reaches_consolidation_with_each_recall_as_one_work_item(
  monkeypatch, tmp_path,
):
  traces = [{"read_id": str(index)} for index in range(30)]
  audited = []
  statuses = []
  graph = {"nodes": [], "edges": [], "problems": []}

  monkeypatch.setattr(memory_runner, "_app_id", lambda: 57)
  monkeypatch.setattr(memory_runner, "APP_TOKEN", "scoped-token")
  monkeypatch.setattr(
    memory_runner, "_SOURCE_ARCHIVE_KEY", tmp_path / "source-key.json",
  )
  monkeypatch.setattr(memory_runner, "_app_active", lambda _app_id: True)
  monkeypatch.setattr(
    memory_runner, "ready_pointer", lambda: {"commit": "ready"},
  )
  monkeypatch.setattr(
    memory_runner, "start_staging", lambda _seed: ("run-1", tmp_path),
  )
  monkeypatch.setattr(memory_runner, "discard_staging", lambda _path: None)
  monkeypatch.setattr(memory_runner, "build_graph", lambda *_args, **_kwargs: graph)
  monkeypatch.setattr(
    memory_runner, "_reconcile_app_owned_docs", lambda *_args: ([], []),
  )
  monkeypatch.setattr(
    memory_runner, "_collect_capture_intake", lambda: memory_runner.CaptureIntake([]),
  )
  monkeypatch.setattr(memory_runner, "_pending_read_traces", lambda: traces)
  monkeypatch.setattr(memory_runner, "_unreviewed_read_audits", lambda: [])

  def audit(_commit, selected, _replays):
    audited.extend(selected)
    # Every read disagrees with its deep replay, so each reaches the writer.
    return [
      {**trace, "live": {"selected": []}, "deep": {"missed": ["notes/x.md"]}}
      for trace in selected
    ]

  monkeypatch.setattr(memory_runner, "_deep_replays", lambda *_args: [])

  monkeypatch.setattr(memory_runner, "_audit_reads", audit)
  monkeypatch.setattr(
    memory_runner,
    "_proposal",
    lambda _app_id, _staging, _chats, audits, _providers, _deadline, **_kwargs: memory_runner.ProposalOutcome(
      "ok",
      {
        "updates": [],
        "deletes": [],
        "summary": f"Audited {len(audits)} reads.",
        "followups": [],
        "read_audits": [],
        "self_review": _self_review(),
      },
      "codex",
      "gpt-test",
      [],
    ),
  )
  monkeypatch.setattr(memory_runner, "_known_chat_sources", lambda _path: set())
  monkeypatch.setattr(memory_runner, "_repair_orphans", lambda *_args: [])
  monkeypatch.setattr(
    memory_runner,
    "publish",
    lambda _staging: {"commit": "next", "changed": True},
  )
  monkeypatch.setattr(memory_runner, "consume_captures", lambda _ids: None)
  monkeypatch.setattr(
    memory_runner, "_record_run_status", lambda status: statuses.append(status),
  )
  monkeypatch.setattr(memory_runner, "_append_update_log", lambda *_args, **_kwargs: None)
  monkeypatch.setattr(
    memory_runner,
    "_record_recall_audits",
    lambda *_args, **_kwargs: None,
  )

  assert asyncio.run(memory_runner.run()) == 0
  assert audited == traces
  assert statuses[-1]["read_audit_count"] == 30
  assert statuses[-1]["deferred_read_audit_count"] == 0
  assert statuses[-1]["audit_proposal_batch_count"] == 30
  assert statuses[-1]["chat_proposal_batch_count"] == 0


def test_run_consolidates_focused_chat_items_before_one_publish(
  monkeypatch, tmp_path,
):
  chats = [
    {"id": f"chat-{index}", "captures": [{"id": f"chat-{index}"}]}
    for index in range(5)
  ]
  proposed_batches = []
  acknowledged = []
  published = []
  statuses = []
  graph = {"nodes": [], "edges": [], "problems": []}

  def acknowledge(capture_ids):
    acknowledged.extend(sorted(capture_ids))

  monkeypatch.setattr(memory_runner, "_app_id", lambda: 57)
  monkeypatch.setattr(memory_runner, "APP_TOKEN", "scoped-token")
  monkeypatch.setattr(
    memory_runner, "_SOURCE_ARCHIVE_KEY", tmp_path / "source-key.json",
  )
  monkeypatch.setattr(memory_runner, "_app_active", lambda _app_id: True)
  monkeypatch.setattr(
    memory_runner, "ready_pointer", lambda: {"commit": "ready"},
  )
  monkeypatch.setattr(
    memory_runner, "start_staging", lambda _seed: ("run-1", tmp_path),
  )
  monkeypatch.setattr(memory_runner, "discard_staging", lambda _path: None)
  monkeypatch.setattr(memory_runner, "build_graph", lambda *_args, **_kwargs: graph)
  monkeypatch.setattr(
    memory_runner, "_reconcile_app_owned_docs", lambda *_args: ([], []),
  )
  monkeypatch.setattr(
    memory_runner,
    "_collect_capture_intake",
    lambda: memory_runner.CaptureIntake(chats),
  )
  monkeypatch.setattr(memory_runner, "_pending_read_traces", lambda: [])
  monkeypatch.setattr(memory_runner, "_unreviewed_read_audits", lambda: [])
  monkeypatch.setattr(memory_runner, "_audit_reads", lambda *_args: [])
  def propose(_app_id, _staging, batch, _audits, _providers, _deadline, **_kwargs):
    proposed_batches.append([chat["id"] for chat in batch])
    return memory_runner.ProposalOutcome(
      "ok",
      {
        "updates": [],
        "deletes": [],
        "summary": f"Processed {len(batch)} chats.",
        "followups": [],
        "read_audits": [],
        "self_review": _self_review(),
      },
      "codex",
      "gpt-test",
      [],
    )

  monkeypatch.setattr(memory_runner, "_proposal", propose)
  monkeypatch.setattr(memory_runner, "_known_chat_sources", lambda _path: set())
  monkeypatch.setattr(memory_runner, "_repair_orphans", lambda *_args: [])
  monkeypatch.setattr(
    memory_runner,
    "publish",
    lambda _staging: (
      published.append("publish") or {"commit": "next", "changed": True}
    ),
  )
  monkeypatch.setattr(memory_runner, "consume_captures", acknowledge)
  monkeypatch.setattr(
    memory_runner, "_record_run_status", lambda status: statuses.append(status),
  )
  monkeypatch.setattr(memory_runner, "_append_update_log", lambda *_args, **_kwargs: None)
  monkeypatch.setattr(
    memory_runner,
    "_record_recall_audits",
    lambda *_args, **_kwargs: None,
  )

  assert asyncio.run(memory_runner.run()) == 0
  assert proposed_batches == [
    ["chat-0"], ["chat-1"], ["chat-2"], ["chat-3"], ["chat-4"],
  ]
  assert published == ["publish"]
  assert acknowledged == [chat["id"] for chat in chats]
  assert statuses[-1]["status"] == "published"
  assert statuses[-1]["source_chat_count"] == 5
  assert statuses[-1]["proposal_batch_count"] == 5
  assert statuses[-1]["deferred_chat_count"] == 0


@pytest.mark.parametrize("rejection_code", ["topology_regression", "invalid_graph"])
def test_run_publishes_accepted_batches_and_defers_structural_rejection(
  monkeypatch, tmp_path, rejection_code,
):
  chats = [
    {"id": f"chat-{index}", "captures": [{"id": f"chat-{index}"}]}
    for index in range(3)
  ]
  acknowledged = []
  statuses = []
  graph = {"nodes": [], "edges": [], "problems": []}
  apply_count = 0

  def acknowledge(capture_ids):
    acknowledged.extend(sorted(capture_ids))

  monkeypatch.setattr(memory_runner, "_app_id", lambda: 57)
  monkeypatch.setattr(memory_runner, "APP_TOKEN", "scoped-token")
  monkeypatch.setattr(
    memory_runner, "_SOURCE_ARCHIVE_KEY", tmp_path / "source-key.json",
  )
  monkeypatch.setattr(memory_runner, "_app_active", lambda _app_id: True)
  monkeypatch.setattr(
    memory_runner, "ready_pointer", lambda: {"commit": "ready"},
  )
  monkeypatch.setattr(
    memory_runner, "start_staging", lambda _seed: ("run-1", tmp_path),
  )
  monkeypatch.setattr(memory_runner, "discard_staging", lambda _path: None)
  monkeypatch.setattr(memory_runner, "build_graph", lambda *_args, **_kwargs: graph)
  monkeypatch.setattr(
    memory_runner, "_reconcile_app_owned_docs", lambda *_args: ([], []),
  )
  monkeypatch.setattr(
    memory_runner,
    "_collect_capture_intake",
    lambda: memory_runner.CaptureIntake(chats),
  )
  monkeypatch.setattr(memory_runner, "_pending_read_traces", lambda: [])
  monkeypatch.setattr(memory_runner, "_unreviewed_read_audits", lambda: [])
  monkeypatch.setattr(memory_runner, "_audit_reads", lambda *_args: [])
  monkeypatch.setattr(
    memory_runner,
    "_proposal_batch",
    lambda remaining: remaining[:2],
  )
  monkeypatch.setattr(
    memory_runner,
    "_proposal",
    lambda *_args, **_kwargs: memory_runner.ProposalOutcome(
      "ok",
      {
        "updates": [],
        "deletes": [],
        "summary": "Processed a batch.",
        "followups": [],
        "read_audits": [],
      },
      "codex",
      "gpt-test",
      [{"provider": "codex", "model": "gpt-test", "supported": True}],
    ),
  )

  def apply(proposal, *_args, **_kwargs):
    nonlocal apply_count
    apply_count += 1
    if apply_count == 2:
      raise memory_runner.ProposalValidationError(
        rejection_code, "candidate graph is not publishable",
      )
    return proposal, [], [], graph

  monkeypatch.setattr(
    memory_runner,
    "_apply_validated_proposal",
    lambda _staging, proposal, **kwargs: apply(proposal, **kwargs),
  )
  monkeypatch.setattr(memory_runner, "_known_chat_sources", lambda _path: set())
  monkeypatch.setattr(memory_runner, "_repair_orphans", lambda *_args: [])
  monkeypatch.setattr(
    memory_runner,
    "publish",
    lambda _staging: {"commit": "next", "changed": True},
  )
  monkeypatch.setattr(memory_runner, "consume_captures", acknowledge)
  monkeypatch.setattr(
    memory_runner, "_record_run_status", lambda status: statuses.append(status),
  )
  monkeypatch.setattr(memory_runner, "_append_update_log", lambda *_args, **_kwargs: None)
  monkeypatch.setattr(
    memory_runner,
    "_record_recall_audits",
    lambda *_args, **_kwargs: None,
  )

  assert asyncio.run(memory_runner.run()) == 0
  assert acknowledged == ["chat-0", "chat-1"]
  assert statuses[-1]["status"] == "published"
  assert statuses[-1]["source_chat_count"] == 2
  assert statuses[-1]["deferred_chat_count"] == 1
  assert statuses[-1]["deferred_reason"] == rejection_code
  assert statuses[-1]["deferred_attempted_agents"][-1][
    "rejection_code"
  ] == rejection_code


def test_nightly_prompt_requires_learn_recall_repair_and_prune(tmp_path):
  (tmp_path / "graph.json").write_text(json.dumps({
    "nodes": [], "problems": [],
  }))
  audit = {
    "read_id": "read-1",
    "question": "What matters?",
    "live": {
      "selected": [],
      "frontier_at_stop": [{
        "from": "index", "nodes": [{"id": "answer"}],
      }],
    },
  }
  prompt = memory_runner._proposal_prompt(tmp_path, [], [audit])
  assert "Learn." in prompt
  assert "Review EVERY `read_audits` entry" in prompt
  assert "repair the shortest useful route" in prompt
  assert "stale, superseded, or obsolete" in prompt
  assert "make future recall more useful" in prompt
  assert "`next_experiment`" in prompt
  assert "deep replay disagreed" in prompt
  assert "The reference is evidence, not truth" in prompt
  assert "coach the live selector" in prompt.lower()
  assert '"recall_guidance"' in prompt
  assert '"read_id": "read-1"' in prompt


def test_recall_guidance_is_bounded_to_supplied_audit_evidence():
  audits = [{"read_id": "one"}, {"read_id": "two"}]
  proposal = {
    "read_audits": [
      {
        "read_id": read_id,
        "outcome": "ok",
        "overreach": False,
        "missed_nodes": [],
        "overselected_nodes": [],
        "reason": "Sufficient.",
      }
      for read_id in ("one", "two")
    ],
    "recall_guidance": {
      "action": "replace",
      "instruction": "Exclude generic process notes unless they alter the task.",
      "reason": "Both reads included adjacent process guidance.",
      "evidence_read_ids": ["one", "two"],
    },
  }

  normalized = memory_runner._normalize_audit_verdicts(proposal, audits)

  assert normalized["recall_guidance"]["action"] == "replace"
  proposal["recall_guidance"]["evidence_read_ids"] = ["invented"]
  with pytest.raises(memory_runner.ProposalValidationError) as raised:
    memory_runner._normalize_audit_verdicts(proposal, audits)
  assert raised.value.code == "invalid_recall_guidance"


def test_accepted_recall_guidance_applies_replace_keep_and_clear(monkeypatch):
  stored = []
  monkeypatch.setattr(memory_runner, "load_recall_guidance", lambda: (
    stored[-1] if stored else None
  ))
  monkeypatch.setattr(memory_runner, "write_recall_guidance", stored.append)
  review = {
    "action": "replace",
    "instruction": "Exclude generic process notes unless they alter the task.",
    "reason": "Observed overreach.",
    "evidence_read_ids": ["one"],
  }

  replaced = memory_runner._apply_recall_guidance("run-1", review)
  kept = memory_runner._apply_recall_guidance("run-2", {"action": "keep"})
  cleared = memory_runner._apply_recall_guidance("run-3", {
    "action": "clear", "reason": "Guidance became stale.",
    "evidence_read_ids": ["two"],
  })

  assert replaced["status"] == "replaced"
  assert kept["status"] == "kept"
  assert kept["instruction"] == review["instruction"]
  assert cleared["status"] == "cleared"
  assert stored[-1]["instruction"] == ""


def test_audit_verdicts_must_cover_each_replayed_read_exactly_once():
  audits = [{"read_id": "one"}, {"read_id": "two"}]
  proposal = {
    "read_audits": [
      {
        "read_id": "one",
        "outcome": "ok",
        "overreach": False,
        "missed_nodes": [],
        "overselected_nodes": [],
        "reason": "Live recall was sufficient.",
      },
    ],
  }
  with pytest.raises(memory_runner.ProposalValidationError) as raised:
    memory_runner._normalize_audit_verdicts(proposal, audits)
  assert raised.value.code == "incomplete_read_audits"


def test_read_cursor_advances_only_through_recorded_success(monkeypatch, tmp_path):
  state = tmp_path / "app-state"
  log = state / "read-log" / "2026-07-28.jsonl"
  log.parent.mkdir(parents=True)
  records = [
    {
      "schema": 3,
      "read_id": "old",
      "at": "2026-07-28T00:00:00+00:00",
      "question": "old question",
    },
    {
      "schema": 3,
      "read_id": "new",
      "at": "2026-07-28T01:00:00+00:00",
      "question": "new question",
    },
  ]
  log.write_text("\n".join(json.dumps(item) for item in records) + "\n")
  stats_path = state / "recall-stats.json"
  stats_path.write_text(json.dumps({
    "last_audited_at": "2026-07-28T00:30:00+00:00",
  }))
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", stats_path)

  assert [item["read_id"] for item in memory_runner._pending_read_traces()] == ["new"]


def test_pending_audit_coalesces_legacy_exact_retries_but_keeps_latest_result(
  monkeypatch, tmp_path,
):
  state = tmp_path / "app-state"
  log = state / "read-log" / "2026-07-28.jsonl"
  log.parent.mkdir(parents=True)
  common = {
    "schema": 3,
    "chat_id": "chat-1",
    "commit": "0" * 40,
    "question": "same functional request",
  }
  log.write_text("\n".join(json.dumps(item) for item in [
    {**common, "read_id": "first", "at": "2026-07-28T01:00:00+00:00", "files": ["notes/first.md"]},
    {**common, "read_id": "retry", "at": "2026-07-28T01:01:00+00:00", "files": ["notes/retry.md"]},
    {**common, "read_id": "other-chat", "chat_id": "chat-2", "at": "2026-07-28T01:02:00+00:00"},
  ]) + "\n")
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")

  pending = memory_runner._pending_read_traces()

  assert [item["read_id"] for item in pending] == ["retry", "other-chat"]
  assert pending[0]["files"] == ["notes/retry.md"]


def test_pending_audit_uses_physical_turn_fingerprint_not_prompt_wording(
  monkeypatch, tmp_path,
):
  state = tmp_path / "app-state"
  log = state / "read-log" / "2026-07-28.jsonl"
  log.parent.mkdir(parents=True)
  common = {
    "schema": 3,
    "chat_id": "chat-1",
    "commit": "0" * 40,
    "question": "same wording in later turns",
  }
  log.write_text("\n".join(json.dumps(item) for item in [
    {**common, "read_id": "turn-a", "at": "2026-07-28T01:00:00+00:00", "invocation_fingerprint": "a" * 64},
    {**common, "read_id": "turn-a-retry", "at": "2026-07-28T01:01:00+00:00", "invocation_fingerprint": "a" * 64},
    {**common, "read_id": "turn-b", "at": "2026-07-28T01:02:00+00:00", "invocation_fingerprint": "b" * 64},
  ]) + "\n")
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")

  assert [
    item["read_id"] for item in memory_runner._pending_read_traces()
  ] == ["turn-a-retry", "turn-b"]


def test_read_cursor_does_not_reopen_older_daily_logs(monkeypatch, tmp_path):
  state = tmp_path / "app-state"
  old = state / "read-log" / "2026-07-27.jsonl"
  current = state / "read-log" / "2026-07-28.jsonl"
  current.parent.mkdir(parents=True)
  old.write_text("this file must not be reopened\n")
  current.write_text(json.dumps({
    "schema": 3,
    "read_id": "new",
    "at": "2026-07-28T01:00:00+00:00",
    "question": "new question",
  }) + "\n")
  stats_path = state / "recall-stats.json"
  stats_path.write_text(json.dumps({
    "last_audited_at": "2026-07-28T00:30:00+00:00",
  }))
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", stats_path)
  original = Path.read_text

  def guarded_read(path, *args, **kwargs):
    if path == old:
      raise AssertionError("older immutable read log was reopened")
    return original(path, *args, **kwargs)

  monkeypatch.setattr(Path, "read_text", guarded_read)

  assert [item["read_id"] for item in memory_runner._pending_read_traces()] == ["new"]


def test_recall_stats_split_route_miss_overreach_and_graph_scale(monkeypatch, tmp_path):
  state = tmp_path / "app-state"
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")
  audits = [{
    "read_id": "read-1",
    "at": "2026-07-28T01:00:00+00:00",
    "question": "What matters?",
    "live": {
      "selected": ["notes/adjacent.md"],
      "opened": [{"path": "index.md"}, {"path": "mocs/topic.md"}],
      "frontier_at_stop": [],
      "stop_reason": "navigator_finished",
      "host_selection_override": False,
    },
    "deep": {
      "selected": ["notes/answer.md"],
      "stop_reason": "navigator_finished",
    },
    "potential_misses": ["notes/answer.md"],
  }]
  proposal = {"read_audits": [{
    "read_id": "read-1",
    "outcome": "miss",
    "overreach": True,
    "missed_nodes": ["notes/answer.md"],
    "overselected_nodes": ["notes/adjacent.md"],
    "reason": "The useful branch was hidden below the live depth.",
    "usefulness": "mixed",
    "hindsight_reason": "The recalled context helped, but the agent rediscovered the missing distinction.",
  }]}
  graph = {"nodes": [{}, {}, {}], "edges": [{}, {}]}

  memory_runner._record_recall_audits(
    "run-1",
    audits,
    proposal,
    graph,
  )

  stats = json.loads((state / "recall-stats.json").read_text())
  assert stats["reads_audited"] == 1
  assert stats["misses"] == 1
  assert stats["miss_rate"] == 1.0
  assert stats["route_misses"] == 1
  assert stats["continuation_misses"] == 0
  assert stats["selection_misses"] == 0
  assert stats["overreaches"] == 1
  assert stats["overreach_rate"] == 1.0
  assert stats["no_memory_rate"] == 0.0
  assert stats["model_to_host_selection_override_rate"] == 0.0
  assert stats["graph_nodes"] == 3
  # The current method is named; this legacy walk audit is counted as a walk.
  assert stats["retrieval"] == "search_pick"
  assert stats["by_method"] == {"walk": {
    "reads_judged": 1, "misses": 1, "overreaches": 1, "route_misses": 1,
    "continuation_misses": 0, "selection_misses": 0,
    "selector_unavailable_misses": 0,
  }}
  assert stats["usefulness_counts"] == {
    "helpful": 0, "mixed": 1, "unused": 0, "harmful": 0, "unknown": 0,
  }
  assert stats["hindsight_assessed"] == 1
  assert stats["recent"][-1]["usefulness"] == "mixed"


def test_recall_stats_distinguish_unopened_frontier_from_route_miss(
  monkeypatch, tmp_path,
):
  state = tmp_path / "app-state"
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")
  audits = [{
    "read_id": "read-1",
    "at": "2026-07-28T01:00:00+00:00",
    "question": "What matters?",
    "live": {
      "selected": [],
      "opened": [{"path": "index.md"}, {"path": "mocs/topic.md"}],
      "frontier_at_stop": [{
        "from": "topic",
        "depth": 1,
        "nodes": [{"id": "answer", "path": "notes/answer.md"}],
      }],
      "stop_reason": "navigator_finished",
      "host_selection_override": False,
    },
    "deep": {"selected": ["notes/answer.md"], "stop_reason": "navigator_finished"},
    "potential_misses": ["notes/answer.md"],
  }]
  proposal = {"read_audits": [{
    "read_id": "read-1",
    "outcome": "miss",
    "overreach": False,
    "missed_nodes": ["notes/answer.md"],
    "overselected_nodes": [],
    "reason": "The live reader stopped before opening one relevant child.",
  }]}

  memory_runner._record_recall_audits(
    "run-1", audits, proposal, {"nodes": [], "edges": []},
  )

  stats = json.loads((state / "recall-stats.json").read_text())
  assert stats["continuation_misses"] == 1
  assert stats["route_misses"] == 0
  assert stats["selection_misses"] == 0
  assert stats["recent"][0]["miss_class"] == "continuation"


def test_recall_stats_migration_compacts_without_new_audits(
  monkeypatch, tmp_path,
):
  target = tmp_path / "recall-stats.json"
  target.write_text(json.dumps({
    "schema": 3,
    "reads_audited": 1,
    "recent": [{
      "schema": 3,
      "read_id": "read-one",
      "at": "2026-08-01T00:00:00+00:00",
      "outcome": "hit",
      "live_frontier_at_stop": [{"large": "payload"}],
    }],
  }))
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", target)

  assert memory_runner._migrate_recall_stats() is True
  migrated = json.loads(target.read_text())
  assert migrated["reads_audited"] == 1
  assert migrated["recent"][0]["read_id"] == "read-one"
  assert "live_frontier_at_stop" not in migrated["recent"][0]
  assert memory_runner._migrate_recall_stats() is False


def test_graph_catalog_never_silently_truncates_large_graphs(tmp_path):
  nodes = [
    {
      "id": f"note-{index}",
      "path": f"notes/note-{index}.md",
      "title": f"Note {index}",
      "description": "A compact fact.",
    }
    for index in range(620)
  ]
  (tmp_path / "graph.json").write_text(json.dumps({"nodes": nodes}))

  catalog = memory_runner._graph_catalog(tmp_path)
  scale = memory_runner._graph_context_scale(tmp_path)

  assert len(catalog) == 620
  assert scale["catalog_nodes"] == 620
  assert scale["catalog_chars"] > 0


def test_focused_envelope_loads_only_explicitly_requested_complete_note(tmp_path):
  (tmp_path / "notes").mkdir()
  (tmp_path / "mocs").mkdir()
  (tmp_path / "notes" / "coffee.md").write_text("complete coffee body")
  (tmp_path / "notes" / "deploy.md").write_text("complete deploy body")
  (tmp_path / "graph.json").write_text(json.dumps({"nodes": [
    {
      "id": "coffee", "path": "notes/coffee.md", "title": "Coffee preferences",
      "description": "Espresso grinder constraints", "type": "note", "mocs": [],
    },
    {
      "id": "deploy", "path": "notes/deploy.md", "title": "Deploy notes",
      "description": "Server rollout history", "type": "note", "mocs": [],
    },
  ]}))

  data = json.loads(memory_runner._proposal_data(tmp_path, [{
    "id": "chat-one", "title": "Espresso preferences",
    "messages": [{"role": "user", "text": "Remember my grinder constraints."}],
  }], extra_note_paths={"notes/coffee.md"}))

  assert {
    row[0]
    for kind in ("mocs", "notes")
    for row in data["existing_graph"][kind]
  } == {
    "notes/coffee.md", "notes/deploy.md",
  }
  assert data["existing_note_contents"] == [{
    "path": "notes/coffee.md", "content": "complete coffee body",
  }]


def test_focused_envelope_bounds_broad_shared_term_note_bodies(tmp_path):
  (tmp_path / "notes").mkdir()
  (tmp_path / "mocs").mkdir()
  nodes = []
  for index in range(100):
    path = f"notes/project-{index}.md"
    (tmp_path / path).write_text("x" * 20_000)
    nodes.append({
      "id": f"project-{index}", "path": path,
      "title": f"Project preference {index}",
      "description": "project preference", "type": "note", "mocs": [],
    })
  (tmp_path / "graph.json").write_text(json.dumps({"nodes": nodes}))

  data = json.loads(memory_runner._proposal_data(tmp_path, [{
    "id": "chat-one", "title": "Project preferences",
    "messages": [{"role": "user", "text": "Remember project preferences"}],
  }]))
  contents = data["existing_note_contents"]

  assert sum(len(item["content"]) for item in contents) <= (
    memory_runner._MAX_RELATED_NOTE_CONTENT_CHARS
  )


def test_distinctive_term_keeps_identity_visible_without_automatic_body_selection(tmp_path):
  (tmp_path / "notes").mkdir()
  (tmp_path / "mocs").mkdir()
  (tmp_path / "notes" / "coffee.md").write_text("complete coffee body")
  (tmp_path / "notes" / "deploy.md").write_text("complete deploy body")
  (tmp_path / "graph.json").write_text(json.dumps({"nodes": [
    {
      "id": "coffee", "path": "notes/coffee.md", "title": "Coffee",
      "description": "Grinder constraint", "type": "note",
    },
    {
      "id": "deploy", "path": "notes/deploy.md", "title": "Deploy",
      "description": "Server rollout", "type": "note",
    },
  ]}))

  data = json.loads(memory_runner._proposal_data(tmp_path, [{
    "id": "chat-one", "title": "Grinder",
    "messages": [{"role": "user", "text": "The grinder changed."}],
  }]))

  assert data["existing_note_contents"] == []
  assert ["notes/coffee.md", "Coffee"] in data["existing_graph"]["notes"]


def test_audit_envelope_preserves_pruned_identity_for_explicit_body_request(tmp_path):
  (tmp_path / "notes").mkdir()
  (tmp_path / "mocs").mkdir()
  (tmp_path / "notes" / "candidate.md").write_text("complete candidate body")
  (tmp_path / "graph.json").write_text(json.dumps({"nodes": [{
    "id": "candidate", "path": "notes/candidate.md", "title": "Candidate",
    "description": "Unmatched identity", "type": "note",
  }]}))
  audit = {
    "read_id": "read-one",
    "question": "Different vocabulary entirely",
    "live": {
      "selected": [],
      "frontier_at_stop": [{
        "from": "index",
        "nodes": [{"id": "candidate", "path": "notes/candidate.md"}],
      }],
    },
  }

  data = json.loads(memory_runner._proposal_data(tmp_path, [], [audit]))

  assert data["existing_note_contents"] == []
  assert data["read_audits"][0]["live"]["frontier_at_stop"][0]["nodes"] == [{"id": "candidate"}]
  requested = json.loads(memory_runner._proposal_data(
    tmp_path, [], [audit], extra_note_paths={"notes/candidate.md"},
  ))
  assert requested["existing_note_contents"] == [{
    "path": "notes/candidate.md", "content": "complete candidate body",
  }]


def test_proposal_batch_uses_the_oldest_chat():
  chats = [{"id": "first"}, {"id": "second"}]
  assert memory_runner._proposal_batch(chats) == [chats[0]]


def test_host_adds_described_link_without_rewriting_the_map(tmp_path):
  (tmp_path / "mocs").mkdir()
  (tmp_path / "notes").mkdir()
  route = tmp_path / "mocs" / "topic.md"
  route.write_text("# Topic\n\nExisting explanation.\n")
  (tmp_path / "notes" / "fact.md").write_text("fact body\n")

  changed, deleted = memory_runner._apply_proposal(
    tmp_path,
    _reviewed({
      "updates": [],
      "links": [{
        "from": "mocs/topic.md", "to": "notes/fact.md",
        "cue": "the durable fact that changes this decision",
      }],
      "deletes": [],
    }),
    allowed_chat_ids=set(),
  )

  assert changed == ["mocs/topic.md"]
  assert deleted == []
  text = route.read_text()
  assert text.startswith("# Topic\n\nExisting explanation.\n")
  assert "[[fact]] — the durable fact that changes this decision" in text


def test_host_delete_removes_inbound_link_without_rewriting_other_routes(tmp_path):
  (tmp_path / "mocs").mkdir()
  (tmp_path / "notes").mkdir()
  route = tmp_path / "mocs" / "topic.md"
  route.write_text("# Topic\n\n- [[kept]] — keep this\n- [[duplicate]] — remove\n")
  (tmp_path / "notes" / "kept.md").write_text("kept\n")
  duplicate = tmp_path / "notes" / "duplicate.md"
  duplicate.write_text("duplicate\n")

  changed, deleted = memory_runner._apply_proposal(
    tmp_path,
    _reviewed({"deletes": ["notes/duplicate.md"]}),
    allowed_chat_ids=set(),
  )

  assert changed == ["mocs/topic.md"]
  assert deleted == ["notes/duplicate.md"]
  assert route.read_text() == "# Topic\n\n- [[kept]] — keep this\n"
  assert not duplicate.exists()


def test_batch_coordinator_stops_at_deadline_after_completed_item(
  monkeypatch, tmp_path,
):
  graph = {"nodes": [], "edges": [], "problems": []}
  chats = [
    {"id": "first", "messages": [{"role": "user", "text": "one"}]},
    {"id": "second", "messages": [{"role": "user", "text": "two"}]},
  ]
  outcome = memory_runner.ProposalOutcome(
    "ok", _reviewed({"summary": "Processed."}), "codex", "gpt-test", [],
  )
  monkeypatch.setattr(memory_runner, "_proposal", lambda *_args, **_kwargs: outcome)
  monkeypatch.setattr(
    memory_runner, "_apply_validated_proposal",
    lambda _staging, value, **_kwargs: (value, [], [], graph),
  )
  ticks = iter([0.0, 100.0])
  monkeypatch.setattr(memory_runner.time, "monotonic", lambda: next(ticks))

  result = memory_runner._consolidate_batches(
    57, tmp_path, graph, chats, [], memory_runner.ProviderPool([]),
    deadline=50.0,
  )

  assert [chat["id"] for chat in result.accepted_chats] == ["first"]
  assert [chat["id"] for chat in result.remaining_chats] == ["second"]
  assert result.deferred_reason == "work_window_elapsed"


def test_model_cannot_rewrite_map_files_or_unseen_existing_notes(tmp_path):
  proposal = _reviewed({
    "updates": [{"path": "mocs/topic.md", "content": "replacement"}],
    "links": [],
    "deletes": [],
  })
  with pytest.raises(memory_runner.ProposalValidationError) as map_error:
    memory_runner._normalize_proposal(proposal, allowed_chat_ids=set())
  assert map_error.value.code == "invalid_memory_file"

  note = (
    "---\ntype: note\ntitle: Fact\nsource: [chat:known]\n---\nBody\n"
  )
  proposal = _reviewed({
    "updates": [{"path": "notes/fact.md", "content": note}],
    "links": [],
    "deletes": [],
  })
  with pytest.raises(memory_runner.ProposalValidationError) as note_error:
    memory_runner._normalize_proposal(
      proposal,
      allowed_chat_ids={"known"},
      existing_note_paths={"notes/fact.md"},
      editable_note_paths=set(),
    )
  assert note_error.value.code == "note_body_not_supplied"


def test_memory_prompt_reaches_memory_through_its_tools():
  prompt = MEMORY_CORE_PROMPT

  for tool in ("memory_search", "memory_read", "memory_remember"):
    assert f"(`{tool}`" in prompt
  assert "python3" not in prompt
  assert "source_dir" not in prompt
  assert "Never start the same search again while it is still running" in prompt


def test_memory_prompt_balances_recall_with_direct_evidence():
  prompt = MEMORY_CORE_PROMPT

  assert (
    "never a gate in front of the work, and never something to ration"
  ) in prompt
  assert "could materially improve the work" in prompt
  assert (
    "begin every independent investigation as if Memory were unavailable"
  ) in prompt
  assert "When any cue above is present, recall by default" in prompt
  assert (
    '"Self-contained" means cue-free in that sense, never merely '
    "that the outcome is well specified"
  ) in prompt
  assert "Complexity alone is not a cue." in prompt
  assert "owning sources establish what is true now and what happened" in prompt
  assert "A separate Memory lookup may run in parallel" in prompt
  assert "save the correction (below), naming the stale claim it supersedes" in prompt
  assert "Never infer an exact requirement from a broader memory" in prompt


def test_memory_prompt_keeps_retrieval_queries_durable_and_safe():
  prompt = MEMORY_CORE_PROMPT

  assert "Never request credentials or secrets" in prompt
  assert (
    "current account or configuration state, exact records or transactions, "
    "or implementation history"
  ) in prompt


def test_audit_verdict_requires_nodes_for_miss_and_overreach():
  audits = [{"read_id": "one"}]
  proposal = {"read_audits": [{
    "read_id": "one",
    "outcome": "miss",
    "overreach": True,
    "missed_nodes": [],
    "overselected_nodes": [],
    "reason": "Unsupported classification.",
  }]}
  with pytest.raises(memory_runner.ProposalValidationError) as raised:
    memory_runner._normalize_audit_verdicts(proposal, audits)
  assert raised.value.code == "invalid_read_audits"


def test_host_selection_override_detects_model_empty_replaced_by_host():
  traversal = {
    "opened": [
      {"id": "index", "path": "index.md"},
      {"id": "near", "path": "notes/near.md"},
    ],
    "decisions": [{
      "source": "model",
      "selected": [],
    }],
  }
  assert memory_runner._host_selection_override(
    traversal, ["notes/near.md"],
  ) is True
  assert memory_runner._host_selection_override(traversal, []) is False


def test_agreed_reads_need_no_writer_and_disagreements_do():
  agreed = {"read_id": "a", "live": {"selected": ["notes/x.md"]},
            "deep": {"selected": ["notes/x.md"], "missed": [], "overreach": []}}
  empty = {"read_id": "e", "live": {"selected": []},
           "deep": {"selected": [], "missed": [], "overreach": []}}
  missed = {"read_id": "m", "live": {"selected": []},
            "deep": {"selected": ["notes/x.md"], "missed": ["notes/x.md"],
                     "overreach": []}}

  assert memory_runner._agreed_verdict(agreed)["outcome"] == "ok"
  assert memory_runner._agreed_verdict(empty)["outcome"] == "no_memory"
  assert memory_runner._agreed_verdict(missed) is None
  assert memory_runner._deep_agreement(missed) == {
    "deep_selected": ["notes/x.md"], "deep_recall": 0.0, "deep_noise": None,
  }


def test_deep_replays_batch_lookups_and_stop_at_first_unanswered_read(
  monkeypatch, tmp_path,
):
  monkeypatch.setattr(memory_runner, "_REPLAY_CACHE", tmp_path / "replays.jsonl")
  calls = []

  def batch(questions, _commit):
    calls.append(list(questions))
    # The reference answers everything except q12.
    return (
      [None if q == "q12" else {"selected": [f"notes/{q}.md"], "reason": ""}
       for q in questions],
      [{"provider": "claude", "usage_receipt": {"usage": {}}}],
    )

  monkeypatch.setattr(memory_runner, "deep_replay_batch", batch)
  traces = [
    {"read_id": str(index), "question": f"q{index}"} for index in range(25)
  ]

  replays = memory_runner._deep_replays("c", traces)

  assert [len(questions) for questions in calls] == [10, 10]
  assert [item["read_id"] for item in replays] == [str(i) for i in range(12)]
  assert replays[0]["attempts"] and not replays[1]["attempts"]


def test_killed_run_resumes_replays_from_cache_for_the_same_commit(
  monkeypatch, tmp_path,
):
  monkeypatch.setattr(memory_runner, "_REPLAY_CACHE", tmp_path / "replays.jsonl")
  calls = []

  def batch(questions, _commit):
    calls.append(list(questions))
    return [{"selected": [], "reason": ""} for _ in questions], [{"x": 1}]

  monkeypatch.setattr(memory_runner, "deep_replay_batch", batch)
  traces = [{"read_id": str(i), "question": f"q{i}"} for i in range(12)]

  memory_runner._deep_replays("c1", traces[:10])
  resumed = memory_runner._deep_replays("c1", traces)
  fresh = memory_runner._deep_replays("c2", traces[:1])

  assert calls == [[f"q{i}" for i in range(10)], ["q10", "q11"], ["q0"]]
  assert [item["read_id"] for item in resumed] == [str(i) for i in range(12)]
  assert resumed[0]["attempts"] == [] and resumed[10]["attempts"] == [{"x": 1}]
  assert [item["read_id"] for item in fresh] == ["0"]


def test_changed_and_input_led_maps_are_due_plus_one_with_new_usage_evidence(
  monkeypatch, tmp_path,
):
  state = tmp_path / "state"
  staging = tmp_path / "staging"
  (staging / "mocs").mkdir(parents=True)
  (staging / "notes").mkdir()
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(
    memory_runner, "_CONSOLIDATION_CURSOR", state / "cursor.json",
  )
  maps = ["a", "b", "c", "d"]
  nodes = [{"id": m, "path": f"mocs/{m}.md", "type": "moc"} for m in maps]
  for m in maps:
    (staging / f"mocs/{m}.md").write_text(f"# {m}\n")
    (staging / f"notes/{m}-fact.md").write_text("fact\n")
    nodes.append({"id": f"{m}-fact", "path": f"notes/{m}-fact.md", "mocs": [m]})
  (staging / "graph.json").write_text(json.dumps({"nodes": nodes}))

  usage = {
    f"notes/{m}-fact.md": {"needed": 0, "overreach": 0, "lookups_since_created": 0}
    for m in maps
  }
  # First night: nothing has been fingerprinted, so every map is due.
  assert memory_runner._consolidation_candidates(staging, usage) == [
    "mocs/a.md", "mocs/b.md", "mocs/c.md", "mocs/d.md",
  ]
  for m in maps:
    memory_runner._record_consolidation_attempt(f"mocs/{m}.md")
    memory_runner._record_consolidation_fingerprint(staging, f"mocs/{m}.md", usage)

  memory_runner._mark_consolidated_through_publication([f"mocs/{m}.md" for m in maps])

  # Quiet night: nothing changed and no lookup added evidence, so no writer.
  assert memory_runner._consolidation_candidates(staging, usage) == []

  # A lookup since then is new usage evidence: the oldest map rotates in.
  looked_up = {
    path: {**entry, "lookups_since_created": 1} for path, entry in usage.items()
  }
  assert memory_runner._consolidation_candidates(staging, looked_up) == [
    "mocs/a.md",
  ]

  # A saved fact edits b's note; a neighbour's follow-up names c's note.
  (staging / "notes/b-fact.md").write_text("fact, corrected\n")
  monkeypatch.setattr(
    memory_runner, "_consolidation_leads",
    lambda ids, since="", **_kw: ["check c-fact"] if "c-fact" in ids else [],
  )

  assert memory_runner._consolidation_candidates(staging, looked_up) == [
    "mocs/b.md", "mocs/c.md", "mocs/a.md",
  ]


def test_a_maps_own_publication_followups_do_not_make_it_due_again(
  monkeypatch, tmp_path,
):
  state = tmp_path / "state"
  (state / "update-log").mkdir(parents=True)
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_CONSOLIDATION_CURSOR", state / "c.json")
  memory_runner._record_consolidation_attempt("mocs/a.md")
  from datetime import UTC, datetime
  (state / "update-log" / "d.jsonl").write_text(json.dumps({
    "timestamp": datetime.now(UTC).isoformat(),
    "followups": ["Resolved: keep a-fact separate"],
  }) + "\n")
  assert memory_runner._consolidation_leads(
    ["a-fact"], since=memory_runner._load_consolidation_cursor()["mocs/a.md"],
  )

  memory_runner._mark_consolidated_through_publication(["mocs/a.md"])

  assert not memory_runner._consolidation_leads(
    ["a-fact"], since=memory_runner._load_consolidation_cursor()["mocs/a.md"],
  )


def test_reasoned_unresolved_disposition_is_not_a_judgment_or_retry(monkeypatch, tmp_path):
  state = tmp_path / "state"
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")
  audit = {"read_id": "unjudgeable", "at": "2026-09-01T00:00:00+00:00",
           "question": "Unavailable historical question", "live": {"selected": []},
           "deep": {"selected": [], "missed": [], "overreach": []}}
  verdict = {"read_id": audit["read_id"], "outcome": "unresolved", "overreach": False,
             "missed_nodes": [], "overselected_nodes": [],
             "reason": "The historical question and graph revision were not retained."}
  proposal = memory_runner._normalize_audit_verdicts(_reviewed({"read_audits": [verdict]}), [audit])
  assert proposal["read_audits"][0]["verdict_source"] == "writer_unresolved"
  memory_runner._record_recall_audits("run", [audit], proposal, {"nodes": [], "edges": []})
  assert memory_runner._unreviewed_read_audits() == []
  stats = json.loads((state / "recall-stats.json").read_text())
  assert (stats["reads_judged"], stats["provisional_reads"]) == (0, 1)
  # Replayed provisional evidence must not reopen an explicit disposition.
  memory_runner._record_recall_audits("late", [audit], {"read_audits": [
    memory_runner._unreviewed_verdict(audit),
  ]}, {"nodes": [], "edges": []})
  assert memory_runner._unreviewed_read_audits() == []
  for reason in ("", "   "):
    with pytest.raises(memory_runner.ProposalValidationError):
      memory_runner._normalize_audit_verdicts(_reviewed({
        "read_audits": [{**verdict, "reason": reason}],
      }), [audit])
  unjudged = memory_runner._normalize_audit_verdicts(_reviewed({
      "read_audits": [verdict], "recall_guidance": {
        "action": "replace", "instruction": "Change behavior.", "reason": "Unjudged",
        "evidence_read_ids": [audit["read_id"]],
      },
    }), [audit])
  assert unjudged["recall_guidance"] is None


def test_expired_window_does_not_load_backlog_bodies(monkeypatch, tmp_path):
  monkeypatch.setattr(memory_runner, "_consolidation_candidates", lambda *_a: [])
  monkeypatch.setattr(memory_runner, "read_revision_file",
                      lambda *_a: pytest.fail("expired run hydrated historical bodies"))
  memory_runner._consolidate_batches(57, tmp_path, {"nodes": []}, [], [{
    "read_id": "pending", "deep": {"revision": "old", "missed": ["notes/fact.md"]},
  }], memory_runner.ProviderPool([]), deadline=0)


def test_a_maps_followups_survive_until_rotation_reaches_it(monkeypatch, tmp_path):
  # A map can wait many nights for its turn; a follow-up written right after
  # its last visit must still reach it, however many logs came since.
  state = tmp_path / "state"
  (state / "update-log").mkdir(parents=True)
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_CONSOLIDATION_CURSOR", state / "c.json")
  memory_runner._record_consolidation_attempt("mocs/a.md")
  since = memory_runner._load_consolidation_cursor()["mocs/a.md"]
  day = since[:10]
  for n, name in enumerate([day, "2999-01-01", "2999-01-02", "2999-01-03"]):
    (state / "update-log" / f"{name}.jsonl").write_text(json.dumps({
      "timestamp": f"{name}T23:59:59+00:00",
      "followups": ["Revisit a-fact wording"] if n == 0 else ["unrelated"],
    }) + "\n")
  assert memory_runner._consolidation_leads(["a-fact"], since=since) == [
    "Revisit a-fact wording",
  ]


def test_recall_stats_separate_legacy_walk_audits_from_search_pick_audits(
  monkeypatch, tmp_path,
):
  state = tmp_path / "app-state"
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")

  def audit(read_id: str, live: dict) -> dict:
    return {
      "read_id": read_id, "at": "2026-11-28T01:00:00+00:00", "question": "Q?",
      "live": {"selected": [], **live}, "deep": {"selected": ["notes/x.md"]},
    }

  audits = [
    audit("walk-read", {
      "opened": [], "frontier_at_stop": [{"from": "m", "nodes": [{"path": "notes/x.md"}]}],
    }),
    audit("search-read", {"method": "search_pick", "shortlisted": [{"path": "notes/x.md"}]}),
  ]
  proposal = {"read_audits": [
    {"read_id": read_id, "outcome": "miss", "overreach": False,
     "missed_nodes": ["notes/x.md"], "overselected_nodes": [], "reason": "r"}
    for read_id in ("walk-read", "search-read")
  ]}

  memory_runner._record_recall_audits("run-1", audits, proposal, {"nodes": [], "edges": []})

  stats = json.loads((state / "recall-stats.json").read_text())
  assert stats["retrieval"] == "search_pick"
  assert stats["misses"] == 2
  assert stats["by_method"]["walk"]["continuation_misses"] == 1
  assert stats["by_method"]["search_pick"] == {
    "reads_judged": 1, "misses": 1, "overreaches": 0, "route_misses": 0,
    "continuation_misses": 0, "selection_misses": 1,
    "selector_unavailable_misses": 0,
  }
  assert {row["read_id"]: row["live_method"] for row in stats["recent"]} == {
    "walk-read": "walk", "search-read": "search_pick",
  }
