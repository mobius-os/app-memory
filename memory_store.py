"""Commit-addressed Memory graph storage and app-owned telemetry."""

from __future__ import annotations

import bisect
import fcntl
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import uuid
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path


DATA_DIR = Path(os.environ.get("DATA_DIR", "/data"))
ROOT = DATA_DIR / "shared" / "memory"
REPOSITORY = ROOT / "repository"
LEGACY_GENERATIONS = ROOT / "generations"
READY = ROOT / ".ready"
STATE = ROOT / "app-state"
RECALL_GUIDANCE = STATE / "recall-guidance.json"
OPERATION_LOCK = ROOT / ".operation.lock"
_COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
_LEGACY_GEN_RE = re.compile(r"^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{12}$")
_SAFE_REL = re.compile(
  r"^(?:index\.md|(?:mocs|notes)/[a-z0-9][a-z0-9._-]*\.md|"
  r"sources/[0-9a-f]{32}\.json|graph\.json)$"
)
_TRACKED_PATHS = ("index.md", "graph.json", "mocs", "notes", "sources")
MAX_NOTE_BYTES = 256_000
MAX_GRAPH_BYTES = 4_000_000
MAX_RECALL_GUIDANCE_CHARS = 800
MAX_RECALL_EXECUTION_RECEIPT_BYTES = 524_288
# Agent run identities expire after 26 hours. Keep their hashed single-flight
# receipts for two days so a restart/resume can still reuse completed work,
# while making this transient coordination state self-pruning.
RECALL_EXECUTION_RETENTION_SECONDS = 48 * 60 * 60
_RECALL_EXECUTION_KEY_RE = re.compile(r"^[0-9a-f]{64}$")
_READ_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_USAGE_DELIVERY_PREFIX = "__delivery__:"


def _atomic_text(path: Path, text: str) -> None:
  path.parent.mkdir(parents=True, exist_ok=True)
  fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp")
  try:
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
      handle.write(text)
      handle.flush()
      os.fsync(handle.fileno())
    os.replace(tmp, path)
    dir_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
      os.fsync(dir_fd)
    finally:
      os.close(dir_fd)
  except BaseException:
    try:
      os.unlink(tmp)
    except OSError:
      pass
    raise


def _load_bounded_json(path: Path, max_bytes: int, *, lock: bool = False) -> dict | None:
  flags = os.O_RDONLY
  if hasattr(os, "O_NOFOLLOW"):
    flags |= os.O_NOFOLLOW
  try:
    fd = os.open(path, flags)
    try:
      if not stat.S_ISREG(os.fstat(fd).st_mode):
        return None
      if lock:
        fcntl.flock(fd, fcntl.LOCK_SH)
      raw = os.read(fd, max_bytes + 1)
    finally:
      os.close(fd)
    if not raw or len(raw) > max_bytes:
      return None
    value = json.loads(raw.decode("utf-8"))
  except (OSError, ValueError, UnicodeError):
    return None
  return value if isinstance(value, dict) else None


def load_recall_guidance() -> dict | None:
  """Return the latest bounded nightly selector lesson, when valid."""
  value = _load_bounded_json(RECALL_GUIDANCE, 16_384)
  if not isinstance(value, dict) or value.get("schema") != 1:
    return None
  instruction = value.get("instruction")
  if (
    not isinstance(instruction, str)
    or len(instruction) > MAX_RECALL_GUIDANCE_CHARS
    or "\x00" in instruction
  ):
    return None
  return value


def write_recall_guidance(value: dict) -> None:
  """Atomically publish one validated nightly selector lesson."""
  instruction = value.get("instruction") if isinstance(value, dict) else None
  if (
    not isinstance(value, dict)
    or value.get("schema") != 1
    or not isinstance(instruction, str)
    or len(instruction) > MAX_RECALL_GUIDANCE_CHARS
    or "\x00" in instruction
  ):
    raise ValueError("invalid recall guidance")
  _atomic_text(
    RECALL_GUIDANCE,
    json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
  )


class RecallExecution:
  """One locked per-turn recall receipt.

  The filename is already a SHA-256 fingerprint of the private run identity
  plus the recall's complete functional input. The receipt contains only the
  pinned commit and selected graph paths; it never stores the run token or a
  second copy of note contents.
  """

  def __init__(self, handle):
    self._handle = handle

  def load(self) -> dict | None:
    self._handle.seek(0)
    raw = self._handle.read(MAX_RECALL_EXECUTION_RECEIPT_BYTES + 1)
    if not raw or len(raw) > MAX_RECALL_EXECUTION_RECEIPT_BYTES:
      return None
    try:
      value = json.loads(raw)
    except (TypeError, ValueError):
      return None
    return value if isinstance(value, dict) and value.get("schema") == 3 else None

  def store(self, value: dict) -> None:
    if not isinstance(value, dict) or value.get("schema") != 3:
      raise ValueError("invalid recall execution receipt")
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True) + "\n"
    if len(raw.encode("utf-8")) > MAX_RECALL_EXECUTION_RECEIPT_BYTES:
      raise ValueError("recall execution receipt is too large")
    self._handle.seek(0)
    self._handle.truncate()
    self._handle.write(raw)
    self._handle.flush()
    os.fsync(self._handle.fileno())


def _prune_recall_executions(directory: Path, now: float) -> None:
  """Remove only expired regular receipt files; never follow app-state links."""
  cutoff = now - RECALL_EXECUTION_RETENTION_SECONDS
  try:
    entries = list(directory.iterdir())
  except OSError:
    return
  for path in entries:
    if not _RECALL_EXECUTION_KEY_RE.fullmatch(path.stem) or path.suffix != ".json":
      continue
    try:
      info = path.stat(follow_symlinks=False)
      if stat.S_ISREG(info.st_mode) and info.st_mtime < cutoff:
        path.unlink()
    except OSError:
      continue


