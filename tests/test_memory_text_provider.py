import json
import os
import tempfile
import unittest
from unittest import mock

import memory_text_provider as provider


class MemoryTextProviderTests(unittest.TestCase):
  @staticmethod
  def _popen(stdout, capture, code=0):
    class FakePopen:
      pid = 999999
      returncode = code

      def __init__(self, cmd, **kwargs):
        capture.update({"cmd": cmd, **kwargs})

      def communicate(self, value=None, timeout=None):
        capture["input"] = value
        capture["timeout"] = timeout
        return stdout, ""

    return FakePopen

  def test_codex_run_has_one_confined_feature_and_environment_contract(self):
    stream = "\n".join([
      json.dumps({"type": "item.completed", "item": {
        "type": "command_execution", "text": "ignore",
      }}),
      "not json",
      json.dumps({"type": "item.completed", "item": {
        "type": "agent_message", "text": "first",
      }}),
      json.dumps({"type": "agent_message", "content": " second"}),
      json.dumps({"type": "turn.completed", "usage": {
        "input_tokens": 120, "cached_input_tokens": 40,
        "output_tokens": 12,
      }}),
    ])
    captured = {}
    with (
      mock.patch.dict(os.environ, {
        "CODEX_CLI_PATH": "/usr/bin/codex",
        "CODEX_HOME": "/tmp/codex-home",
        "AGENT_TOKEN": "owner-secret",
        "APP_TOKEN": "app-secret",
      }, clear=True),
      mock.patch.object(
        provider.subprocess, "Popen", self._popen(stream, captured),
      ),
    ):
      text = provider.run_text(
        "codex", "choose notes", model="gpt-test", effort="high",
      )

    self.assertEqual(text.text, "first second")
    self.assertIsNone(text.failure)
    self.assertEqual(text.receipt, {
      "input_chars": 12,
      "output_chars": 12,
      "usage": {
        "input_tokens": 120, "cached_input_tokens": 40,
        "output_tokens": 12,
      },
      "cost_usd": None,
    })
    command = captured["cmd"]
    self.assertIn("read-only", command)
    self.assertEqual(command[-1], "-")
    self.assertIn("gpt-test", command)
    self.assertIn('model_reasoning_effort="high"', command)
    for feature in provider.CODEX_DISABLED_FEATURES:
      self.assertIn(feature, command)
    self.assertEqual(captured["input"], "choose notes")
    self.assertEqual(captured["env"], {
      "CODEX_HOME": "/tmp/codex-home",
    })

  def test_claude_run_is_tool_free_and_excludes_app_credentials(self):
    captured = {}
    with (
      mock.patch.dict(os.environ, {
        "CLAUDE_CLI_PATH": "/usr/bin/claude",
        "CLAUDE_CONFIG_DIR": "/tmp/claude-home",
        "AGENT_TOKEN": "owner-secret",
        "APP_TOKEN": "app-secret",
      }, clear=True),
      mock.patch.object(
        provider.subprocess, "Popen", self._popen(json.dumps({
          "result": "answer",
          "total_cost_usd": 0.75,
          "usage": {"input_tokens": 90, "output_tokens": 8},
        }), captured),
      ),
    ):
      text = provider.run_text("claude", "navigate", effort="high")

    self.assertEqual(text.text, "answer")
    self.assertIsNone(text.failure)
    self.assertEqual(text.receipt, {
      "input_chars": 8,
      "output_chars": 6,
      "usage": {"input_tokens": 90, "output_tokens": 8},
      "cost_usd": 0.75,
    })
    command = captured["cmd"]
    self.assertIn("--tools", command)
    self.assertEqual(command[command.index("--tools") + 1], "")
    self.assertIn("--effort", command)
    # The short confined prompt replaces the CLI's coding-agent prompt, which
    # every fresh process would otherwise re-cache.
    self.assertEqual(
      command[command.index("--system-prompt") + 1],
      provider.CONFINED_SYSTEM_PROMPT,
    )
    self.assertLess(len(provider.CONFINED_SYSTEM_PROMPT), 400)
    self.assertNotIn("AGENT_TOKEN", captured["env"])
    self.assertNotIn("APP_TOKEN", captured["env"])
    # A one-off prompt is never read back, so it does not pay to be cached.
    self.assertEqual(captured["env"]["DISABLE_PROMPT_CACHING"], "1")

  def test_claude_caches_stable_prefix_as_its_own_one_hour_block(self):
    captured = {}
    stream = "\n".join([
      json.dumps({"type": "system", "subtype": "init"}),
      json.dumps({"type": "assistant", "message": {"content": []}}),
      json.dumps({
        "type": "result", "is_error": False, "result": "answer",
        "total_cost_usd": 0.02,
        "usage": {"cache_read_input_tokens": 900, "output_tokens": 3},
      }),
    ])
    with (
      mock.patch.dict(os.environ, {"CLAUDE_CLI_PATH": "/usr/bin/claude"}, clear=True),
      mock.patch.object(provider.subprocess, "Popen", self._popen(stream, captured)),
    ):
      result = provider.run_text(
        "claude", "this item", stable_prefix="rules and catalogue",
      )

    self.assertEqual(result.text, "answer")
    self.assertEqual(result.receipt["usage"]["cache_read_input_tokens"], 900)
    self.assertEqual(result.receipt["stable_chars"], len("rules and catalogue"))
    self.assertEqual(
      result.receipt["input_chars"],
      len("rules and catalogue") + len(provider.STABLE_PREFIX_SEPARATOR)
      + len("this item"),
    )
    command = captured["cmd"]
    self.assertEqual(command[command.index("--input-format") + 1], "stream-json")
    self.assertEqual(command[command.index("--output-format") + 1], "stream-json")
    # Still tool-free with the short confined system prompt.
    self.assertEqual(command[command.index("--tools") + 1], "")
    self.assertEqual(
      command[command.index("--system-prompt") + 1],
      provider.CONFINED_SYSTEM_PROMPT,
    )
    message = json.loads(captured["input"])
    self.assertEqual(message["message"]["role"], "user")
    stable, item = message["message"]["content"]
    self.assertEqual(stable["text"], "rules and catalogue")
    self.assertEqual(stable["cache_control"], {"type": "ephemeral", "ttl": "1h"})
    self.assertEqual(item, {"type": "text", "text": "this item"})
    # The one-shot remainder is written at the 5-minute rate, and the prompt
    # TTL is pinned so the CLI's earlier system breakpoint stays one hour.
    for key, value in provider.CLAUDE_CACHE_ENV.items():
      self.assertEqual(captured["env"][key], value)
    self.assertNotIn("DISABLE_PROMPT_CACHING", captured["env"])

  def test_codex_reads_the_stable_prefix_first_in_one_prompt(self):
    captured = {}
    stream = json.dumps({"type": "item.completed", "item": {
      "type": "agent_message", "text": "ok",
    }})
    with (
      mock.patch.dict(os.environ, {"CODEX_CLI_PATH": "/usr/bin/codex"}, clear=True),
      mock.patch.object(provider.subprocess, "Popen", self._popen(stream, captured)),
    ):
      result = provider.run_text("codex", "this item", stable_prefix="rules")

    self.assertEqual(result.text, "ok")
    self.assertEqual(
      captured["input"], "rules" + provider.STABLE_PREFIX_SEPARATOR + "this item",
    )

  def test_refused_cache_block_falls_back_to_one_uncached_prompt(self):
    inputs = []

    class FakePopen:
      pid = 999997

      def __init__(self, cmd, **_kwargs):
        self.streamed = "stream-json" in cmd
        self.returncode = 1 if self.streamed else 0

      def communicate(self, value=None, timeout=None):
        inputs.append(value)
        if self.streamed:
          return json.dumps({
            "type": "result", "is_error": True,
            "result": "API Error: 400 messages.1.content.0.cache_control.ttl",
          }), ""
        return json.dumps({"result": "answer"}), ""

    with (
      mock.patch.dict(os.environ, {"CLAUDE_CLI_PATH": "/usr/bin/claude"}, clear=True),
      mock.patch.object(provider.subprocess, "Popen", FakePopen),
    ):
      result = provider.run_text("claude", "item", stable_prefix="rules")

    self.assertEqual(result.text, "answer")
    self.assertEqual(inputs[-1], "rules" + provider.STABLE_PREFIX_SEPARATOR + "item")

  def test_failed_stream_is_classified_by_its_result_not_the_models_text(self):
    def failed(result):
      return "\n".join([
        json.dumps({"type": "assistant", "message": {"content": [
          {"type": "text", "text": "The note says the usage limit was raised."},
        ]}}),
        json.dumps({"type": "result", "is_error": True, "result": result}),
      ])

    for result, code, terminal in (
      ("API Error: 529 overloaded", "process_exit_1", False),
      ("You've hit your weekly limit", "usage_limit", True),
    ):
      with (
        mock.patch.dict(os.environ, {"CLAUDE_CLI_PATH": "/usr/bin/claude"}, clear=True),
        mock.patch.object(
          provider.subprocess, "Popen", self._popen(failed(result), {}, code=1),
        ),
      ):
        failure = provider.run_text("claude", "item", stable_prefix="rules").failure
      self.assertEqual((failure.code, failure.terminal), (code, terminal))

  def test_a_reply_that_quotes_the_cache_setting_is_not_a_refusal(self):
    calls = []

    class FakePopen:
      pid = 999996
      returncode = 1

      def __init__(self, cmd, **_kwargs):
        calls.append(cmd)

      def communicate(self, value=None, timeout=None):
        return "\n".join([
          json.dumps({"type": "assistant", "message": {"content": [
            {"type": "text", "text": "The note explains cache_control."},
          ]}}),
          json.dumps({"type": "result", "is_error": True, "result": "API Error: 529"}),
        ]), ""

    with (
      mock.patch.dict(os.environ, {"CLAUDE_CLI_PATH": "/usr/bin/claude"}, clear=True),
      mock.patch.object(provider.subprocess, "Popen", FakePopen),
    ):
      result = provider.run_text("claude", "item", stable_prefix="rules")

    self.assertEqual(result.failure.code, "process_exit_1")
    self.assertEqual(result.failure.detail, "API Error: 529")
    self.assertEqual(len(calls), 1)

  def test_every_call_runs_in_one_private_folder(self):
    folders = []
    for prompt in ("one", "two"):
      captured = {}
      with (
        mock.patch.dict(os.environ, {"CLAUDE_CLI_PATH": "/usr/bin/claude"}, clear=True),
        mock.patch.object(
          provider.subprocess, "Popen",
          self._popen(json.dumps({"result": "ok"}), captured),
        ),
      ):
        provider.run_text("claude", prompt)
      folders.append(captured["cwd"])

    self.assertEqual(folders[0], folders[1])
    self.assertEqual(os.stat(folders[0]).st_mode & 0o777, 0o700)

  def test_a_work_folder_open_to_others_is_refused(self):
    with tempfile.TemporaryDirectory() as root:
      folder = os.path.join(root, f"memory-agent-{os.getuid()}")
      os.mkdir(folder)
      os.chmod(folder, 0o777)
      with (
        mock.patch.dict(os.environ, {"CLAUDE_CLI_PATH": "/usr/bin/claude"}, clear=True),
        mock.patch.object(provider.tempfile, "gettempdir", lambda: root),
      ):
        result = provider.run_text("claude", "item")
    self.assertEqual(result.failure.code, "provider_unavailable")

  def test_timeout_kills_and_reaps_the_whole_provider_session(self):
    captured = {}

    class TimedOutPopen:
      pid = 123456
      returncode = -9
      calls = 0

      def __init__(self, cmd, **kwargs):
        captured.update({"cmd": cmd, **kwargs})

      def communicate(self, value=None, timeout=None):
        self.calls += 1
        if self.calls == 1:
          raise provider.subprocess.TimeoutExpired("agent", timeout)
        return "", ""

    with (
      mock.patch.dict(os.environ, {"CLAUDE_CLI_PATH": "/usr/bin/claude"}, clear=True),
      mock.patch.object(provider.subprocess, "Popen", TimedOutPopen),
      mock.patch.object(provider.os, "killpg") as killpg,
    ):
      result = provider.run_text("claude", "prompt", timeout=1)

    self.assertEqual(result.failure.code, "timeout")
    killpg.assert_called_once_with(123456, provider.signal.SIGKILL)
    self.assertEqual(provider._ACTIVE_PROCESS_GROUPS, set())

  def test_claude_effort_allows_reviewed_values_and_omits_unknown_values(self):
    commands = []

    class FakePopen:
      pid = 999998
      returncode = 0

      def __init__(self, cmd, **_kwargs):
        commands.append(cmd)

      def communicate(self, value=None, timeout=None):
        return json.dumps({"result": '{"updates":[]}'}), ""

    with (
      mock.patch.dict(os.environ, {"CLAUDE_CLI_PATH": "/usr/bin/claude"}, clear=True),
      mock.patch.object(provider.subprocess, "Popen", FakePopen),
    ):
      provider.run_text("claude", "prompt", effort="ultracode")
      provider.run_text("claude", "prompt", effort="future-level")

    self.assertEqual(commands[0][commands[0].index("--effort") + 1], "xhigh")
    self.assertNotIn("--effort", commands[1])

  def test_shutdown_terminates_every_active_provider_session(self):
    provider._ACTIVE_PROCESS_GROUPS.update({123456, 234567})
    try:
      with mock.patch.object(provider, "_kill_process_group") as kill:
        provider.terminate_active_text_processes()
      self.assertEqual(
        {call.args[0] for call in kill.call_args_list},
        {123456, 234567},
      )
    finally:
      provider._ACTIVE_PROCESS_GROUPS.clear()

  def test_auto_provider_prefers_available_claude_then_codex(self):
    with (
      mock.patch.object(provider.shutil, "which", side_effect=lambda name: f"/usr/bin/{name}"),
      mock.patch.object(provider.os.path, "isdir", side_effect=lambda path: path in {
        "/tmp/claude", "/tmp/codex",
      }),
      mock.patch.dict(os.environ, {
        "CLAUDE_CONFIG_DIR": "/tmp/claude",
        "CODEX_HOME": "/tmp/codex",
      }, clear=True),
    ):
      self.assertEqual(provider.available_provider("auto"), "claude")

    with (
      mock.patch.object(provider.shutil, "which", side_effect=lambda name: (
        None if name == "claude" else "/usr/bin/codex"
      )),
      mock.patch.object(provider.os.path, "isdir", return_value=True),
      mock.patch.dict(os.environ, {"CODEX_HOME": "/tmp/codex"}, clear=True),
    ):
      self.assertEqual(provider.available_provider("auto"), "codex")


  def test_json_object_survives_the_prose_models_wrap_their_answer_in(self):
    expected = {"summary": "s", "updates": [{"path": "notes/a.md"}]}
    body = json.dumps(expected)
    for label, reply in (
      ("bare", body),
      ("fenced", f"```json\n{body}\n```"),
      ("lead-in", f"Here is the JSON object you asked for:\n\n{body}"),
      ("trailing remark", f"{body}\n\nLet me know if you want changes."),
      ("both", f"Sure - here it is:\n```json\n{body}\n```\nHope that helps!"),
    ):
      with self.subTest(label):
        self.assertEqual(provider.json_object(reply), expected)

  def test_json_object_reads_past_braces_inside_string_values(self):
    value = {"reason": "a } and a { inside prose", "nested": {"deep": [1, 2]}}
    self.assertEqual(provider.json_object(json.dumps(value)), value)

  def test_json_object_rejects_replies_with_no_recoverable_object(self):
    for label, reply in (
      ("truncated mid-token", '{"summary": "s", "updates": [{"path": "notes/'),
      ("no object at all", "I could not complete this request."),
      ("top-level array", "[1, 2, 3]"),
      ("empty", ""),
      ("not a string", None),
    ):
      with self.subTest(label):
        self.assertIsNone(provider.json_object(reply))


if __name__ == "__main__":
  unittest.main()


def test_provider_login_resolves_without_launcher_exports(monkeypatch, tmp_path):
  # The agent tool service does not export CLAUDE_CONFIG_DIR/CODEX_HOME the
  # way the nightly job wrapper does; recall must still reach the login.
  import memory_text_provider as provider

  monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
  monkeypatch.delenv("CODEX_HOME", raising=False)
  monkeypatch.setenv("DATA_DIR", str(tmp_path))
  assert provider._auth_dir("CLAUDE_CONFIG_DIR", "claude") == str(
    tmp_path / "cli-auth" / "claude"
  )
  monkeypatch.setenv("CODEX_HOME", "/elsewhere/codex")
  assert provider._auth_dir("CODEX_HOME", "codex") == "/elsewhere/codex"
