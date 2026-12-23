"""One confined text-only model boundary shared by Memory's agents."""

from __future__ import annotations

import json
import os
import re
import signal
import shutil
import stat
import subprocess
import tempfile
import time
from dataclasses import dataclass


CODEX_DISABLED_FEATURES = (
  "shell_tool", "unified_exec", "apps", "browser_use",
  "browser_use_external", "browser_use_full_cdp_access", "computer_use",
  "multi_agent", "image_generation", "goals",
)
_ACTIVE_PROCESS_GROUPS: set[int] = set()
# Every Memory prompt states its whole task and output contract in the user
# message. Without this, Claude Code sends its multi-thousand-token coding-agent
# system prompt, which each fresh `claude -p` process writes to the prompt cache
# again; that dominated the cost of short navigator rounds.
CONFINED_SYSTEM_PROMPT = (
  "You are a text-only component of the Mobius Memory app and have no tools. "
  "Follow the task in the user message exactly and reply with only the output "
  "it asks for."
)
# Prompt caching through Claude Code. The CLI marks a cache breakpoint at the
# end of the system prompt and at the end of the last message, and nowhere in
# between, so a prompt sent as one string is reused only when it is
# byte-identical: every nightly writer call wrote ~100K tokens to the cache
# and read none back. A caller with text that repeats across calls passes it
# as `stable_prefix`; it travels as its own first content block with its own
# one-hour breakpoint (same user role, so its trust level is unchanged), and
# later calls within the hour read it at a small fraction of the input price.
# The per-call remainder is never reused, so its write uses the 5-minute TTL,
# which costs 1.25x instead of the 2x of the 1-hour TTL a subscription uses by
# default. Pinning the prompt TTL keeps the one-hour block legal: the API
# rejects a 1-hour breakpoint after a 5-minute one, and the CLI's own system
# breakpoint comes first.
CLAUDE_CACHE_ENV = {
  "CLAUDE_CODE_PROMPT_CACHE_TTL": "1h",
  "CLAUDE_CODE_MESSAGES_PROMPT_CACHE_TTL": "5m",
}
# A call without a stable prefix (a live recall, a replay batch) is one of a
# kind: nothing reads its cache back, so writing one only adds a quarter to its
# input price.
CLAUDE_UNCACHED_ENV = {"DISABLE_PROMPT_CACHING": "1"}
STABLE_PREFIX_SEPARATOR = "\n\n"


@dataclass(frozen=True)
class ProviderFailure:
  """A provider failure with the lifetime of the decision it supports."""

  code: str
  terminal: bool = False
  scope: str = "attempt"
  detail: str = ""


@dataclass(frozen=True)
class TextResult:
  text: str | None
  failure: ProviderFailure | None = None
  receipt: dict | None = None


class RunProviderHealth:
  """Remember only terminal failures for one Memory operation or night."""

  def __init__(self) -> None:
    self._providers: dict[str, ProviderFailure] = {}
    self._choices: dict[tuple[str, str], ProviderFailure] = {}

  def unavailable(
    self, provider: str, model: object = None,
  ) -> ProviderFailure | None:
    provider = str(provider or "").strip().lower()
    model_key = str(model or "").strip()
    return self._providers.get(provider) or self._choices.get((provider, model_key))

  def observe(
    self,
    provider: str,
    model: object,
    failure: ProviderFailure | None,
  ) -> bool:
    """Record a terminal failure; return True only when health changed."""
    if failure is None or not failure.terminal:
      return False
    provider = str(provider or "").strip().lower()
    model_key = str(model or "").strip()
    if failure.scope == "provider":
      if provider in self._providers:
        return False
      self._providers[provider] = failure
      return True
    key = (provider, model_key)
    if key in self._choices:
      return False
    self._choices[key] = failure
    return True


def _kill_process_group(pid: int) -> None:
  try:
    os.killpg(pid, signal.SIGKILL)
  except ProcessLookupError:
    pass


def terminate_active_text_processes() -> None:
  """Reap every confined provider session owned by this process."""
  for pid in tuple(_ACTIVE_PROCESS_GROUPS):
    _kill_process_group(pid)


