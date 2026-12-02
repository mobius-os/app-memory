from __future__ import annotations

import os
import unittest
from unittest import mock

import memory_search
from memory_text_provider import TextResult


class AdaptiveRecallFollowupTests(unittest.TestCase):
  def test_live_reader_auto_fails_over_before_lexical_fallback(self):
    calls = []

    def run_text(provider, _prompt, **_kwargs):
      calls.append(provider)
      return TextResult(None) if provider == "claude" else TextResult('{"finish":true}')

    with (
      mock.patch.object(
        memory_search,
        "available_provider",
        return_value="claude",
      ),
      mock.patch.object(memory_search, "run_text", side_effect=run_text),
      mock.patch.dict(os.environ, {"MEMORY_READER_PROVIDER": "auto"}),
    ):
      text_call = memory_search._live_text_call()
      self.assertIsNotNone(text_call)
      self.assertEqual(text_call("navigate").text, '{"finish":true}')

    self.assertEqual(calls, ["claude", "codex"])


if __name__ == "__main__":
  unittest.main()
