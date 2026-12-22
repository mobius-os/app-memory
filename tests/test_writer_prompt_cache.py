"""The writer's cached prompt prefix."""

from __future__ import annotations

import json
from pathlib import Path

import memory_runner
from memory_text_provider import TextResult


def _note(staging: Path, slug: str, moc: str) -> dict:
  (staging / "notes").mkdir(parents=True, exist_ok=True)
  (staging / "notes" / f"{slug}.md").write_text(
    f"---\ntype: note\ntitle: {slug}\ndescription: {slug} claim\n"
    f"mocs: [{moc}]\nsource: [chat:known]\n---\nBody\n",
    encoding="utf-8",
  )
  return {
    "id": slug, "path": f"notes/{slug}.md", "title": slug,
    "description": f"{slug} claim", "type": "note", "mocs": [moc],
  }


def _write_graph(staging: Path, nodes: list[dict]) -> None:
  (staging / "graph.json").write_text(
    json.dumps({"nodes": nodes, "edges": [], "problems": []}), encoding="utf-8",
  )


def _staging(tmp_path: Path, slugs: list[str]) -> tuple[Path, list[dict]]:
  staging = tmp_path / "staging"
  (staging / "mocs").mkdir(parents=True)
  (staging / "mocs" / "projects.md").write_text(
    "# Projects\n\n" + "".join(f"- [[{slug}]] — cue\n" for slug in slugs),
    encoding="utf-8",
  )
  nodes = [{
    "id": "projects", "path": "mocs/projects.md", "title": "Projects",
    "description": "projects map", "type": "moc", "mocs": [],
  }] + [_note(staging, slug, "projects") for slug in slugs]
  _write_graph(staging, nodes)
  return staging, nodes


def _payload(item: str) -> dict:
  return json.loads(item.split("DATA:\n", 1)[1])


def test_items_share_one_prefix_and_carry_tonights_catalogue_changes(tmp_path):
  staging, nodes = _staging(tmp_path, ["alpha", "beta"])
  snapshot = memory_runner._prompt_graph_index(memory_runner._graph_catalog(staging))
  first_stable, first_item = memory_runner._proposal_prompt_parts(
    staging, [], [], catalogue_snapshot=snapshot,
  )
  assert "existing_graph_changes" not in _payload(first_item)
  assert "existing_graph" not in _payload(first_item)
  assert '"notes/beta.md"' in first_stable

  # An earlier accepted item tonight adds one note and deletes another.
  (staging / "notes" / "beta.md").unlink()
  _write_graph(staging, [
    node for node in nodes if node["id"] != "beta"
  ] + [_note(staging, "gamma", "projects")])

  later_stable, later_item = memory_runner._proposal_prompt_parts(
    staging, [], [], catalogue_snapshot=snapshot,
  )
  assert later_stable == first_stable
  assert _payload(later_item)["existing_graph_changes"] == {
    "notes": [["notes/gamma.md", "gamma"]],
    "removed": ["notes/beta.md"],
  }


def test_single_text_prompt_still_inlines_the_current_catalogue(tmp_path):
  staging, _nodes = _staging(tmp_path, ["alpha"])
  prompt = memory_runner._proposal_prompt(staging, [], [])
  stable, item = memory_runner._proposal_prompt_parts(staging, [], [])
  assert prompt == stable + memory_runner.STABLE_PREFIX_SEPARATOR + item
  assert "CATALOGUE:\n" in stable and '"notes/alpha.md"' in stable
  assert "existing_graph" in json.loads(memory_runner._proposal_data(staging, [], []))


def test_writer_sends_the_prefix_separately_including_after_a_body_request(
  monkeypatch, tmp_path,
):
  staging, _nodes = _staging(tmp_path, ["alpha"])
  snapshot = memory_runner._prompt_graph_index(memory_runner._graph_catalog(staging))
  calls: list[dict] = []

  def text(_provider, prompt, **kwargs):
    calls.append({"prompt": prompt, **kwargs})
    if len(calls) == 1:
      return TextResult(json.dumps({"request_note_bodies": ["notes/alpha.md"]}))
    return TextResult(json.dumps({
      "summary": "ok", "followups": [], "read_audits": [], "updates": [],
      "links": [], "deletes": [],
      "self_review": {
        "hardest_decision": "none", "possibly_missed": "none",
        "prompt_change": "none", "next_experiment": "none",
      },
    }))

  monkeypatch.setattr(memory_runner, "run_text", text)
  monkeypatch.setattr(memory_runner, "_known_chat_sources", lambda _path: set())
  monkeypatch.setattr(memory_runner, "_known_deleted_source_ids", lambda _path: set())
  monkeypatch.setattr(memory_runner, "_known_deleted_source", lambda _path: False)
  outcome = memory_runner._proposal(
    57, staging, [], [], memory_runner.ProviderPool([{"provider": "claude"}]),
    catalogue_snapshot=snapshot,
  )

  assert outcome.status == "ok"
  assert len(calls) == 2
  assert calls[0]["stable_prefix"] == calls[1]["stable_prefix"]
  assert calls[0]["prompt"].startswith("DATA:\n")
  assert "notes/alpha.md" in json.dumps(_payload(calls[1]["prompt"])["existing_note_contents"])


def test_coordinator_takes_one_catalogue_snapshot_for_the_night(
  monkeypatch, tmp_path,
):
  staging, _nodes = _staging(tmp_path, ["alpha"])
  monkeypatch.setattr(memory_runner, "STATE", tmp_path / "state")
  monkeypatch.setattr(
    memory_runner, "_CONSOLIDATION_CURSOR", tmp_path / "state" / "cursor.json",
  )
  monkeypatch.setattr(memory_runner, "note_usage_evidence", lambda: {})
  monkeypatch.setattr(memory_runner, "_consolidation_candidates", lambda *_a, **_k: [])
  snapshots = []

  def proposal(*_args, **kwargs):
    snapshots.append(kwargs["catalogue_snapshot"])
    return memory_runner.ProposalOutcome(
      "degraded", None, None, None,
      [{"provider": "claude", "rejection_code": "invalid_source"}],
    )

  monkeypatch.setattr(memory_runner, "_proposal", proposal)
  chats = [
    {"id": f"chat-{index}", "captures": [{"id": f"c{index}", "text": "fact"}]}
    for index in range(2)
  ]
  memory_runner._consolidate_batches(
    57, staging, {}, chats, [], memory_runner.ProviderPool([]),
  )

  assert len(snapshots) == 2 and snapshots[0] is snapshots[1]