@contextmanager
def recall_execution(key: str):
  """Serialize one exact recall and expose its compact reusable receipt."""
  if not isinstance(key, str) or not _RECALL_EXECUTION_KEY_RE.fullmatch(key):
    raise ValueError("invalid recall execution key")
  directory = STATE / "recall-execution"
  directory.mkdir(parents=True, exist_ok=True)
  _prune_recall_executions(directory, datetime.now(UTC).timestamp())
  path = directory / f"{key}.json"
  flags = os.O_RDWR | os.O_CREAT
  if hasattr(os, "O_NOFOLLOW"):
    flags |= os.O_NOFOLLOW
  fd = os.open(path, flags, 0o600)
  try:
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode):
      raise ValueError("unsafe recall execution receipt")
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "r+", encoding="utf-8") as handle:
      fd = -1
      fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
      yield RecallExecution(handle)
  finally:
    if fd >= 0:
      os.close(fd)


def load_recall_manifest(key: str) -> dict | None:
  """Load an existing V2 lookup manifest without creating coordination state."""
  if not isinstance(key, str) or not _RECALL_EXECUTION_KEY_RE.fullmatch(key):
    return None
  value = _load_bounded_json(
    STATE / "recall-execution" / f"{key}.json",
    MAX_RECALL_EXECUTION_RECEIPT_BYTES,
    lock=True,
  )
  return value if isinstance(value, dict) and value.get("schema") == 3 else None


def _git_env() -> dict[str, str]:
  return {
    "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
    "LANG": "C.UTF-8",
    "LC_ALL": "C.UTF-8",
    "HOME": "/nonexistent",
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CONFIG_GLOBAL": "/dev/null",
    "GIT_NO_REPLACE_OBJECTS": "1",
    "GIT_AUTHOR_NAME": "Möbius Memory",
    "GIT_AUTHOR_EMAIL": "memory@mobius.local",
    "GIT_COMMITTER_NAME": "Möbius Memory",
    "GIT_COMMITTER_EMAIL": "memory@mobius.local",
  }


def _git_at(
  repo: Path,
  *args: str,
  check: bool = True,
  text: bool = False,
) -> subprocess.CompletedProcess:
  proc = subprocess.run(
    ["git", "--no-pager", "-C", str(repo), *args],
    env=_git_env(), capture_output=True, text=text, timeout=30,
  )
  if check and proc.returncode != 0:
    stderr = proc.stderr if text else proc.stderr.decode("utf-8", "replace")
    raise RuntimeError(f"git {' '.join(args)} failed: {stderr[-1000:]}")
  return proc


def _git(*args: str, check: bool = True, text: bool = False) -> subprocess.CompletedProcess:
  return _git_at(REPOSITORY, *args, check=check, text=text)


def _is_real_repository() -> bool:
  """Whether the configured store is a real in-tree Git working copy."""
  git_dir = REPOSITORY / ".git"
  return bool(
    not ROOT.is_symlink()
    and ROOT.is_dir()
    and not REPOSITORY.is_symlink()
    and REPOSITORY.is_dir()
    and not git_dir.is_symlink()
    and git_dir.is_dir()
  )


def _head() -> str | None:
  if not _is_real_repository():
    return None
  proc = _git("rev-parse", "--verify", "HEAD", check=False, text=True)
  value = proc.stdout.strip() if proc.returncode == 0 else ""
  return value if _COMMIT_RE.fullmatch(value) else None


def _reachable_commit(commit: str) -> bool:
  if not _COMMIT_RE.fullmatch(commit) or not _is_real_repository():
    return False
  return _git(
    "merge-base", "--is-ancestor", commit, "refs/heads/main",
    check=False,
  ).returncode == 0


def _read_pointer_bytes() -> dict | None:
  try:
    fd = os.open(READY, os.O_RDONLY | os.O_NOFOLLOW)
    try:
      raw = os.read(fd, 16_385)
    finally:
      os.close(fd)
    if len(raw) > 16_384:
      return None
    value = json.loads(raw.decode("utf-8"))
  except (OSError, ValueError, UnicodeError):
    return None
  return value if isinstance(value, dict) else None


def ready_pointer() -> dict | None:
  value = _read_pointer_bytes()
  if value is None or value.get("schema") != 2:
    return None
  commit = value.get("commit")
  if not isinstance(commit, str) or not _reachable_commit(commit):
    return None
  return value


def _legacy_pointer() -> dict | None:
  value = _read_pointer_bytes()
  if value is None or value.get("schema") != 1:
    return None
  generation = value.get("generation")
  if not isinstance(generation, str) or not _LEGACY_GEN_RE.fullmatch(generation):
    return None
  source = LEGACY_GENERATIONS / generation
  try:
    if source.is_symlink() or not source.is_dir():
      return None
  except OSError:
    return None
  return value


