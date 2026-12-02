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

import json
import statistics
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from dataclasses import dataclass

from memory_index import shortlist
from memory_search import (
  RESULT_EMPTY, RESULT_FAILED, RESULT_HIT, deep_replay_batch, retrieve_at,
)
from memory_store import STATE, load_recall_guidance, ready_pointer, read_revision_file

BENCHMARK = STATE / "benchmark"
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
  """Provider-free ceiling on recall, not a simulation of final selection."""
  paths = tuple(item.path for item in shortlist(commit, question))
  return ReplayRead(RESULT_HIT if paths else RESULT_EMPTY, paths)


READERS = {"live": retrieve_live, "deep": retrieve_deep, "shortlist": retrieve_shortlist}


def _jsonl(pattern: str) -> list[dict]:
  rows = []
  for path in sorted(STATE.glob(pattern)):
    for line in path.read_text(encoding="utf-8").splitlines():
      try:
        row = json.loads(line)
      except ValueError:
        continue
      if isinstance(row, dict):
        rows.append(row)
  return rows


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


def freeze(size: int = DEFAULT_SIZE) -> dict:
  """Freeze the most recent audited lookups whose expected notes still exist.

  Expected = what the reader returned minus what the audit called overreach,
  plus what the audit says it missed. Lookups whose hindsight found nothing
  worth recalling carry no expectation to score and are left out.
  """
  questions = {
    row["read_id"]: row["question"] for row in _jsonl("read-log/*.jsonl")
    if isinstance(row.get("read_id"), str) and isinstance(row.get("question"), str)
  }
  existing = _current_note_paths(_published_commit())
  cases: dict[str, dict] = {}
  for audit in _jsonl("recall-audit/*.jsonl"):
    read_id = audit.get("read_id")
    if audit.get("outcome") not in {"ok", "miss"} or read_id not in questions:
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
    cases[read_id] = {
      "read_id": read_id,
      "audited_at": audit.get("at"),
      "outcome": audit.get("outcome"),
      "question": questions[read_id],
      "expected": sorted(surviving),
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


def _replay(case: dict, existing: set[str], read) -> dict:
  started = time.monotonic()
  result = read(case["question"])
  seconds = round(time.monotonic() - started, 1)
  # Notes merged away since freezing cannot be found by any reader.
  expected = set(case["expected"]) & existing
  selected = set(result.files)
  found = selected & expected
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
    "tokens": tokens,
    "model_calls": calls,
    "providers": providers,
    "seconds": seconds,
  }


def _summary(results: list[dict]) -> dict:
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
    "failed": sum(1 for r in results if r["status"] == "failed"),
  }


def run(parallel: int = DEFAULT_PARALLEL, reader: str = "live") -> dict:
  try:
    replay = json.loads(REPLAY_SET.read_text(encoding="utf-8"))
  except FileNotFoundError:
    raise SystemExit("No replay set yet; run `memory_benchmark.py freeze` first.")
  commit = _published_commit()
  existing = _current_note_paths(commit)
  guidance = (load_recall_guidance() or {}) if reader == "live" else {}

  def read(question):
    return READERS[reader](question, commit, guidance)

  previous = sorted(RUNS.glob("*.json"))
  with ThreadPoolExecutor(max_workers=max(1, parallel)) as pool:
    results = list(pool.map(
      lambda case: _replay(case, existing, read),
      replay["cases"],
    ))
  record = {
    "schema": 2,
    "at": datetime.now(UTC).isoformat(),
    "reader": reader,
    "graph_commit": commit,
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


def main(argv: list[str]) -> int:
  command = argv[1] if len(argv) > 1 else ""
  if command == "freeze":
    replay = freeze(int(argv[2]) if len(argv) > 2 else DEFAULT_SIZE)
    print(f"Froze {len(replay['cases'])} audited lookups into {REPLAY_SET}.")
    return 0
  if command == "run":
    record = run(
      int(argv[2]) if len(argv) > 2 else DEFAULT_PARALLEL,
      argv[3] if len(argv) > 3 else "live",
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
