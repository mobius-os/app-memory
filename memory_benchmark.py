"""Replay benchmark: score live recall against hindsight-verified expectations.

The nightly recall audit already judges, with the later conversation as
hindsight, which notes each real lookup should have returned. `freeze` turns the
most recent audited lookups into a fixed replay set; `run` replays those exact
questions against the currently published graph through the same live reader
(without read telemetry, so replays never become audit work) and reports recall,
noise, tokens, and time beside the previous run. Use it before and after any
change to search, organisation, admission, or consolidation.

  python3 memory_benchmark.py freeze [size]
  python3 memory_benchmark.py run [parallel] [shortlist|live|deep]
"""

from __future__ import annotations

import hashlib
import json
import os
import statistics
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from memory_index import shortlist
from memory_search import (
  RESULT_EMPTY, RESULT_FAILED, RESULT_HIT, deep_replay_batch, retrieve_at,
)
from memory_store import STATE, latest_audit_rows, load_recall_guidance, read_jsonl, ready_pointer, read_revision_file

BENCHMARK = Path(os.environ.get("MEMORY_BENCHMARK_DIR") or STATE / "benchmark")
SYNTHETIC_SET = Path(__file__).with_name("tests") / "fixtures" / "multilingual-recall.json"
REPLAY_SET = BENCHMARK / "replay-set.json"
RUNS = BENCHMARK / "runs"
DEFAULT_SIZE = 50
DEFAULT_PARALLEL = 4


@dataclass(frozen=True)
class ReplayRead:
  status: str
  files: tuple[str, ...]
  attempts: tuple[dict, ...] = ()


def retrieve_live(question: str, commit: str, guidance: dict) -> ReplayRead:
  result = retrieve_at(question, commit, guidance)
  decisions = result.traversal.decisions if result.traversal else ()
  return ReplayRead(result.status, result.files, tuple(
    attempt for decision in decisions for attempt in decision.get("attempts", ())
  ))


def retrieve_deep(question: str, commit: str, _guidance: dict) -> ReplayRead:
  [result], attempts = deep_replay_batch([question], commit)
  if result is None:
    return ReplayRead(RESULT_FAILED, (), tuple(attempts))
  paths = tuple(result["selected"])
  return ReplayRead(RESULT_HIT if paths else RESULT_EMPTY, paths, tuple(attempts))


def retrieve_shortlist(question: str, commit: str, _guidance: dict) -> ReplayRead:
  """Word search alone: provider-free, and what a ranking change moves."""
  paths = tuple(item.path for item in shortlist(commit, question))
  return ReplayRead(RESULT_HIT if paths else RESULT_EMPTY, paths)


READERS = {"live": retrieve_live, "deep": retrieve_deep, "shortlist": retrieve_shortlist}


def _paths(value) -> set[str]:
  return {item for item in value or () if isinstance(item, str)}


def _published_commit() -> str:
  pointer = ready_pointer()
  if not pointer:
    raise SystemExit("Memory has no published graph yet.")
  return pointer["commit"]


def _current_note_paths(commit: str) -> set[str]:
  graph = json.loads(read_revision_file(commit, "graph.json"))
  return {node["path"] for node in graph.get("nodes", []) if node.get("path")}


def split_of(read_id: str) -> str:
  """A stable half of the cases: tune on `dev`, report on `test`."""
  return "test" if hashlib.sha256(read_id.encode()).digest()[-1] & 1 else "dev"