def _copy_regular_file(source: Path, target: Path) -> None:
  fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW)
  try:
    if not stat.S_ISREG(os.fstat(fd).st_mode):
      raise ValueError(f"non-file legacy memory entry: {source}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with os.fdopen(fd, "rb", closefd=False) as reader, target.open("xb") as writer:
      shutil.copyfileobj(reader, writer)
      writer.flush()
      os.fsync(writer.fileno())
  finally:
    os.close(fd)


def _reject_source_entries(root: Path) -> None:
  for path in root.rglob("*"):
    mode = path.lstat().st_mode
    if stat.S_ISLNK(mode):
      raise ValueError(f"symlink in memory tree: {path}")
    if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
      raise ValueError(f"non-file entry in memory tree: {path}")


def _copy_source_tree(source: Path, target: Path, *, strict: bool = False) -> None:
  # Legacy generations are removed after import, so validate their exact shape
  # before copying. Filtering to known paths could otherwise discard an
  # unexpected regular file and then remove its only copy.
  if strict:
    if (source / ".git").exists() or (source / ".git").is_symlink():
      raise ValueError(f"unexpected memory repository entry: {source / '.git'}")
    _validate_tree(source)
  else:
    # Seed trees and the pre-generation root layout may include app-state
    # metadata, so retain the older type check and copy graph-owned paths only.
    _reject_source_entries(source)
  for name in _TRACKED_PATHS:
    item = source / name
    if item.is_dir() and not item.is_symlink():
      shutil.copytree(item, target / name, dirs_exist_ok=True, symlinks=True)
    elif item.is_file() and not item.is_symlink():
      _copy_regular_file(item, target / name)


def _migration_source(seed_dir: Path) -> Path:
  legacy = _legacy_pointer()
  if legacy:
    return LEGACY_GENERATIONS / legacy["generation"]
  if any((ROOT / name).exists() for name in ("index.md", "mocs", "notes")):
    return ROOT
  if seed_dir.is_symlink() or not seed_dir.is_dir():
    raise ValueError("unsafe or missing seed tree")
  return seed_dir


def _legacy_sources(current: str) -> list[Path]:
  """Return every safe legacy snapshot, with the published one last."""
  sources: list[Path] = []
  for path in sorted(LEGACY_GENERATIONS.iterdir()):
    if (
      not _LEGACY_GEN_RE.fullmatch(path.name)
      or path.is_symlink()
      or not path.is_dir()
    ):
      raise ValueError(f"unsafe legacy generation: {path}")
    sources.append(path)
  current_path = LEGACY_GENERATIONS / current
  if current_path not in sources:
    raise ValueError("published legacy generation is missing")
  return [path for path in sources if path != current_path] + [current_path]


def _clear_paths(root: Path) -> None:
  for name in _TRACKED_PATHS:
    path = root / name
    try:
      mode = path.lstat().st_mode
    except FileNotFoundError:
      continue
    if stat.S_ISDIR(mode) and not stat.S_ISLNK(mode):
      shutil.rmtree(path)
    else:
      path.unlink()


def _commit_at(repo: Path, message: str) -> str:
  _git_at(repo, "add", "-A", "--", *_TRACKED_PATHS)
  _git_at(
    repo,
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null",
    "-c", "core.fsync=committed", "-c", "core.fsyncMethod=fsync",
    "commit", "--allow-empty", "--no-gpg-sign", "--no-verify", "-m", message,
  )
  commit = _git_at(repo, "rev-parse", "--verify", "HEAD", text=True).stdout.strip()
  if not _COMMIT_RE.fullmatch(commit):
    raise RuntimeError("Memory import did not produce a commit")
  return commit


def _ensure_repository(seed_dir: Path) -> None:
  if ROOT.is_symlink():
    raise ValueError("unsafe Memory root")
  ROOT.mkdir(parents=True, exist_ok=True)
  if REPOSITORY.is_symlink() or REPOSITORY.exists():
    if not _is_real_repository():
      raise ValueError("unsafe Memory repository")
    legacy = _legacy_pointer()
    head = _head()
    if legacy and head:
      subject = _git("show", "-s", "--format=%s", head, text=True).stdout.strip()
      expected = f"Import legacy memory generation {legacy['generation']}"
      if subject != expected:
        raise ValueError("interrupted legacy migration has an unexpected Git head")
      imported = int(_git("rev-list", "--count", "main", text=True).stdout.strip())
      _atomic_text(READY, json.dumps({
        "schema": 2,
        "repository": "repository",
        "commit": head,
        "published_at": datetime.now(UTC).isoformat(),
        "changed": False,
        "legacy_generations_imported": imported,
      }, sort_keys=True) + "\n")
    pointer = ready_pointer()
    if (
      pointer
      and isinstance(pointer.get("legacy_generations_imported"), int)
      and LEGACY_GENERATIONS.exists()
    ):
      try:
        shutil.rmtree(LEGACY_GENERATIONS)
      except OSError:
        pass
    return
  staging = ROOT / f".repository-init-{uuid.uuid4().hex}"
  staging.mkdir(mode=0o770)
  try:
    subprocess.run(
      ["git", "init", "-b", "main", str(staging)], env=_git_env(),
      capture_output=True, check=True, timeout=30,
    )
    legacy = _legacy_pointer()
    migrated_commit = None
    imported = 0
    if legacy:
      for source in _legacy_sources(legacy["generation"]):
        _clear_paths(staging)
        _copy_source_tree(source, staging, strict=True)
        (staging / "mocs").mkdir(exist_ok=True)
        (staging / "notes").mkdir(exist_ok=True)
        (staging / "sources").mkdir(exist_ok=True)
        _validate_tree(staging, require_graph=True)
        migrated_commit = _commit_at(
          staging, f"Import legacy memory generation {source.name}",
        )
        imported += 1
    else:
      _copy_source_tree(_migration_source(seed_dir), staging)
      (staging / "mocs").mkdir(exist_ok=True)
      (staging / "notes").mkdir(exist_ok=True)
      (staging / "sources").mkdir(exist_ok=True)
      _validate_tree(staging)
    os.replace(staging, REPOSITORY)
    root_fd = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY)
    try:
      os.fsync(root_fd)
    finally:
      os.close(root_fd)
    if migrated_commit:
      pointer = {
        "schema": 2,
        "repository": "repository",
        "commit": migrated_commit,
        "published_at": datetime.now(UTC).isoformat(),
        "changed": False,
        "legacy_generations_imported": imported,
      }
      _atomic_text(READY, json.dumps(pointer, sort_keys=True) + "\n")
      try:
        shutil.rmtree(LEGACY_GENERATIONS)
      except OSError:
        pass
  except BaseException:
    shutil.rmtree(staging, ignore_errors=True)
    raise


def _reset_to_published() -> None:
  pointer = ready_pointer()
  target = pointer["commit"] if pointer else _head()
  if target:
    _git("reset", "--hard", target)
    _git("clean", "-fd", "--", *_TRACKED_PATHS)


def _clear_worktree() -> None:
  _clear_paths(REPOSITORY)


