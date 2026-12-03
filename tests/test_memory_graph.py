"""Graph identities and persisted topology stay stable as building scales."""

import json

from memory_graph import build


def test_build_preserves_unicode_ids_and_reports_nested_index_collision(tmp_path):
  (tmp_path / "mocs").mkdir()
  (tmp_path / "notes").mkdir()
  (tmp_path / "index.md").write_text(
    "---\ntype: moc\n---\n# Početak\n- [[map]]\n", encoding="utf-8",
  )
  (tmp_path / "mocs" / "map.md").write_text(
    "---\ntype: moc\n---\n- [[café-東京]]\n- [[index]]\n",
    encoding="utf-8",
  )
  (tmp_path / "mocs" / "index.md").write_text(
    "---\ntype: moc\n---\n# Nested index\n", encoding="utf-8",
  )
  (tmp_path / "notes" / "café-東京.md").write_text(
    "---\ntype: note\ntitle: Café 東京\ndescription: Porodica café\n"
    "mocs: [map]\n---\n# Claim\n",
    encoding="utf-8",
  )

  graph = build(tmp_path, usage={"café-東京": 2})
  persisted = json.loads((tmp_path / "graph.json").read_text(encoding="utf-8"))

  assert persisted["nodes"] == graph["nodes"]
  assert persisted["edges"] == graph["edges"]
  assert [node["path"] for node in graph["nodes"]] == [
    "index.md", "mocs/index.md", "mocs/map.md", "notes/café-東京.md",
  ]
  assert [node["id"] for node in graph["nodes"]] == [
    "index", "index", "map", "café-東京",
  ]
  assert graph["nodes"][-1]["access_count"] == 2
  assert {"source": "map", "target": "café-東京", "kind": "link"} in graph["edges"]
  assert [p for p in graph["problems"] if p["kind"] == "duplicate_id"] == [{
    "kind": "duplicate_id", "severity": "error", "node": "index",
    "paths": ["index.md", "mocs/index.md"],
  }]