def freeze(size: int = DEFAULT_SIZE) -> dict:
  """Freeze the most recent audited lookups whose expected notes still exist.

  Expected = what the reader returned minus what the audit called overreach,
  plus what the audit says it missed. Lookups whose hindsight found nothing
  worth recalling carry no expectation to score and are left out.
  """
  reads = {
    row["read_id"]: {key: row.get(key) for key in ("question", "commit")}
    for path in sorted((STATE / "read-log").glob("*.jsonl"))
    for row in read_jsonl(path)
    if isinstance(row.get("read_id"), str) and isinstance(row.get("question"), str)
  }
  existing = _current_note_paths(_published_commit())
  cases: dict[str, dict] = {}
  for audit in latest_audit_rows(STATE):
    read_id = audit.get("read_id")
    if audit.get("outcome") not in {"ok", "miss"} or read_id not in reads:
      continue
    # Only a judged verdict is an expectation; unreviewed replay readings are
    # the reference reader's opinion, not ground truth.
    if audit.get("verdict_source", "writer") != "writer":
      continue
    expected = (
      _paths(audit.get("live_selected")) - _paths(audit.get("overselected_nodes"))
    ) | _paths(audit.get("missed_nodes"))
    surviving = expected & existing
    # A case whose expectation was mostly merged away no longer tests routing.
    if not surviving or len(surviving) * 2 < len(expected):
      continue
    commit = reads[read_id].get("commit")
    cases[read_id] = {
      "read_id": read_id,
      "audited_at": audit.get("at"),
      "outcome": audit.get("outcome"),
      "question": reads[read_id]["question"],
      "expected": sorted(surviving),
      "missed": sorted(_paths(audit.get("missed_nodes")) & surviving),
      "commit": commit if isinstance(commit, str) else None,
      "split": split_of(read_id),
    }
  chosen = sorted(cases.values(), key=lambda case: case["audited_at"] or "")[-size:]
  replay = {
    "schema": 1,
    "frozen_at": datetime.now(UTC).isoformat(),
    "cases": chosen,
  }
  BENCHMARK.mkdir(parents=True, exist_ok=True)
  REPLAY_SET.write_text(json.dumps(replay, indent=1, ensure_ascii=False) + "\n")
  return replay


def _usage(result: ReplayRead) -> tuple[int | None, int, list[str]]:
  attempts = [a for a in result.attempts if not a.get("skipped")]
  providers = sorted({a["provider"] for a in attempts if a.get("outcome") == "ok"})
  total = 0
  for attempt in attempts:
    usage = (attempt.get("usage_receipt") or {}).get("usage") or {}
    if "input_tokens" not in usage or "output_tokens" not in usage:
      return None, len(attempts), providers
    # Codex cached input is included in input_tokens. Claude reports cache
    # reads and creation separately from its ordinary input.
    counts = [usage["input_tokens"], usage["output_tokens"]]
    if attempt["provider"] == "claude":
      counts.extend(usage.get(key, 0) for key in ("cache_creation_input_tokens", "cache_read_input_tokens"))
    if any(type(n) is not int or n < 0 for n in counts):
      return None, len(attempts), providers
    total += sum(counts)
  return total, len(attempts), providers


def _cost(result: ReplayRead) -> float | None:
  """Provider-reported list-price cost, or None when any call lacks one."""
  costs = [
    (attempt.get("usage_receipt") or {}).get("cost_usd")
    for attempt in result.attempts if not attempt.get("skipped")
  ]
  if any(not isinstance(cost, (int, float)) for cost in costs):
    return None
  return round(sum(costs), 6)


def _replay(case: dict, existing: set[str], read) -> dict:
  started = time.monotonic()
  result = read(case["question"])
  seconds = round(time.monotonic() - started, 1)
  # Notes merged away since freezing cannot be found by any reader.
  expected = set(case["expected"]) & existing
  selected = set(result.files)
  found = selected & expected
  missed_before = set(case.get("missed") or ()) & existing
  tokens, calls, providers = _usage(result)
  return {
    "read_id": case["read_id"],
    "status": result.status,
    "expected": len(expected),
    "found": len(found),
    "selected": len(selected),
    "missed": sorted(expected - selected),
    "extra": sorted(selected - expected),
    "recall": len(found) / len(expected) if expected and result.status != RESULT_FAILED else None,
    "split": case.get("split") or split_of(case["read_id"]),
    "missed_before": len(missed_before),
    "missed_before_found": len(missed_before & selected),
    "tokens": tokens,
    "cost_usd": _cost(result),
    "model_calls": calls,
    "providers": providers,
    "seconds": seconds,
  }


def _summary(results: list[dict]) -> dict:
  summary = _scores(results)
  for split in ("dev", "test"):
    part = [r for r in results if r.get("split") == split]
    if part and len(part) < len(results):
      summary[split] = _scores(part)
  return summary