def start_staging(seed_dir: Path) -> tuple[str, Path]:
  """Prepare the one Git working tree from the published commit.

  This retains the old function name so the runner API stays narrow. Unlike
  the retired generation store, it performs no per-run tree copy: readers pin
  committed objects while the analyst edits the unpublished working tree.
  """
  _ensure_repository(seed_dir)
  if _head() is None:
    # A failed first initialization has no commit to reset to. Rebuild that
    # unpublished worktree from the same migration/seed source on every retry.
    _clear_worktree()
    _copy_source_tree(_migration_source(seed_dir), REPOSITORY)
  else:
    _reset_to_published()
  (REPOSITORY / "mocs").mkdir(exist_ok=True)
  (REPOSITORY / "notes").mkdir(exist_ok=True)
  (REPOSITORY / "sources").mkdir(exist_ok=True)
  _validate_worktree(REPOSITORY)
  return uuid.uuid4().hex, REPOSITORY


def _validate_tree(root: Path, *, require_graph: bool = False) -> None:
  for child in root.iterdir():
    if child.name == ".git":
      if child.is_symlink() or not child.is_dir():
        raise ValueError("unsafe Git metadata")
      continue
    if child.name not in _TRACKED_PATHS:
      raise ValueError(f"unexpected memory repository entry: {child.name}")
    mode = child.lstat().st_mode
    if stat.S_ISLNK(mode):
      raise ValueError(f"symlink in memory tree: {child}")
    if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
      raise ValueError(f"non-file entry in memory tree: {child}")
  index = root / "index.md"
  if index.is_symlink() or not index.is_file():
    raise ValueError(f"unsafe memory file: {index}")
  graph = root / "graph.json"
  if graph.exists() and (graph.is_symlink() or not graph.is_file()):
    raise ValueError(f"unsafe memory file: {graph}")
  if require_graph and not graph.is_file():
    raise ValueError(f"missing memory file: {graph}")
  if graph.is_file() and graph.stat().st_size > MAX_GRAPH_BYTES:
    # Readers enforce this same bound. Reject the candidate before Git or the
    # atomic pointer can move so the last published graph remains readable.
    raise ValueError("memory graph exceeds read cap")
  if require_graph and graph.is_file():
    try:
      graph_value = json.loads(graph.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError) as exc:
      raise ValueError("memory graph is unreadable") from exc
    nodes = graph_value.get("nodes") if isinstance(graph_value, dict) else None
    if not isinstance(nodes, list):
      raise ValueError("memory graph has invalid nodes")
  for directory in (root / "mocs", root / "notes"):
    if directory.is_symlink() or not directory.is_dir():
      raise ValueError(f"unsafe memory directory: {directory}")
    for child in directory.iterdir():
      if child.is_symlink() or not child.is_file() or not _SAFE_REL.fullmatch(
        f"{directory.name}/{child.name}"
      ):
        raise ValueError(f"unsafe memory file: {child}")
      if child.stat().st_size > MAX_NOTE_BYTES:
        # Publication and pinned reads share one safety bound. Rejecting here
        # prevents the writer from publishing a note the reader cannot deliver.
        raise ValueError(f"memory note exceeds read cap: {child.name}")
  # Source archives were introduced after the schema-one generation format.
  # Accept their absence while importing those immutable legacy snapshots; all
  # live worktrees create the directory before their stricter validation pass.
  sources = root / "sources"
  if sources.exists():
    if sources.is_symlink() or not sources.is_dir():
      raise ValueError(f"unsafe memory directory: {sources}")
    for child in sources.iterdir():
      if child.is_symlink() or not child.is_file() or not _SAFE_REL.fullmatch(
        f"sources/{child.name}"
      ):
        raise ValueError(f"unsafe memory file: {child}")


def _validate_worktree(root: Path, *, require_graph: bool = False) -> None:
  if root != REPOSITORY:
    raise ValueError("memory worktree is not the repository")
  _validate_tree(root, require_graph=require_graph)


def _fsync_worktree(root: Path) -> None:
  _validate_worktree(root, require_graph=True)
  for name in _TRACKED_PATHS:
    path = root / name
    paths = [path] if path.is_file() else sorted(path.rglob("*"), reverse=True)
    for item in paths:
      if item.is_file():
        fd = os.open(item, os.O_RDONLY | os.O_NOFOLLOW)
        try:
          os.fsync(fd)
        finally:
          os.close(fd)


def publish(staging: Path) -> dict:
  """Commit changed graph files, then atomically advance the commit pointer."""
  if staging != REPOSITORY:
    raise ValueError("publication path is not the Memory repository")
  _fsync_worktree(staging)
  _git("add", "-A", "--", *_TRACKED_PATHS)
  changed = _git("diff", "--cached", "--quiet", check=False).returncode != 0
  prior = ready_pointer()
  if not changed:
    if prior is not None:
      return {**prior, "changed": False}
    # A crash can land after Git durably commits the first graph but before the
    # atomic .ready write. The next run validates and stages the same complete
    # tree, so recover by publishing that existing main-branch HEAD instead of
    # requiring an artificial follow-up change.
    commit = _head()
    if commit is None:
      raise ValueError("initial Memory repository has no files to commit")
    pointer = {
      "schema": 2,
      "repository": "repository",
      "commit": commit,
      "published_at": datetime.now(UTC).isoformat(),
      "changed": False,
    }
    _atomic_text(READY, json.dumps(pointer, sort_keys=True) + "\n")
    return pointer
  message = "Consolidate memory " + datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%SZ")
  _git(
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null",
    "-c", "core.fsync=committed", "-c", "core.fsyncMethod=fsync",
    "commit", "--no-gpg-sign", "--no-verify", "-m", message,
  )
  commit = _head()
  if commit is None:
    raise RuntimeError("Memory commit did not produce a HEAD")
  pointer = {
    "schema": 2,
    "repository": "repository",
    "commit": commit,
    "published_at": datetime.now(UTC).isoformat(),
    "changed": True,
  }
  if prior and isinstance(prior.get("legacy_generations_imported"), int):
    pointer["legacy_generations_imported"] = prior["legacy_generations_imported"]
  _atomic_text(READY, json.dumps(pointer, sort_keys=True) + "\n")
  return pointer


