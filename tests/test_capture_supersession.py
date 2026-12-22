"""Saved facts update the claims they supersede; audited misses are taught.

The writer model's judgement is stubbed with canned proposals. These tests pin
what the host supplies to the writer and that the resulting edits validate and
apply in place.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

import memory_index
import memory_runner
import memory_store
from memory_index import Candidate
from memory_search import LiveLookup
from memory_text_provider import TextResult

ALDERPORT = (
  "---\ntype: note\ntitle: The partner's friend Jun lives in Alderport\n"
  "description: Jun settled in Alderport in April 2031.\n"
  "mocs: [about-the-user]\nsource: [chat:old-chat]\n"
  "as-of: 2031-04-04\n---\nJun signed a lease in Alderport on 2031-04-04.\n"
)
BRIARGLEN = (
  "---\ntype: note\ntitle: The partner's friend Jun lives in Briarglen\n"
  "description: Jun relocated to Briarglen in June 2031.\n"
  "mocs: [about-the-user]\nsource: [chat:old-chat, chat:c01]\nas-of: 2031-06-12\n"
  "supersedes: Jun lived in Alderport (as of 2031-04-04)\n"
  "---\nJun took a new lease in Briarglen after leaving Alderport on 2031-06-12.\n"
)
BRIARGLEN_FACT = (
  "The partner's friend Jun moved from Alderport to Briarglen on 2031-06-12."
)


def _reviewed(**extra) -> dict:
  return {
    "summary": "ok", "followups": [], "read_audits": [], "updates": [],
    "links": [], "deletes": [],
    "self_review": {key: "none" for key in (
      "hardest_decision", "possibly_missed", "prompt_change", "next_experiment",
    )},
    **extra,
  }


def _plain_note(title: str, moc: str, body: str) -> str:
  return (
    f"---\ntype: note\ntitle: {title}\ndescription: {title}\nmocs: [{moc}]\n"
    f"source: [chat:old-chat]\n---\n{body}\n"
  )


@pytest.fixture
def graph(tmp_path, monkeypatch):
  monkeypatch.setattr(memory_runner, "STATE", tmp_path / "state")
  monkeypatch.setattr(memory_runner, "load_usage", lambda: {})
  monkeypatch.setattr(memory_runner, "load_recall_guidance", lambda: {})
  staging = tmp_path / "staging"
  (staging / "notes").mkdir(parents=True)
  (staging / "mocs").mkdir()
  (staging / "index.md").write_text(
    "---\ntype: moc\ntitle: Memory\ndescription: Root\n---\n"
    "- [[about-the-user]] — The partner, their people and preferences\n"
    "- [[projects]] — Ongoing work\n",
  )
  (staging / "mocs/about-the-user.md").write_text(
    "---\ntype: moc\ntitle: About the user\ndescription: The partner\n---\n"
    "- [[friend-jun-lives-in-alderport]] — Friend Jun lives in Alderport\n"
    "- [[beach-trips]] — Prefers relaxed beach trips with paddleboarding\n",
  )
  (staging / "mocs/projects.md").write_text(
    "---\ntype: moc\ntitle: Projects\ndescription: Ongoing work\n---\n"
    "- [[deploy-history]] — Server rollout history\n"
    "- [[garden-plan]] — Vegetable garden plan\n",
  )
  (staging / "notes/friend-jun-lives-in-alderport.md").write_text(ALDERPORT)
  (staging / "notes/beach-trips.md").write_text(_plain_note(
    "Prefers relaxed beach trips", "about-the-user",
    "Likes laid-back beach towns with paddleboarding.",
  ))
  (staging / "notes/deploy-history.md").write_text(_plain_note(
    "Server rollout history", "projects", "Rollouts happen on Tuesdays.",
  ))
  (staging / "notes/garden-plan.md").write_text(_plain_note(
    "Vegetable garden plan", "projects", "Tomatoes along the south fence.",
  ))
  memory_runner.build_graph(staging, usage={})
  return staging


def _chat(*facts: str) -> dict:
  return {
    "id": "chat-two", "title": "A trip with friends",
    "updated_at": "2031-06-12T03:55:00Z",
    "captures": [{"id": f"cap-{i}", "text": fact} for i, fact in enumerate(facts)],
  }


def _payload(prompt: str) -> dict:
  return json.loads(prompt.split("DATA:\n", 1)[1])


def _is_pick(prompt: str) -> bool:
  return prompt.startswith("You are Memory's update finder.")


def _pick(choices: dict[int, list[str]], **receipt) -> TextResult:
  return TextResult(json.dumps({"facts": [
    {"fact": fact, "notes": notes} for fact, notes in choices.items()
  ]}), receipt=receipt or None)


def _shortlisted(staging, question: str) -> list[str]:
  return [item.path for item in memory_index.shortlist_worktree(staging, [question])]


def test_later_fact_updates_the_alderport_note_in_place_without_a_duplicate(
  graph, monkeypatch,
):
  prompts = []

  def answer(choice, prompt, **kwargs):
    if _is_pick(prompt):
      return _pick({0: ["friend-jun-lives-in-alderport"]})
    prompts.append(prompt)
    return TextResult(json.dumps(_reviewed(
      updates=[{"path": "notes/friend-jun-lives-in-alderport.md", "content": BRIARGLEN}],
      links=[{"from": "mocs/about-the-user.md",
              "to": "notes/friend-jun-lives-in-alderport.md",
              "cue": "Friend Jun moved to Briarglen (2031-06); Alderport is history"}],
    )))

  monkeypatch.setattr(memory_runner, "run_text", answer)
  baseline = memory_runner.build_graph(graph, usage={})
  pool = memory_runner.ProviderPool([{"provider": "codex"}])
  outcome = memory_runner._proposal(57, graph, [_chat(BRIARGLEN_FACT)], [], pool)

  # The old claim arrived with the first prompt: no request round was needed.
  assert outcome.status == "ok"
  assert [a["outcome"] for a in outcome.attempted_agents] == ["accepted"]
  assert [
    (a["call"], a["outcome"])
    for a in memory_runner._model_work_receipt(pool.calls)["attempts"]
  ] == [("possible_updates", "picked"), ("analyst", "accepted")]
  data = _payload(prompts[0])
  assert {"path": "notes/friend-jun-lives-in-alderport.md", "content": ALDERPORT} in (
    data["existing_note_contents"]
  )
  assert data["possible_updates"][0]["source_handle"] == "chat:c01"
  assert data["possible_updates"][0]["supplied"][0] == "notes/friend-jun-lives-in-alderport.md"

  memory_runner._apply_validated_proposal(graph, outcome.proposal, baseline=baseline)
  note = (graph / "notes/friend-jun-lives-in-alderport.md").read_text()
  assert "took a new lease in Briarglen" in note
  assert "supersedes:" in note and "as-of: 2031-06-12" in note
  assert "source: [chat:old-chat, chat:chat-two]" in note
  jun_notes = [
    path.name for path in (graph / "notes").glob("*.md")
    if "Jun" in path.read_text()
  ]
  assert jun_notes == ["friend-jun-lives-in-alderport.md"]
  routing = (graph / "mocs/about-the-user.md").read_text()
  assert "moved to Briarglen" in routing
  assert "Friend Jun lives in Alderport" not in routing


def _add_duplicate_jun_note(graph) -> str:
  """A second note making the same claim, as an earlier writer may have left."""
  (graph / "notes/jun-alderport-apartment.md").write_text(_plain_note(
    "Jun lives in Alderport", "about-the-user",
    "The partner's friend Jun lives in a Alderport apartment.",
  ))
  about = graph / "mocs/about-the-user.md"
  about.write_text(about.read_text() + "- [[jun-alderport-apartment]] — Earlier address\n")
  memory_runner.build_graph(graph, usage={})
  return "notes/jun-alderport-apartment.md"


def test_both_duplicate_claims_reach_the_writer_when_the_pick_names_them(
  graph, monkeypatch,
):
  """Two notes saying Jun lives in Alderport both arrive with "now Cloud Harbor"."""
  duplicate = _add_duplicate_jun_note(graph)
  picks, prompts = [], []

  def answer(provider, prompt, **kwargs):
    if _is_pick(prompt):
      picks.append(prompt)
      return _pick({0: [Path(duplicate).stem, "friend-jun-lives-in-alderport"]})
    prompts.append(prompt)
    return TextResult(json.dumps(_reviewed()))

  monkeypatch.setattr(memory_runner, "run_text", answer)
  outcome = memory_runner._proposal(
    57, graph, [_chat("Jun now lives in Cloud Harbor.")], [],
    memory_runner.ProviderPool([{"provider": "codex"}]),
  )

  assert outcome.status == "ok" and len(picks) == 1
  data = _payload(prompts[0])
  assert [item["path"] for item in data["existing_note_contents"]] == [
    duplicate, "notes/friend-jun-lives-in-alderport.md",
  ]
  assert data["possible_updates"] == [{
    "source_handle": "chat:c01", "fact": 0,
    "supplied": [duplicate, "notes/friend-jun-lives-in-alderport.md"],
    "over_budget": [],
  }]


def test_the_pick_sees_shortlisted_titles_and_descriptions_but_no_body(graph, monkeypatch):
  prompts = []

  def answer(provider, prompt, **kwargs):
    prompts.append(prompt)
    return _pick({0: []}) if _is_pick(prompt) else TextResult(json.dumps(_reviewed()))

  monkeypatch.setattr(memory_runner, "run_text", answer)
  memory_runner._proposal(
    57, graph, [_chat(BRIARGLEN_FACT)], [],
    memory_runner.ProviderPool([{"provider": "codex"}]),
  )

  pick = prompts[0]
  assert _is_pick(pick)
  assert "friend-jun-lives-in-alderport | The partner's friend Jun lives in Alderport" in pick
  assert "signed a lease" not in pick
  assert "possible_updates" not in _payload(prompts[1])


def test_both_duplicate_claims_are_in_the_search_shortlist(graph):
  """The shortlist is the ceiling on what the pick can suggest."""
  duplicate = _add_duplicate_jun_note(graph)

  assert {duplicate, "notes/friend-jun-lives-in-alderport.md"} <= set(
    _shortlisted(graph, "Jun now lives in Cloud Harbor."),
  )


def test_target_is_shortlisted_among_more_notes_about_one_person_than_fit(tmp_path):
  """Many Jun notes: the one whose claim the fact changes still makes the list."""
  staging = tmp_path / "staging"
  (staging / "notes").mkdir(parents=True)
  (staging / "mocs").mkdir()
  (staging / "index.md").write_text("---\ntype: moc\ntitle: Memory\ndescription: Root\n---\n")
  for index in range(memory_index.SHORTLIST_SIZE + 50):
    (staging / f"notes/jun-{index}.md").write_text(_plain_note(
      f"Jun detail {index}", "about-the-user",
      f"Jun mentioned item {index} to the partner.",
    ))
  (staging / "notes/jun-home.md").write_text(_plain_note(
    "Jun lives in Alderport", "about-the-user", "Jun lives in Alderport.",
  ))
  root = staging / "index.md"
  root.write_text(root.read_text() + "".join(
    f"- [[{path.stem}]]\n" for path in sorted((staging / "notes").glob("*.md"))
  ))
  memory_runner.build_graph(staging, usage={})

  shortlisted = _shortlisted(staging, "Jun now lives in Cloud Harbor.")
  assert len(shortlisted) == memory_index.SHORTLIST_SIZE
  assert "notes/jun-home.md" in shortlisted


def test_pick_can_name_only_shortlisted_notes_and_real_facts():
  candidates = [Candidate("jun", "notes/jun.md", "Jun", "Alderport")]
  raw = json.dumps({"facts": [
    {"fact": 0, "notes": ["notes/jun.md", "garden-plan", "jun"]},
    {"fact": 3, "notes": ["jun"]}, {"fact": True, "notes": ["jun"]},
  ]})

  assert memory_runner._parse_possible_updates(raw, 1, candidates) == {
    0: ["notes/jun.md"],
  }
  assert memory_runner._parse_possible_updates("no json", 1, candidates) is None


def test_failed_pick_leaves_no_suggestions_and_is_recorded_as_model_work(graph, monkeypatch):
  prompts = []

  def answer(provider, prompt, **kwargs):
    if _is_pick(prompt):
      return TextResult("not json", receipt={"cost_usd": 0.01, "input_chars": 9})
    prompts.append(prompt)
    return TextResult(json.dumps(_reviewed()))

  monkeypatch.setattr(memory_runner, "run_text", answer)
  pool = memory_runner.ProviderPool([{"provider": "codex"}])
  outcome = memory_runner._proposal(57, graph, [_chat(BRIARGLEN_FACT)], [], pool)

  assert outcome.status == "ok"
  data = _payload(prompts[0])
  assert "possible_updates" not in data and data["existing_note_contents"] == []
  work = memory_runner._model_work_receipt(pool.calls)
  # The analyst reported no receipt, yet its call still counts.
  assert [(a["call"], a["outcome"]) for a in work["attempts"]] == [
    ("possible_updates", "invalid_output"), ("analyst", "accepted"),
  ]
  assert work["cost_reported_attempts"] == 1
  assert work["reported_cost_usd"] == 0.01


def test_every_fact_gets_its_first_pick_before_any_later_one(graph):
  contents, _ = memory_runner._work_item_note_contents(
    graph, memory_runner._graph_catalog(graph), [], possible_updates=[
      {"chat_id": "chat-two", "fact": 0,
       "notes": ["notes/beach-trips.md", "notes/friend-jun-lives-in-alderport.md"]},
      {"chat_id": "chat-two", "fact": 1, "notes": ["notes/deploy-history.md"]},
    ],
  )

  assert [item["path"] for item in contents] == [
    "notes/beach-trips.md", "notes/deploy-history.md",
    "notes/friend-jun-lives-in-alderport.md",
  ]


def test_chat_without_saved_facts_makes_no_pick_and_app_owned_docs_are_never_offered(
  graph, monkeypatch,
):
  (graph / "notes/how-the-memory-graph-works.md").write_text(_plain_note(
    "How Jun's Briarglen graph works", "about-the-user", "Jun Briarglen.",
  ))
  memory_runner.build_graph(graph, usage={})
  prompts = []
  monkeypatch.setattr(
    memory_runner, "run_text",
    lambda provider, prompt, **kwargs: prompts.append(prompt) or _pick({}),
  )
  pool = memory_runner.ProviderPool([{"provider": "codex"}])

  assert memory_runner._possible_updates(
    graph, [{"id": "chat-two", "title": "Jun moved to the Briarglen"}], pool,
  ) == []
  assert prompts == [] and pool.calls == []
  memory_runner._possible_updates(graph, [_chat(BRIARGLEN_FACT)], pool)
  assert "how-the-memory-graph-works" not in prompts[0]


def test_writer_is_told_to_supersede_in_place_and_date_facts_from_their_chat(graph):
  prompt = memory_runner._proposal_prompt(graph, [_chat(BRIARGLEN_FACT)])

  assert "update THAT note in place" in prompt
  assert "Never add a parallel note beside a claim it replaces" in prompt
  assert "Date every fact from when it was said, not from today" in prompt
  assert "history worth keeping with\n   its date even once it is over" in prompt
  assert '"updated_at": "2031-06-12T03:55:00Z"' in prompt


def test_resumed_chat_does_not_make_an_older_saved_fact_look_newer(graph):
  """Each fact carries its own save time; a chat resumed later does not redate it.

  The Alderport fact was saved in April, the chat resumed in June and a
  second fact was saved then. The writer must see April for the first fact and
  June for the second, so it orders them by when they were said rather
  than by the chat's latest activity.
  """
  chat = {
    "id": "chat-two", "title": "Catching up with Jun",
    "updated_at": "2031-06-12T09:00:00Z",
    "captures": [
      {"id": "cap-0", "at": "2031-04-04T10:00:00+00:00",
       "text": "Jun moved to Alderport."},
      {"id": "cap-1", "at": "2031-06-12T08:59:00+00:00",
       "text": "Jun moved again, to Cloud Harbor."},
      {"id": "cap-legacy", "text": "Jun has a dog."},
    ],
  }

  data = _payload(memory_runner._proposal_prompt(graph, [chat]))

  facts = data["captured_chats"][0]["captured_by_agent"]
  assert facts == [
    {"text": "Jun moved to Alderport.", "saved_at": "2031-04-04T10:00:00+00:00"},
    {"text": "Jun moved again, to Cloud Harbor.", "saved_at": "2031-06-12T08:59:00+00:00"},
    {"text": "Jun has a dog."},
  ]
  assert facts[0]["saved_at"] < facts[1]["saved_at"] < data["captured_chats"][0]["updated_at"]


def _missed_audit() -> dict:
  return {
    "read_id": "read-one",
    "at": "2031-06-12T10:00:00Z",
    "question": "Where does my friend Jun live now?",
    "live": {
      "opened": [{"id": "about-the-user", "path": "mocs/about-the-user.md"}],
      "selected": [],
      "revision": "",
      "selected_nodes": [],
      "frontier_at_stop": [{"from": "about-the-user", "nodes": [{
        "id": "friend-jun-lives-in-alderport",
        "path": "notes/friend-jun-lives-in-alderport.md",
      }]}],
    },
    "deep": {
      "selected": ["notes/friend-jun-lives-in-alderport.md"],
      "reason": "names where Jun lives",
      "revision": None,
      "missed": ["notes/friend-jun-lives-in-alderport.md"],
      "missed_nodes": [],
      "overreach": [],
    },
  }


def test_audit_supplies_missed_note_current_body_routing_line_and_where_it_was_lost(graph):
  data = json.loads(memory_runner._proposal_data(graph, [], [_missed_audit()]))

  assert {"path": "notes/friend-jun-lives-in-alderport.md", "content": ALDERPORT} in (
    data["existing_note_contents"]
  )
  assert {
    "from": "mocs/about-the-user.md", "to": "notes/friend-jun-lives-in-alderport.md",
    "line": "- [[friend-jun-lives-in-alderport]] — Friend Jun lives in Alderport",
    "editable_cue": True,
  } in data["existing_note_routes"]
  assert data["read_audits"][0]["deep"]["missed_exposure"] == {
    "notes/friend-jun-lives-in-alderport.md": "listed_not_opened",
  }


@pytest.mark.parametrize("live,stage", [
  ({"method": "search_pick", "shortlisted": [{"path": "notes/x.md"}]},
   "shortlisted_not_selected"),
  ({"method": "search_pick", "shortlisted": [], "title_only": [{"path": "notes/x.md"}]},
   "title_not_selected"),
  ({"method": "search_pick", "shortlisted": [], "title_only": [{"path": "notes/x.md"}],
    "source": "lexical_fallback"}, "selector_unavailable"),
  ({"method": "search_pick", "shortlisted": []}, "not_shortlisted"),
  ({"opened": [{"path": "notes/x.md"}]}, "opened_not_selected"),
  ({"frontier_at_stop": [{"from": "m", "nodes": [{"path": "notes/x.md"}]}]}, "listed_not_opened"),
  ({"frontier_at_stop": [{"path": "notes/x.md", "parent": "m"}]}, "listed_not_opened"),
  ({"opened": [], "frontier_at_stop": []}, "not_reached"),
])
def test_live_exposure_names_the_stage_of_the_lookup_that_lost_a_note(live, stage):
  assert memory_runner._live_exposure({"live": live}, "notes/x.md") == stage


def test_lexical_fallback_audit_does_not_claim_model_rejected_shortlisted_note(
  graph, monkeypatch, tmp_path,
):
  trace = {
    "read_id": "fallback-read", "at": "2026-11-28T01:00:00+00:00",
    "question": "Where does Jun live?", "commit": "a" * 40,
    "candidates": [],
    "traversal": {
      "method": "search_pick", "stop_reason": "selector_unavailable",
      "opened": [{"path": "notes/friend-jun-lives-in-alderport.md", "rank": 1}],
      "decisions": [{"source": "lexical_fallback", "selected": []}],
    },
  }
  replay = {"read_id": "fallback-read", "selected": [
    "notes/friend-jun-lives-in-alderport.md", "notes/other.md",
  ], "reason": "Relevant address"}
  audit = memory_runner._audit_reads("a" * 40, [trace], [replay])[0]
  compact = json.loads(memory_runner._proposal_data(graph, [], [audit]))["read_audits"][0]
  assert compact["live"]["source"] == "lexical_fallback"
  assert compact["live"]["stop_reason"] == "selector_unavailable"
  assert compact["deep"]["missed_exposure"] == {
    "notes/friend-jun-lives-in-alderport.md": "selector_unavailable",
    "notes/other.md": "not_shortlisted",
  }
  prompt = memory_runner._proposal_prompt(graph, [], [audit])
  assert "do not infer that the model" in prompt

  state = tmp_path / "state"
  monkeypatch.setattr(memory_runner, "STATE", state)
  monkeypatch.setattr(memory_runner, "_RECALL_STATS", state / "recall-stats.json")
  memory_runner._record_recall_audits("run-1", [audit], {"read_audits": [{
    "read_id": "fallback-read", "outcome": "miss", "overreach": False,
    "missed_nodes": ["notes/friend-jun-lives-in-alderport.md"],
    "overselected_nodes": [], "reason": "lexical fallback missed it",
  }]}, {"nodes": [], "edges": []})
  row = memory_runner.read_jsonl(next((state / "recall-audit").glob("*.jsonl")))[0]
  assert (row["live_source"], row["miss_class"]) == (
    "lexical_fallback", "selector_unavailable",
  )
  stats = json.loads((state / "recall-stats.json").read_text())
  assert stats["selector_unavailable_misses"] == 1
  assert stats["selection_misses"] == 0


def test_retrieval_card_and_cue_edit_for_a_missed_note_passes_validation(graph, monkeypatch):
  card = ALDERPORT.replace(
    "description: Jun settled in Alderport in April 2031.",
    "description: Where the partner's friend Jun lives and her recent move;"
    " use when a request asks where Jun lives, about visiting her, or about"
    " the partner's friends' homes.",
  )
  verdict = {
    "read_id": "read-one", "outcome": "miss", "overreach": False,
    "missed_nodes": ["notes/friend-jun-lives-in-alderport.md"],
    "overselected_nodes": [], "reason": "summary did not signal where Jun lives",
  }
  monkeypatch.setattr(memory_runner, "run_text", lambda *a, **kw: TextResult(json.dumps(
    _reviewed(
      read_audits=[verdict],
      updates=[{"path": "notes/friend-jun-lives-in-alderport.md", "content": card}],
      links=[{"from": "mocs/about-the-user.md",
              "to": "notes/friend-jun-lives-in-alderport.md",
              "cue": "Where friend Jun lives (Alderport, 2031-06); visits to her"}],
    ),
  )))
  baseline = memory_runner.build_graph(graph, usage={})
  outcome = memory_runner._proposal(
    57, graph, [], [_missed_audit()],
    memory_runner.ProviderPool([{"provider": "codex"}]),
  )

  assert outcome.status == "ok"
  assert outcome.proposal["read_audits"][0]["missed_nodes"] == [
    "notes/friend-jun-lives-in-alderport.md",
  ]
  memory_runner._apply_validated_proposal(graph, outcome.proposal, baseline=baseline)
  assert "use when a request asks where Jun lives" in (
    graph / "notes/friend-jun-lives-in-alderport.md"
  ).read_text()
  assert "- [[friend-jun-lives-in-alderport]] — Where friend Jun lives" in (
    graph / "mocs/about-the-user.md"
  ).read_text()


def test_writer_is_told_to_teach_missed_notes_generally_without_new_facts(graph):
  prompt = memory_runner._proposal_prompt(graph, [], [_missed_audit()])

  assert "short retrieval card" in prompt
  assert "not this one query's exact words" in prompt
  assert "never add a fact the note does not\n   support" in prompt
  assert "`deep.missed_exposure`" in prompt


def test_search_pick_trace_reaches_the_writer_as_shortlist_exposure_not_walk_labels(
  graph, monkeypatch, tmp_path,
):
  """A real live-lookup trace, logged and audited, labels misses by its method.

  The shortlist's notes were seen only as title and description, so a missed
  one is `shortlisted_not_selected`; a note the search never surfaced is
  `not_shortlisted`. No walk label (`opened_not_selected`, `not_reached`)
  may describe a lookup that opened no body and no map.
  """
  monkeypatch.setattr(memory_store, "STATE", tmp_path / "read-state")
  commit = "a" * 40
  jun = Candidate(
    "friend-jun-lives-in-alderport", "notes/friend-jun-lives-in-alderport.md",
    "The partner's friend Jun lives in Alderport", "Jun moved to Alderport",
  )
  garden = Candidate(
    "garden-plan", "notes/garden-plan.md", "Vegetable garden plan", "Garden",
  )
  found = LiveLookup(
    status="hit", commit=commit, stop_reason="selector_finished",
    candidates=(garden, jun), selected=(garden,),
    title_only=(Candidate("sea-swims", "notes/sea-swims.md", "Sea swims", ""),),
    decisions=({"round": 1, "source": "model", "selected": ["garden-plan"]},),
  )
  memory_store.record_read(
    commit, "Plan a visit to Jun by the beach", [garden.path], "chat-one",
    traversal=found.trace(),
  )
  trace = memory_runner.read_jsonl(
    next((tmp_path / "read-state" / "read-log").glob("*.jsonl")),
  )[0]
  replay = {
    "read_id": trace["read_id"],
    "selected": [jun.path, "notes/beach-trips.md", "notes/sea-swims.md"],
    "reason": "Jun and beach preferences bear on the visit",
  }
  audits = memory_runner._audit_reads(commit, [trace], [replay])
  data = json.loads(memory_runner._proposal_data(graph, [], audits))

  live = data["read_audits"][0]["live"]
  assert live["method"] == "search_pick"
  assert live["shortlisted"] == [garden.path, jun.path]
  assert audits[0]["live"]["shortlisted"] == trace["traversal"]["opened"]
  assert "opened" not in live and "frontier_at_stop" not in live
  assert live["host_selection_override"] is False
  assert data["read_audits"][0]["deep"]["missed_exposure"] == {
    jun.path: "shortlisted_not_selected",
    "notes/beach-trips.md": "not_shortlisted",
    "notes/sea-swims.md": "title_not_selected",
  }
  assert "title_only" not in live
  prompt = memory_runner._proposal_prompt(graph, [], audits)
  assert (
    "`not_shortlisted` means the note was\n   not returned within the shortlist:"
    " either its text did not match the\n   request, or it ranked below the"
    " shortlist's boundary. The label does not\n   say which" in prompt
  )
  assert "words did not match the note's indexed text" not in prompt


def test_requested_body_displaces_host_suggested_update_candidates_not_the_reverse(
  graph, monkeypatch,
):
  """On the request round the analyst's explicit request outranks prefills.

  With room for one body, the suggested Alderport note must yield to the
  requested deploy history, and `possible_updates` must say the suggestion's
  body was not delivered rather than claim it was supplied.
  """
  deploy = (graph / "notes/deploy-history.md").read_text()
  monkeypatch.setattr(
    memory_runner, "_MAX_RELATED_NOTE_CONTENT_CHARS", len(deploy) + len(ALDERPORT) - 1,
  )
  chats = [_chat(BRIARGLEN_FACT)]

  data = json.loads(memory_runner._proposal_data(
    graph, chats, extra_note_paths=["notes/deploy-history.md"],
    possible_updates=[{"chat_id": "chat-two", "fact": 0,
                       "notes": ["notes/friend-jun-lives-in-alderport.md"]}],
  ))

  supplied = [item["path"] for item in data["existing_note_contents"]]
  assert supplied[0] == "notes/deploy-history.md"
  assert "notes/friend-jun-lives-in-alderport.md" not in supplied
  assert data["note_bodies_over_budget"] == ["notes/friend-jun-lives-in-alderport.md"]
  update = data["possible_updates"][0]
  assert "notes/friend-jun-lives-in-alderport.md" not in update["supplied"]
  assert update["over_budget"] == ["notes/friend-jun-lives-in-alderport.md"]


def test_audit_evidence_stays_ahead_of_requested_bodies(graph, monkeypatch):
  monkeypatch.setattr(memory_runner, "_MAX_RELATED_NOTE_CONTENT_CHARS", len(ALDERPORT))

  contents, over_budget = memory_runner._work_item_note_contents(
    graph, memory_runner._graph_catalog(graph), [_missed_audit()],
    extra_note_paths=["notes/deploy-history.md"],
  )

  assert [item["path"] for item in contents] == ["notes/friend-jun-lives-in-alderport.md"]
  assert over_budget == ["notes/deploy-history.md"]


def test_bodies_fill_audit_evidence_then_requested_then_suggested(graph, monkeypatch):
  bodies = {
    path: (graph / path).read_text() for path in (
      "notes/friend-jun-lives-in-alderport.md", "notes/deploy-history.md",
      "notes/garden-plan.md",
    )
  }
  monkeypatch.setattr(
    memory_runner, "_MAX_RELATED_NOTE_CONTENT_CHARS",
    len(bodies["notes/friend-jun-lives-in-alderport.md"])
    + len(bodies["notes/deploy-history.md"]),
  )

  contents, over_budget = memory_runner._work_item_note_contents(
    graph, memory_runner._graph_catalog(graph), [_missed_audit()],
    extra_note_paths=["notes/deploy-history.md"],
    possible_updates=[{"chat_id": "chat-two", "fact": 0,
                       "notes": ["notes/garden-plan.md"]}],
  )

  assert [item["path"] for item in contents] == [
    "notes/friend-jun-lives-in-alderport.md", "notes/deploy-history.md",
  ]
  assert over_budget == ["notes/garden-plan.md"]