def _scores(results: list[dict]) -> dict:
  scored = [r for r in results if r["recall"] is not None]
  completed = [r for r in results if r["status"] != RESULT_FAILED]
  measured = [r["tokens"] for r in results if r["tokens"] is not None]
  selected = sum(r["selected"] for r in completed)
  return {
    "cases": len(results),
    "mean_recall": (
      round(statistics.mean(r["recall"] for r in scored), 3) if scored else None
    ),
    "full_hits": sum(1 for r in scored if r["found"] == r["expected"]),
    # Notes the audit confirmed live recall lost, found now (pooled).
    "previously_missed_found": (
      f"{sum(r.get('missed_before_found', 0) for r in scored)}"
      f"/{sum(r.get('missed_before', 0) for r in scored)}"
    ),
    "mean_selected": (
      round(statistics.mean(r["selected"] for r in completed), 1) if completed else None
    ),
    "noise": round(
      sum(len(r["extra"]) for r in completed) / selected, 3,
    ) if selected else (0.0 if completed else None),
    "cases_with_token_counts": len(measured),
    "median_tokens": statistics.median(measured) if measured else None,
    "median_seconds": (
      statistics.median(r["seconds"] for r in results) if results else None
    ),
    "median_model_calls": (
      statistics.median(r["model_calls"] for r in results) if results else None
    ),
    "cost_usd": (
      round(sum(r["cost_usd"] for r in results), 2)
      if results and all(r.get("cost_usd") is not None for r in results) else None
    ),
    "failed": sum(1 for r in results if r["status"] == "failed"),
  }


def run(
  parallel: int = DEFAULT_PARALLEL, reader: str = "live", at: str = "published",
) -> dict:
  try:
    replay = json.loads(REPLAY_SET.read_text(encoding="utf-8"))
  except FileNotFoundError:
    raise SystemExit("No replay set yet; run `memory_benchmark.py freeze` first.")
  if at not in {"published", "recorded"}:
    raise SystemExit("Replay at `published` or `recorded` commits.")
  commit = _published_commit()
  guidance = (load_recall_guidance() or {}) if reader == "live" else {}
  cases = replay["cases"]
  if at == "recorded":
    cases = [case for case in cases if case.get("commit")]
    if not cases:
      raise SystemExit("This replay set has no recorded commits; freeze it again.")
  existing: dict[str, set[str]] = {}

  def replay_case(case):
    pinned = case["commit"] if at == "recorded" else commit
    if pinned not in existing:
      existing[pinned] = _current_note_paths(pinned)
    return _replay(
      case, existing[pinned], lambda question: READERS[reader](question, pinned, guidance),
    )

  previous = sorted(RUNS.glob("*.json"))
  with ThreadPoolExecutor(max_workers=max(1, parallel)) as pool:
    results = list(pool.map(replay_case, cases))
  record = {
    "schema": 3,
    "at": datetime.now(UTC).isoformat(),
    "reader": reader,
    "graph_commit": commit if at == "published" else "recorded",
    "guidance": guidance.get("instruction") or "",
    "replay_frozen_at": replay["frozen_at"],
    "summary": _summary(results),
    "results": results,
  }
  if previous:
    before = json.loads(previous[-1].read_text(encoding="utf-8"))
    if (before.get("schema") == record["schema"]
        and before.get("guidance") == record["guidance"]
        and before.get("replay_frozen_at") == replay["frozen_at"]
        and before.get("graph_commit") == commit
        and before.get("reader") == reader):
      record["previous_summary"] = before["summary"]
  RUNS.mkdir(parents=True, exist_ok=True)
  stamp = record["at"].split("+")[0].replace(":", "").replace("-", "")
  (RUNS / f"{stamp}.json").write_text(
    json.dumps(record, indent=1, ensure_ascii=False) + "\n",
  )
  return record


def _publish_synthetic(fixture: dict) -> str:
  """Publish the fixture's notes as this DATA_DIR's only graph."""
  import memory_store as store
  seed = store.ROOT / "seed"
  (seed / "mocs").mkdir(parents=True, exist_ok=True)
  (seed / "notes").mkdir(exist_ok=True)
  (seed / "index.md").write_text("# Memory\n\n- [[synthetic]]\n", encoding="utf-8")
  _, staging = store.start_staging(seed)
  notes = fixture["notes"]
  (staging / "mocs" / "synthetic.md").write_text("# Synthetic\n\n" + "".join(
    f"- [[{note['id']}]]\n" for note in notes
  ), encoding="utf-8")
  nodes = [
    {"id": "index", "type": "moc", "title": "Memory", "path": "index.md"},
    {"id": "synthetic", "type": "moc", "title": "Synthetic", "path": "mocs/synthetic.md"},
  ]
  for note in notes:
    (staging / "notes" / f"{note['id']}.md").write_text(
      f"---\ntype: note\ntitle: {note['title']}\ndescription: {note['description']}\n"
      f"---\n\n{note['body']}\n", encoding="utf-8",
    )
    nodes.append({"id": note["id"], "type": "note", "title": note["title"],
                  "description": note["description"], "path": f"notes/{note['id']}.md"})
  (staging / "graph.json").write_text(json.dumps({"nodes": nodes, "problems": [], "edges": [
    {"kind": "link", "source": "index", "target": "synthetic"},
    *({"kind": "link", "source": "synthetic", "target": note["id"]} for note in notes),
  ]}), encoding="utf-8")
  return store.publish(staging)["commit"]