def write_run_status(record: dict) -> None:
  """Atomically replace the app-owned consolidation status record."""
  if not isinstance(record, dict):
    raise ValueError("Memory run status must be an object")
  _atomic_text(
    STATE / "run-status.json",
    json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n",
  )


def discard_staging(staging: Path | None) -> None:
  if staging == REPOSITORY and _is_real_repository():
    try:
      if _head() is None:
        _clear_worktree()
      else:
        _reset_to_published()
    except Exception:
      # The next supervised run retries the same reset before editing. Never
      # let cleanup hide the original consolidation failure.
      pass


def read_revision_file(
  commit: str, rel: str, *, max_bytes: int | None = None,
) -> str:
  """Read one regular blob from a reachable commit without a checkout."""
  if not _SAFE_REL.fullmatch(rel) or not _reachable_commit(commit):
    raise ValueError("unsupported memory revision or path")
  entry = _git("ls-tree", "-z", "--full-tree", commit, "--", rel)
  if not entry.stdout.endswith(b"\0"):
    raise ValueError("missing memory source")
  try:
    metadata, listed = entry.stdout[:-1].split(b"\t", 1)
    mode, kind, object_sha = metadata.decode("ascii").split(" ")
    listed_path = listed.decode("utf-8")
  except (ValueError, UnicodeError) as exc:
    raise ValueError("invalid memory source") from exc
  if listed_path != rel or mode not in ("100644", "100755") or kind != "blob":
    raise ValueError("unsafe memory source")
  size_proc = _git("cat-file", "-s", object_sha)
  try:
    size = int(size_proc.stdout.strip())
  except ValueError as exc:
    raise ValueError("invalid memory source size") from exc
  read_cap = (
    max_bytes if max_bytes is not None
    else MAX_GRAPH_BYTES if rel == "graph.json"
    else MAX_NOTE_BYTES
  )
  if size > read_cap:
    raise ValueError("memory source exceeds read cap")
  blob = _git("cat-file", "blob", object_sha)
  if len(blob.stdout) != size:
    raise ValueError("short memory source read")
  return blob.stdout.decode("utf-8")


def read_revision_files(commit: str, *prefixes: str) -> dict[str, str]:
  """Read every regular graph blob under `prefixes` of one reachable commit.

  One tree listing and one batched blob read replace three Git processes per
  file, so indexing the whole graph stays cheap. Each blob obeys the same
  path, type and size rules as `read_revision_file`; an entry that breaks
  them is left out rather than read.
  """
  if not _reachable_commit(commit) or not all(
    _SAFE_REL.fullmatch(prefix) or prefix in {"mocs", "notes"}
    for prefix in prefixes
  ):
    raise ValueError("unsupported memory revision or path")
  listing = _git("ls-tree", "-r", "-z", "-l", "--full-tree", commit, "--", *prefixes)
  wanted: list[tuple[str, str, int]] = []
  for entry in listing.stdout.split(b"\0"):
    if not entry:
      continue
    try:
      metadata, listed = entry.split(b"\t", 1)
      mode, kind, object_sha, size = metadata.decode("ascii").split()
      rel = listed.decode("utf-8")
    except (ValueError, UnicodeError) as exc:
      raise ValueError("invalid memory source") from exc
    if (
      _SAFE_REL.fullmatch(rel) and mode in ("100644", "100755")
      and kind == "blob" and size.isdigit()
      and int(size) <= (MAX_GRAPH_BYTES if rel == "graph.json" else MAX_NOTE_BYTES)
    ):
      wanted.append((rel, object_sha, int(size)))
  if not wanted:
    return {}
  proc = subprocess.run(
    ["git", "--no-pager", "-C", str(REPOSITORY), "cat-file", "--batch"],
    env=_git_env(), capture_output=True, timeout=60,
    input=b"".join(sha.encode("ascii") + b"\n" for _rel, sha, _size in wanted),
  )
  if proc.returncode != 0:
    raise RuntimeError("git cat-file --batch failed")
  result: dict[str, str] = {}
  offset = 0
  out = proc.stdout
  for rel, object_sha, size in wanted:
    header_end = out.find(b"\n", offset)
    if header_end < 0 or out[offset:header_end] != (
      f"{object_sha} blob {size}".encode("ascii")
    ):
      raise ValueError("short memory source read")
    start = header_end + 1
    try:
      result[rel] = out[start:start + size].decode("utf-8")
    except UnicodeError:
      pass
    offset = start + size + 1
  return result


def rollback(target: str) -> dict:
  """Publish a new commit whose tree matches an earlier reachable commit."""
  if ROOT.is_symlink():
    raise ValueError("unsafe Memory root")
  ROOT.mkdir(parents=True, exist_ok=True)
  with OPERATION_LOCK.open("a+") as handle:
    try:
      fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as exc:
      raise RuntimeError("Memory maintenance is currently running") from exc
    return _rollback_locked(target)