_TERMINAL_FAILURES = (
  (
    "usage_limit",
    "provider",
    re.compile(
      r"usage limit|session limit|weekly limit|spend limit|monthly limit|"
      r"hit your .{0,40}limit|insufficient credits?|credit balance|"
      r"quota exceeded",
      re.I,
    ),
  ),
  (
    "authentication",
    "provider",
    re.compile(
      r"authentication failed|not logged in|unauthori[sz]ed|invalid api key|"
      r"invalid_api_key|please (?:log in|login)|run /login",
      re.I,
    ),
  ),
  (
    "model_unavailable",
    "choice",
    re.compile(
      r"model (?:is )?not found|unknown model|unsupported model|"
      r"model .* does not exist|do not have access to (?:the )?model",
      re.I,
    ),
  ),
)


def classify_process_failure(
  returncode: int,
  stdout: str = "",
  stderr: str = "",
) -> ProviderFailure:
  """Classify a failed confined CLI without treating transients as terminal.

  The compact ``detail`` keeps the last line of evidence so a night of
  ``process_exit_1`` in the run record still says what the CLI reported.
  """
  evidence = f"{stderr}\n{stdout}"[-24_000:]
  detail = _failure_detail(evidence)
  for code, scope, pattern in _TERMINAL_FAILURES:
    if pattern.search(evidence):
      return ProviderFailure(code, terminal=True, scope=scope, detail=detail)
  return ProviderFailure(f"process_exit_{returncode}", detail=detail)


def _failure_detail(evidence: str, limit: int = 240) -> str:
  lines = [line.strip() for line in evidence.splitlines() if line.strip()]
  return lines[-1][-limit:] if lines else ""


def _codex_agent_text(stdout: str) -> str:
  parts: list[str] = []
  for raw_line in stdout.splitlines():
    try:
      event = json.loads(raw_line)
    except (TypeError, ValueError):
      continue
    if event.get("type") not in ("item.completed", "agent_message"):
      continue
    item = event.get("item") if isinstance(event.get("item"), dict) else event
    if item.get("type") not in ("agent_message", "agentMessage"):
      continue
    value = item.get("text") or item.get("content")
    if isinstance(value, str) and value:
      parts.append(value)
  return "".join(parts)


def _numeric_usage(value: object) -> dict | None:
  if not isinstance(value, dict):
    return None
  result = {
    str(key)[:80]: item
    for key, item in list(value.items())[:40]
    if isinstance(item, (int, float)) and not isinstance(item, bool)
  }
  return result or None


def _codex_usage(stdout: str) -> dict | None:
  for raw_line in reversed(stdout.splitlines()):
    try:
      event = json.loads(raw_line)
    except (TypeError, ValueError):
      continue
    if event.get("type") == "turn.completed":
      return _numeric_usage(event.get("usage"))
  return None


def _claude_result(stdout: str) -> tuple[str, dict | None, float | None] | None:
  try:
    payload = json.loads(stdout)
  except (TypeError, ValueError):
    return None
  if not isinstance(payload, dict) or not isinstance(payload.get("result"), str):
    return None
  cost = payload.get("total_cost_usd")
  if not isinstance(cost, (int, float)) or isinstance(cost, bool):
    cost = None
  return payload["result"], _numeric_usage(payload.get("usage")), cost


def _claude_stream_result(
  stdout: str,
) -> tuple[str, dict | None, float | None, bool] | None:
  """The final `result` event of a stream-json run, plus its error flag."""
  raw_line = _final_event(stdout)
  parsed = _claude_result(raw_line) if raw_line else None
  if parsed is None:
    return None
  return (*parsed, bool(json.loads(raw_line).get("is_error")))


def _final_event(stdout: str) -> str | None:
  """The line holding a stream-json run's final `result` event."""
  for raw_line in reversed(stdout.splitlines()):
    try:
      event = json.loads(raw_line)
    except (TypeError, ValueError):
      continue
    if isinstance(event, dict) and event.get("type") == "result":
      return raw_line
  return None


def _stable_message(stable_prefix: str, prompt: str) -> str:
  """One stream-json user turn: the cached stable block, then this call's text."""
  return json.dumps({
    "type": "user",
    "message": {
      "role": "user",
      "content": [
        {
          "type": "text",
          "text": stable_prefix,
          "cache_control": {"type": "ephemeral", "ttl": "1h"},
        },
        {"type": "text", "text": prompt},
      ],
    },
  }, ensure_ascii=False) + "\n"