def _synthetic_replay(fixture: dict, reader: str, parallel: int) -> dict:
  """Replay the fixture in this process's (throwaway) DATA_DIR."""
  commit = _publish_synthetic(fixture)
  language = {note["id"]: note["lang"] for note in fixture["notes"]}
  existing = {f"notes/{note_id}.md" for note_id in language}
  cases = [
    {
      "read_id": f"synthetic-{number}",
      "question": lookup["question"],
      "expected": [f"notes/{note_id}.md" for note_id in lookup["expected"]],
      "pair": "same" if all(language[n] == lookup["lang"] for n in lookup["expected"]) else "cross",
      "lang": lookup["lang"],
    }
    for number, lookup in enumerate(fixture["lookups"], 1)
  ]
  with ThreadPoolExecutor(max_workers=max(1, parallel)) as pool:
    results = list(pool.map(lambda case: {
      **_replay(case, existing, lambda q: READERS[reader](q, commit, {})),
      "pair": case["pair"], "lang": case["lang"],
    }, cases))
  return {
    "reader": reader,
    "summary": {
      pair: _scores([r for r in results if r["pair"] == pair])
      for pair in ("same", "cross")
    },
    "results": results,
  }


def synthetic(reader: str = "shortlist", parallel: int = DEFAULT_PARALLEL,
              fixture_path: Path = SYNTHETIC_SET) -> dict:
  """Replay the synthetic multilingual set without touching any real graph.

  The throwaway graph needs its own DATA_DIR, which Memory's modules read at
  import, so the replay runs in a child process. Provider logins resolve as
  they would here.
  """
  from memory_text_provider import _auth_dir
  with tempfile.TemporaryDirectory(prefix="memory-synthetic-") as data_dir:
    env = {
      **os.environ, "DATA_DIR": data_dir,
      "CLAUDE_CONFIG_DIR": _auth_dir("CLAUDE_CONFIG_DIR", "claude"),
      "CODEX_HOME": _auth_dir("CODEX_HOME", "codex"),
    }
    child = subprocess.run(
      [sys.executable, str(Path(__file__).resolve()), "_synthetic", str(fixture_path),
       reader, str(parallel)],
      env=env, capture_output=True, text=True, check=False,
    )
  if child.returncode != 0:
    raise RuntimeError(f"synthetic replay failed: {child.stderr.strip()[-2000:]}")
  return json.loads(child.stdout)


def main(argv: list[str]) -> int:
  command = argv[1] if len(argv) > 1 else ""
  if command == "freeze":
    replay = freeze(int(argv[2]) if len(argv) > 2 else DEFAULT_SIZE)
    print(f"Froze {len(replay['cases'])} audited lookups into {REPLAY_SET}.")
    return 0
  if command == "_synthetic":
    fixture = json.loads(Path(argv[2]).read_text(encoding="utf-8"))
    print(json.dumps(_synthetic_replay(fixture, argv[3], int(argv[4])), ensure_ascii=False))
    return 0
  if command == "synthetic":
    record = synthetic(
      argv[2] if len(argv) > 2 else "shortlist",
      int(argv[3]) if len(argv) > 3 else DEFAULT_PARALLEL,
    )
    print(json.dumps({"reader": record["reader"], "summary": record["summary"]}, indent=1))
    return 0
  if command == "run":
    record = run(
      int(argv[2]) if len(argv) > 2 else DEFAULT_PARALLEL,
      argv[3] if len(argv) > 3 else "live",
      argv[4] if len(argv) > 4 else "published",
    )
    print(json.dumps({
      key: record[key]
      for key in ("reader", "graph_commit", "summary", "previous_summary")
      if key in record
    }, indent=1))
    return 0
  print(__doc__.strip(), file=sys.stderr)
  return 2


if __name__ == "__main__":
  raise SystemExit(main(sys.argv))