def _rollback_locked(target: str) -> dict:
  if not _reachable_commit(target):
    raise ValueError("rollback target is not in Memory history")
  graph = json.loads(read_revision_file(target, "graph.json"))
  if not isinstance(graph, dict) or graph.get("problems"):
    raise ValueError("rollback target has an invalid graph")
  prior = ready_pointer()
  _reset_to_published()
  _git("read-tree", "--reset", "-u", target)
  (REPOSITORY / "mocs").mkdir(exist_ok=True)
  (REPOSITORY / "notes").mkdir(exist_ok=True)
  (REPOSITORY / "sources").mkdir(exist_ok=True)
  _validate_worktree(REPOSITORY, require_graph=True)
  if _git("diff", "--cached", "--quiet", check=False).returncode == 0:
    pointer = ready_pointer()
    if pointer and pointer["commit"] == target:
      return {**pointer, "changed": False}
  _git(
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null",
    "-c", "core.fsync=committed", "-c", "core.fsyncMethod=fsync",
    "commit", "--allow-empty", "--no-gpg-sign", "--no-verify", "-m",
    f"Rollback memory to {target[:12]}",
  )
  commit = _head()
  if commit is None:
    raise RuntimeError("Memory rollback did not produce a commit")
  pointer = {
    "schema": 2, "repository": "repository", "commit": commit,
    "published_at": datetime.now(UTC).isoformat(), "changed": True,
    "rollback_of": target,
  }
  if prior and isinstance(prior.get("legacy_generations_imported"), int):
    pointer["legacy_generations_imported"] = prior["legacy_generations_imported"]
  _atomic_text(READY, json.dumps(pointer, sort_keys=True) + "\n")
  return pointer


@contextmanager
def _state_lock():
  STATE.mkdir(parents=True, exist_ok=True)
  path = STATE / ".telemetry.lock"
  with path.open("a+") as handle:
    fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
    yield


def safe_chat_id(chat_id: str) -> str:
  return re.sub(r"[^A-Za-z0-9_-]", "", str(chat_id or ""))[:128]


def _note_creation_times() -> dict[str, str]:
  """First-commit time of every note path in the published history."""
  if _head() is None:
    return {}
  log = _git(
    "log", "--diff-filter=A", "--format=T %cI", "--name-only", "--", "notes",
    text=True,
  ).stdout
  created: dict[str, str] = {}
  stamp = ""
  for line in log.splitlines():
    if line.startswith("T "):
      stamp = line[2:].strip()
    elif line.startswith("notes/"):
      # Log is newest first; the last sighting is the original creation.
      created[line.strip()] = stamp
  return created


# Unjudged readings never become recall scores or benchmark expectations.
# writer_failed is retried until its attempts run out; writer_unresolved is an
# explicit reasoned disposition, retained as provisional evidence, never retried.
PROVISIONAL_VERDICT_SOURCES = frozenset({
  "deep_replay_unreviewed", "writer_failed", "writer_unresolved",
})


def read_jsonl(path: Path) -> list[dict]:
  """Return the decodable JSON object lines of one append-only log.

  An append cut short can leave a torn line, even mid-character; it is skipped
  so one bad line never hides the rest of the log or fails a nightly run.
  """
  try:
    data = path.read_bytes()
  except FileNotFoundError:
    return []
  rows = []
  for line in data.splitlines():
    try:
      row = json.loads(line.decode("utf-8"))
    except (UnicodeError, ValueError):
      continue
    if isinstance(row, dict):
      rows.append(row)
  return rows


# The recall-audit fields any reader of `latest_audit_rows` uses. Rows are
# trimmed to these while the whole history is held in memory: the live
# frontier at stop and stop reason stay in the logs as evidence but are the
# bulk of each row, and no rate, retention or re-queue decision reads them.
AUDIT_ROW_FIELDS = frozenset({
  "schema", "run_id", "read_id", "at", "question_sha256", "outcome",
  "last_attempt_at", "review_attempts", "review_failure",
  "overreach", "miss_class", "reason", "host_selection_override",
  "usefulness", "hindsight_reason", "verdict_source",
  "live_method", "live_source", "live_selected", "missed_nodes", "overselected_nodes",
  "deep_selected", "deep_reason", "deep_revision", "deep_recall", "deep_noise",
})


def latest_audit_rows(state: Path = STATE) -> list[dict]:
  """Return the latest recall-audit row per read, oldest log first.

  A later row supersedes an earlier one for the same read, except that an
  unreviewed or writer_failed row never replaces a judged or writer_unresolved
  one (a replayed read must not undo a writer's disposition); rows without a
  read id each stand alone. Each row keeps only `AUDIT_ROW_FIELDS`.
  """
  latest: dict[object, dict] = {}
  for log in sorted((state / "recall-audit").glob("*.jsonl")):
    for index, full_row in enumerate(read_jsonl(log)):
      row = {key: full_row[key] for key in AUDIT_ROW_FIELDS if key in full_row}
      read_id = row.get("read_id")
      key = read_id if isinstance(read_id, str) else (log.name, index)
      prior = latest.get(key)
      if (
        prior is not None
        and (prior.get("verdict_source") not in PROVISIONAL_VERDICT_SOURCES
             or prior.get("verdict_source") == "writer_unresolved")
        and row.get("verdict_source") in {"deep_replay_unreviewed", "writer_failed"}
      ):
        continue
      latest[key] = row
  return list(latest.values())


def note_usage_evidence() -> dict[str, dict]:
  """How each note has fared in audited lookups since it was written.

  Built fresh from the append-only recall-audit log, so it needs no counters
  of its own. Every audited reading is a lookup. A judged reading (writer
  review, or full live/deep agreement) `needed` a note it kept or missed. A
  provisional reading (not reviewed, writer_failed, or writer_unresolved)
  credits the notes the deep replay selected, as before, and judges no
  overreach: an unresolved disagreement leans towards keeping a note rather
  than retiring it.
  """
  created = _note_creation_times()
  usage: dict[str, dict] = {}

  def entry(path: str) -> dict:
    return usage.setdefault(path, {
      "needed": 0, "overreach": 0, "last_needed_at": None,
    })

  lookups: list[str] = []
  for record in latest_audit_rows(STATE):
    at = record.get("at")
    if not isinstance(at, str):
      continue
    lookups.append(at)
    live = set(record.get("live_selected") or ())
    if record.get("verdict_source") in PROVISIONAL_VERDICT_SOURCES:
      over: set = set()
      needed = set(record.get("deep_selected") or ())
    else:
      over = set(record.get("overselected_nodes") or ())
      needed = (live - over) | set(record.get("missed_nodes") or ())
    for path in needed:
      item = entry(path)
      item["needed"] += 1
      if (item["last_needed_at"] or "") < at:
        item["last_needed_at"] = at
    for path in over:
      entry(path)["overreach"] += 1
  lookups.sort()
  for path, stamp in created.items():
    item = entry(path)
    item["created_at"] = stamp
    item["lookups_since_created"] = len(lookups) - bisect.bisect_left(
      lookups, stamp,
    )
  return usage