def _auth_dir(variable: str, provider: str) -> str:
  """Where a provider CLI keeps its login: explicit env, else the instance's.

  Detection and invocation must agree. Callers differ in what they inherit —
  the nightly job wrapper exports these, the agent tool service does not — so
  the adapter resolves them itself rather than relying on each launcher.
  """
  data_dir = os.environ.get("DATA_DIR", "/data")
  return os.environ.get(variable) or os.path.join(data_dir, "cli-auth", provider)


def available_provider(requested: str = "auto") -> str | None:
  requested = (requested or "auto").strip().lower()
  if requested in ("none", "off", "deterministic"):
    return None
  if requested == "claude":
    return "claude"
  if requested == "codex":
    return "codex"
  claude = os.environ.get("CLAUDE_CLI_PATH") or shutil.which("claude")
  if claude and os.path.isdir(_auth_dir("CLAUDE_CONFIG_DIR", "claude")):
    return "claude"
  codex = os.environ.get("CODEX_CLI_PATH") or shutil.which("codex")
  if codex and os.path.isdir(_auth_dir("CODEX_HOME", "codex")):
    return "codex"
  return None


def _work_dir() -> str:
  """The one empty private folder every confined call runs in.

  Claude Code tells some models their working folder ahead of the prompt, so a
  folder per call would keep them from ever reading the cached block. The
  calls have no tools, so nothing is written here. A folder someone else could
  have prepared is refused: the CLI reads instructions from where it runs.
  """
  path = os.path.join(tempfile.gettempdir(), f"memory-agent-{os.getuid()}")
  try:
    os.mkdir(path, 0o700)
  except FileExistsError:
    pass
  info = os.lstat(path)
  if (
    not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid()
    or stat.S_IMODE(info.st_mode) & 0o077
  ):
    raise OSError(f"{path} is not a private folder")
  return path