# Facts a working agent saved mid-chat for the nightly writer. The file holds
# only unconsumed captures: the runner removes each one after the writer has
# seen it alongside its source chat in an accepted, published proposal.
CAPTURES = STATE / "captures.jsonl"
# One capture is one self-contained fact; this bounds a runaway argument, not
# how much the agent may say about a fact.
MAX_CAPTURE_CHARS = 4_000


def append_capture(chat_id: str, text: str) -> dict:
  chat = safe_chat_id(chat_id)
  fact = str(text or "").strip()
  if not chat or chat != chat_id:
    raise ValueError("a capture needs the current chat id")
  if not fact:
    raise ValueError("a capture needs the fact to remember")
  if len(fact) > MAX_CAPTURE_CHARS:
    raise ValueError(
      f"a capture is one fact of at most {MAX_CAPTURE_CHARS} characters"
    )
  record = {
    "id": uuid.uuid4().hex,
    "at": datetime.now(UTC).isoformat(),
    "chat_id": chat,
    "text": fact,
  }
  with _state_lock():
    with CAPTURES.open("a", encoding="utf-8") as handle:
      handle.write(json.dumps(record, ensure_ascii=False) + "\n")
      handle.flush()
      os.fsync(handle.fileno())
  return record


def _read_captures() -> list[dict]:
  captures = []
  for item in read_jsonl(CAPTURES):
    if (
      isinstance(item.get("id"), str)
      and isinstance(item.get("chat_id"), str)
      and isinstance(item.get("text"), str)
    ):
      captures.append(item)
  return captures


def load_captures() -> list[dict]:
  """Return unconsumed captures in the order they were saved."""
  with _state_lock():
    return _read_captures()


def consume_captures(capture_ids: set[str]) -> None:
  """Remove captures the writer has handled; later captures stay queued."""
  if not capture_ids:
    return
  with _state_lock():
    remaining = [
      item for item in _read_captures() if item["id"] not in capture_ids
    ]
    _atomic_text(
      CAPTURES,
      "".join(json.dumps(item, ensure_ascii=False) + "\n" for item in remaining),
    )


def load_read_trace(chat_id: str) -> dict | None:
  """Read one bounded latest-per-chat trace without following links."""
  trace_id = safe_chat_id(chat_id)
  if not trace_id:
    return None
  value = _load_bounded_json(
    STATE / "read-trace" / f"{trace_id}.json", 262_144,
  )
  return (
    value if isinstance(value, dict) and value.get("schema") in {3, 4}
    else None
  )


def record_read(
  commit: str | None,
  question: str,
  files: list[str],
  chat_id: str = "",
  *,
  traversal: dict | None = None,
  status: str = "completed",
  reason: str | None = None,
  discovery_complete: bool = True,
  invocation_fingerprint: str | None = None,
) -> dict:
  """Record candidate discovery without claiming those bodies were delivered."""
  if status not in {"completed", "failed"}:
    raise ValueError("unsupported Memory read status")
  if not (
    isinstance(invocation_fingerprint, str)
    and _RECALL_EXECUTION_KEY_RE.fullmatch(invocation_fingerprint)
  ):
    invocation_fingerprint = None
  with _state_lock():
    # The per-turn execution lock is the primary single-flight boundary. This
    # latest-trace check makes telemetry idempotent too if a process exits
    # after recording the read but before publishing its reusable receipt.
    if invocation_fingerprint:
      previous = load_read_trace(chat_id)
      if (
        previous
        and previous.get("invocation_fingerprint") == invocation_fingerprint
        and previous.get("status") == status
      ):
        return previous
    safe_id = safe_chat_id(chat_id)
    read_id = uuid.uuid4().hex
    at = datetime.now(UTC).isoformat()
    trace = {
      "schema": 4,
      "read_id": read_id,
      "at": at,
      "commit": commit,
      "status": status,
      "chat_id": safe_id,
      "question": question[:8_000],
      "question_sha256": hashlib.sha256(question.encode("utf-8")).hexdigest(),
      "candidates": files if status == "completed" else [],
      "traversal": (
        traversal if status == "completed" and isinstance(traversal, dict) else {}
      ),
      "discovery_complete": discovery_complete is not False,
    }
    if invocation_fingerprint:
      trace["invocation_fingerprint"] = invocation_fingerprint
    if status == "failed":
      trace["reason"] = str(reason or "read_failed")[:80]
    # Keep one easy-to-inspect latest trace per chat, while the append-only
    # log retains every read for the nightly replay.
    trace_id = safe_id or read_id
    _atomic_text(
      STATE / "read-trace" / f"{trace_id}.json",
      json.dumps(trace, indent=2, sort_keys=True) + "\n",
    )
    # Failed attempts are operational evidence, not replayable reads. Keep the
    # latest per-chat receipt without feeding them into the nightly audit FIFO.
    if status == "failed":
      return trace
    log_path = STATE / "read-log" / f"{at[:10]}.jsonl"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("a", encoding="utf-8") as handle:
      handle.write(json.dumps(trace, ensure_ascii=False, sort_keys=True) + "\n")
      handle.flush()
      os.fsync(handle.fileno())
    return trace


def _merge_ranges(ranges: list[list[int]], start: int, end: int) -> list[list[int]]:
  merged: list[list[int]] = []
  for left, right in sorted([*ranges, [start, end]]):
    if not merged or left > merged[-1][1]:
      merged.append([left, right])
    else:
      merged[-1][1] = max(merged[-1][1], right)
  return merged


def load_read_delivery(read_id: str) -> dict | None:
  if not isinstance(read_id, str) or not _READ_ID_RE.fullmatch(read_id):
    return None
  value = _load_bounded_json(
    STATE / "read-delivery" / f"{read_id}.json",
    MAX_RECALL_EXECUTION_RECEIPT_BYTES,
  )
  return value if isinstance(value, dict) and value.get("schema") == 1 else None


def record_read_delivery(
  *,
  read_id: str,
  lookup_id: str,
  commit: str,
  candidates: list[dict],
  requested_paths: list[str],
  segments: list[dict],
) -> dict:
  """Idempotently record pinned byte delivery and count complete notes once."""
  if not _READ_ID_RE.fullmatch(str(read_id or "")):
    raise ValueError("invalid Memory read id")
  if not _RECALL_EXECUTION_KEY_RE.fullmatch(str(lookup_id or "")):
    raise ValueError("invalid Memory lookup id")
  if not _COMMIT_RE.fullmatch(str(commit or "")):
    raise ValueError("invalid Memory commit")
  if any(not isinstance(item, dict) for item in candidates):
    raise ValueError("invalid Memory delivery candidates")
  candidate_ids = {
    item.get("path"): item.get("id") for item in candidates
    if isinstance(item.get("path"), str) and isinstance(item.get("id"), str)
  }
  candidate_paths = list(candidate_ids)
  allowed = set(candidate_paths)
  if (
    len(candidate_ids) != len(candidates)
    or len(set(candidate_ids.values())) != len(candidates)
    or any(not _SAFE_REL.fullmatch(path) for path in candidate_paths)
    or any(not re.fullmatch(r"[a-z0-9][a-z0-9._-]*", node_id)
           for node_id in candidate_ids.values())
    or any(path not in allowed for path in requested_paths)
  ):
    raise ValueError("invalid Memory delivery paths")
  with _state_lock():
    state = load_read_delivery(read_id) or {
      "schema": 1,
      "read_id": read_id,
      "lookup_id": lookup_id,
      "commit": commit,
      "requested_files": [],
      "ranges": {},
      "fully_supplied_files": [],
    }
    if (
      state.get("lookup_id") != lookup_id
      or state.get("commit") != commit
    ):
      raise ValueError("Memory delivery identity mismatch")
    requested = list(state.get("requested_files") or [])
    for path in requested_paths:
      if path not in requested:
        requested.append(path)
    ranges = state.get("ranges") if isinstance(state.get("ranges"), dict) else {}
    totals: dict[str, int] = {}
    for segment in segments:
      path = segment.get("path") if isinstance(segment, dict) else None
      start = segment.get("start") if isinstance(segment, dict) else None
      end = segment.get("end") if isinstance(segment, dict) else None
      total = segment.get("total") if isinstance(segment, dict) else None
      if (
        path not in requested_paths
        or isinstance(start, bool) or not isinstance(start, int)
        or isinstance(end, bool) or not isinstance(end, int)
        or isinstance(total, bool) or not isinstance(total, int)
        or not (0 <= start <= end <= total <= MAX_NOTE_BYTES)
      ):
        raise ValueError("invalid Memory delivery segment")
      prior = ranges.get(path)
      if not isinstance(prior, list):
        prior = []
      ranges[path] = _merge_ranges(prior, start, end)
      totals[path] = total
    before = set(state.get("fully_supplied_files") or [])
    complete = set(before)
    for path, total in totals.items():
      if ranges.get(path) == [[0, total]]:
        complete.add(path)
    newly_complete = [path for path in candidate_paths if path in complete - before]
    if newly_complete:
      usage_path = STATE / "usage.json"
      try:
        usage = json.loads(usage_path.read_text(encoding="utf-8"))
      except (OSError, ValueError):
        usage = {}
      if not isinstance(usage, dict):
        usage = {}
      now = int(datetime.now(UTC).timestamp())
      cutoff = now - RECALL_EXECUTION_RETENTION_SECONDS
      usage = {
        key: value for key, value in usage.items()
        if not (
          isinstance(key, str)
          and key.startswith(_USAGE_DELIVERY_PREFIX)
          and (not isinstance(value, int) or value < cutoff)
        )
      }
      for path in newly_complete:
        node_id = candidate_ids[path]
        delivery_key = _USAGE_DELIVERY_PREFIX + hashlib.sha256(
          f"{read_id}\0{path}".encode("utf-8")
        ).hexdigest()
        if delivery_key in usage:
          continue
        usage[node_id] = int(usage.get(node_id, 0) or 0) + 1
        usage[delivery_key] = now
      _atomic_text(usage_path, json.dumps(usage, indent=2, sort_keys=True) + "\n")
    state.update({
      "requested_files": requested,
      "ranges": ranges,
      "fully_supplied_files": [
        path for path in candidate_paths if path in complete
      ],
      "updated_at": datetime.now(UTC).isoformat(),
    })
    _atomic_text(
      STATE / "read-delivery" / f"{read_id}.json",
      json.dumps(state, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
    )
    return state


def load_usage() -> dict[str, int]:
  try:
    value = json.loads((STATE / "usage.json").read_text(encoding="utf-8"))
  except (OSError, ValueError):
    return {}
  return {
    str(key): int(count) for key, count in value.items()
    if (
      isinstance(key, str)
      and not key.startswith(_USAGE_DELIVERY_PREFIX)
      and isinstance(count, int)
    )
  } if isinstance(value, dict) else {}


def main() -> int:
  if len(sys.argv) == 3 and sys.argv[1] == "rollback":
    print(json.dumps(rollback(sys.argv[2]), sort_keys=True))
    return 0
  sys.stderr.write("usage: memory_store.py rollback <40-character-commit>\n")
  return 2


if __name__ == "__main__":
  raise SystemExit(main())