def run_text(
  provider: str,
  prompt: str,
  *,
  model: object = None,
  effort: object = None,
  timeout: int = 90,
  stable_prefix: str | None = None,
) -> TextResult:
  """Return confined text plus a typed failure suitable for run-scoped health.

  ``stable_prefix`` is text the caller repeats verbatim across calls (task
  instructions, a catalogue). The model reads it before ``prompt``; Claude
  caches it as its own block and Codex sees it as the start of the prompt,
  where its automatic prefix cache applies.
  """
  provider = (provider or "").strip().lower()
  started = time.monotonic()
  stable_prefix = stable_prefix or None
  stdin_text = prompt
  if provider == "claude":
    executable = os.environ.get("CLAUDE_CLI_PATH") or shutil.which("claude")
    if not executable:
      return TextResult(
        None, ProviderFailure("provider_unavailable", True, "provider"),
      )
    env = {
      key: value for key, value in os.environ.items()
      if key in ("PATH", "HOME", "LANG", "LC_ALL")
    }
    env["CLAUDE_CONFIG_DIR"] = _auth_dir("CLAUDE_CONFIG_DIR", "claude")
    env.update(CLAUDE_CACHE_ENV if stable_prefix else CLAUDE_UNCACHED_ENV)
    cmd = [executable, "-p", "--tools", ""]
    if stable_prefix:
      cmd += [
        "--input-format", "stream-json", "--output-format", "stream-json",
        "--verbose",
      ]
      stdin_text = _stable_message(stable_prefix, prompt)
    else:
      cmd += ["--output-format", "json"]
    cmd += ["--system-prompt", CONFINED_SYSTEM_PROMPT]
    if model:
      cmd += ["--model", str(model)]
    normalized_effort = str(effort or "").strip().lower()
    if normalized_effort == "ultracode":
      normalized_effort = "xhigh"
    if normalized_effort in {"low", "medium", "high", "xhigh", "max"}:
      cmd += ["--effort", normalized_effort]
  elif provider == "codex":
    executable = os.environ.get("CODEX_CLI_PATH") or shutil.which("codex")
    if not executable:
      return TextResult(
        None, ProviderFailure("provider_unavailable", True, "provider"),
      )
    env = {
      key: value for key, value in os.environ.items()
      if key in ("PATH", "HOME", "LANG", "LC_ALL")
    }
    env["CODEX_HOME"] = _auth_dir("CODEX_HOME", "codex")
    cmd = [
      executable, "exec", "--json", "--ephemeral", "--ignore-user-config",
      "--ignore-rules", "--strict-config", "--skip-git-repo-check",
      "--sandbox", "read-only", "--color", "never",
    ]
    for feature in CODEX_DISABLED_FEATURES:
      cmd.extend(("--disable", feature))
    if model:
      cmd.extend(("--model", str(model)))
    normalized_effort = str(effort or "").strip().lower()
    if normalized_effort in {
      "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
    }:
      cmd.extend((
        "--config",
        f"model_reasoning_effort={json.dumps(normalized_effort)}",
      ))
    cmd.append("-")
    if stable_prefix:
      stdin_text = stable_prefix + STABLE_PREFIX_SEPARATOR + prompt
  else:
    return TextResult(
      None, ProviderFailure("unsupported_provider", True, "provider"),
    )

  try:
    proc = subprocess.Popen(
      cmd,
      cwd=_work_dir(),
      env=env,
      stdin=subprocess.PIPE,
      stdout=subprocess.PIPE,
      stderr=subprocess.PIPE,
      text=True,
      start_new_session=True,
    )
    _ACTIVE_PROCESS_GROUPS.add(proc.pid)
    try:
      try:
        stdout, stderr = proc.communicate(stdin_text, timeout=timeout)
      except subprocess.TimeoutExpired:
        _kill_process_group(proc.pid)
        proc.communicate()
        return TextResult(None, ProviderFailure("timeout"))
    finally:
      _ACTIVE_PROCESS_GROUPS.discard(proc.pid)
  except OSError:
    return TextResult(
      None, ProviderFailure("provider_unavailable", True, "provider"),
    )
  streamed = provider == "claude" and bool(stable_prefix)
  final = _claude_stream_result(stdout or "") if streamed else None
  if proc.returncode != 0 or (final and final[3]):
    # A stream also carries the model's own text, which may quote a note about
    # a "usage limit"; only the CLI's final report says why the call failed.
    evidence = final[0] if final else stdout or ""
    if final and _cache_request_rejected(f"{stderr}\n{evidence}"):
      # A CLI or API change refused the cached block: the call still works
      # as one uncached prompt, which is what Memory sent before caching.
      return run_text(
        provider, stable_prefix + STABLE_PREFIX_SEPARATOR + prompt,
        model=model, effort=effort,
        timeout=max(1, int(timeout - (time.monotonic() - started))),
      )
    return TextResult(
      None,
      classify_process_failure(proc.returncode or 1, evidence, stderr or ""),
    )
  usage = None
  cost_usd = None
  if streamed:
    if final is None:
      return TextResult(None, ProviderFailure("invalid_output"))
    value, usage, cost_usd, _is_error = final
  elif provider == "claude":
    parsed = _claude_result(stdout or "")
    if parsed is None:
      return TextResult(None, ProviderFailure("invalid_output"))
    value, usage, cost_usd = parsed
  else:
    value = _codex_agent_text(stdout or "")
    usage = _codex_usage(stdout or "")
  value = value.strip()
  if not value:
    return TextResult(None, ProviderFailure("empty_output"))
  receipt = {
    "input_chars": len(prompt) + (
      len(stable_prefix) + len(STABLE_PREFIX_SEPARATOR) if stable_prefix else 0
    ),
    "output_chars": len(value),
    "usage": usage,
    "cost_usd": cost_usd,
  }
  if stable_prefix:
    receipt["stable_chars"] = len(stable_prefix)
  return TextResult(value, receipt=receipt)


def _cache_request_rejected(evidence: str) -> bool:
  return "cache_control" in str(evidence or "")


def json_object(text: str | None) -> dict | None:
  """Return the first JSON object in a model reply, ignoring prose around it.

  Every Memory agent asks a model for one JSON object and gets back a reply that
  may carry a lead-in sentence, a code fence, or a trailing remark. Requiring the
  whole reply to parse discarded otherwise-good work, and the two callers had
  each grown their own copy of the same brittle check. `raw_decode` consumes
  exactly one complete object and ignores whatever surrounds it, so only a
  genuinely incomplete reply now fails - the one case worth reporting.
  """
  if not isinstance(text, str):
    return None
  start = text.find("{")
  if start < 0:
    return None
  try:
    value, _ = json.JSONDecoder().raw_decode(text, start)
  except ValueError:
    return None
  return value if isinstance(value, dict) else None
