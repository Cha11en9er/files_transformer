"""Persistent shipment history: sources, workspace JSON, export ZIPs.

Shared site-wide store (no auth). Manual delete only — no TTL.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from zoneinfo import ZoneInfo

_DEFAULT_ROOT = Path(__file__).resolve().parents[2] / "data" / "history"
_MOSCOW = ZoneInfo("Europe/Moscow")
_SAFE_NAME = re.compile(r"[^\w.\-() +\u0400-\u04FF]+", re.UNICODE)


def history_root() -> Path:
    raw = (os.getenv("HISTORY_ROOT") or "").strip()
    root = Path(raw) if raw else _DEFAULT_ROOT
    root.mkdir(parents=True, exist_ok=True)
    return root


def _db_path() -> Path:
    return history_root() / "history.db"


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(_db_path()), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


@contextmanager
def _db() -> Iterator[sqlite3.Connection]:
    """Commit/rollback via connection context, then always close (Windows file locks)."""
    conn = _connect()
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def init_history_db() -> None:
    with _db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS shipments (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                profile_type TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                source_bytes INTEGER NOT NULL DEFAULT 0,
                export_bytes INTEGER NOT NULL DEFAULT 0,
                source_count INTEGER NOT NULL DEFAULT 0,
                export_count INTEGER NOT NULL DEFAULT 0,
                invoice_no TEXT NOT NULL DEFAULT ''
            )
            """
        )
        cols = {str(row[1]) for row in conn.execute("PRAGMA table_info(shipments)")}
        if "invoice_no" not in cols:
            conn.execute("ALTER TABLE shipments ADD COLUMN invoice_no TEXT NOT NULL DEFAULT ''")
        cols = {str(row[1]) for row in conn.execute("PRAGMA table_info(shipments)")}
        if "owner_user_id" not in cols:
            conn.execute("ALTER TABLE shipments ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT ''")
        if "owner_login" not in cols:
            conn.execute("ALTER TABLE shipments ADD COLUMN owner_login TEXT NOT NULL DEFAULT ''")
        cols = {str(row[1]) for row in conn.execute("PRAGMA table_info(shipments)")}
        if "firm_id" not in cols:
            conn.execute("ALTER TABLE shipments ADD COLUMN firm_id TEXT NOT NULL DEFAULT ''")
        if "firm_name" not in cols:
            conn.execute("ALTER TABLE shipments ADD COLUMN firm_name TEXT NOT NULL DEFAULT ''")


def _invoice_from_workspace(workspace: dict[str, Any] | None) -> str:
    header = (workspace or {}).get("header_fields") or {}
    return str(header.get("invoice_no") or "").strip()


def moscow_date(iso_utc: str) -> str:
    """Calendar date in Europe/Moscow as YYYY-MM-DD for filters."""
    text = (iso_utc or "").strip()
    if not text:
        return ""
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(_MOSCOW).strftime("%Y-%m-%d")


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def moscow_label(iso_utc: str) -> str:
    """Human datetime in Europe/Moscow for UI."""
    text = (iso_utc or "").strip()
    if not text:
        return ""
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return iso_utc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    local = dt.astimezone(_MOSCOW)
    return local.strftime("%d.%m.%Y %H:%M")


def _shipment_dir(shipment_id: str) -> Path:
    return history_root() / shipment_id


def _meta_path(shipment_id: str) -> Path:
    return _shipment_dir(shipment_id) / "meta.json"


def _workspace_path(shipment_id: str) -> Path:
    return _shipment_dir(shipment_id) / "workspace.json"


def _sources_dir(shipment_id: str) -> Path:
    return _shipment_dir(shipment_id) / "sources"


def _exports_dir(shipment_id: str) -> Path:
    return _shipment_dir(shipment_id) / "exports"


def _safe_filename(name: str) -> str:
    base = Path(str(name or "file").replace("\\", "/")).name or "file"
    cleaned = _SAFE_NAME.sub("_", base).strip(" ._") or "file"
    return cleaned[:180]


def _unique_name(folder: Path, name: str) -> str:
    candidate = _safe_filename(name)
    if not (folder / candidate).exists():
        return candidate
    stem = Path(candidate).stem
    suffix = Path(candidate).suffix
    for _ in range(50):
        alt = f"{stem}_{uuid.uuid4().hex[:6]}{suffix}"
        if not (folder / alt).exists():
            return alt
    return f"{stem}_{uuid.uuid4().hex}{suffix}"


def _dir_bytes(folder: Path) -> tuple[int, int]:
    if not folder.is_dir():
        return 0, 0
    total = 0
    count = 0
    for path in folder.rglob("*"):
        if path.is_file():
            try:
                total += path.stat().st_size
            except OSError:
                continue
            count += 1
    return total, count


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2, default=str), encoding="utf-8")


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _refresh_sizes(shipment_id: str) -> dict[str, int]:
    src_bytes, src_count = _dir_bytes(_sources_dir(shipment_id))
    exp_bytes, exp_count = _dir_bytes(_exports_dir(shipment_id))
    with _db() as conn:
        conn.execute(
            """
            UPDATE shipments
            SET source_bytes = ?, export_bytes = ?, source_count = ?, export_count = ?
            WHERE id = ?
            """,
            (src_bytes, exp_bytes, src_count, exp_count, shipment_id),
        )
        conn.commit()
    return {
        "source_bytes": src_bytes,
        "export_bytes": exp_bytes,
        "source_count": src_count,
        "export_count": exp_count,
    }


def _list_files(folder: Path, kind: str) -> list[dict[str, Any]]:
    if not folder.is_dir():
        return []
    out: list[dict[str, Any]] = []
    for path in sorted(folder.iterdir(), key=lambda p: p.name.lower()):
        if not path.is_file():
            continue
        try:
            size = path.stat().st_size
            mtime = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc)
        except OSError:
            continue
        out.append(
            {
                "kind": kind,
                "name": path.name,
                "bytes": size,
                "updated_at": _iso(mtime),
                "updated_at_moscow": moscow_label(_iso(mtime)),
            }
        )
    return out


def create_draft(
    *,
    title: str,
    profile_type: str,
    workspace: dict[str, Any],
    sources: list[tuple[Path, str]],
    catalog_names: set[str] | None = None,
    shipment_id: str | None = None,
    owner_user_id: str = "",
    owner_login: str = "",
) -> str:
    """Copy source files and write workspace. Returns history id."""
    init_history_db()
    sid = (shipment_id or str(uuid.uuid4())).strip() or str(uuid.uuid4())
    now = _iso(_utc_now())
    root = _shipment_dir(sid)
    if root.exists():
        raise FileExistsError(f"history entry already exists: {sid}")
    sources_dir = _sources_dir(sid)
    exports_dir = _exports_dir(sid)
    sources_dir.mkdir(parents=True, exist_ok=False)
    exports_dir.mkdir(parents=True, exist_ok=True)

    catalog = {str(n).lower() for n in (catalog_names or set())}
    copied: list[dict[str, Any]] = []
    for src, display in sources:
        path = Path(src)
        if not path.is_file():
            continue
        name = _unique_name(sources_dir, display or path.name)
        target = sources_dir / name
        shutil.copy2(path, target)
        is_catalog = Path(str(display or path.name).replace("\\", "/")).name.lower() in catalog
        copied.append({"name": name, "original": Path(str(display or path.name).replace("\\", "/")).name, "catalog": is_catalog})

    title_text = (title or "").strip() or "поставка"
    profile = str(profile_type or "").strip() or "18233"
    invoice_no = _invoice_from_workspace(workspace)
    meta = {
        "id": sid,
        "title": title_text,
        "profile_type": profile,
        "invoice_no": invoice_no,
        "created_at": now,
        "updated_at": now,
        "sources": copied,
        "export_version": 0,
        "owner_user_id": owner_user_id or "",
        "owner_login": owner_login or "",
    }
    _write_json(_meta_path(sid), meta)
    ws = dict(workspace or {})
    ws["history_id"] = sid
    ws["title"] = title_text
    _write_json(_workspace_path(sid), ws)

    sizes = _dir_bytes(sources_dir)
    with _db() as conn:
        conn.execute(
            """
            INSERT INTO shipments (
                id, title, profile_type, created_at, updated_at,
                source_bytes, export_bytes, source_count, export_count, invoice_no,
                owner_user_id, owner_login
            ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?)
            """,
            (
                sid,
                title_text,
                profile,
                now,
                now,
                sizes[0],
                sizes[1],
                invoice_no,
                owner_user_id or "",
                owner_login or "",
            ),
        )
    return sid


def shipment_updated_at(shipment_id: str) -> str:
    sid = str(shipment_id or "").strip()
    if not sid:
        return ""
    init_history_db()
    with _db() as conn:
        row = conn.execute("SELECT updated_at FROM shipments WHERE id = ?", (sid,)).fetchone()
    return str(row["updated_at"] if row else "") or ""


def list_shipments(*, owner_user_id: str | None = None) -> list[dict[str, Any]]:
    """owner_user_id None = all rows (admin). A string limits to that owner."""
    init_history_db()
    sql = """
            SELECT id, title, profile_type, created_at, updated_at,
                   source_bytes, export_bytes, source_count, export_count, invoice_no,
                   owner_user_id, owner_login, firm_id, firm_name
            FROM shipments
        """
    args: tuple[Any, ...] = ()
    if owner_user_id is not None:
        sql += " WHERE owner_user_id = ?"
        args = (owner_user_id,)
    sql += " ORDER BY updated_at DESC"
    with _db() as conn:
        rows = conn.execute(sql, args).fetchall()
    out: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        item["created_at_moscow"] = moscow_label(item["created_at"])
        item["updated_at_moscow"] = moscow_label(item["updated_at"])
        item["updated_date_moscow"] = moscow_date(item["updated_at"])
        item["created_date_moscow"] = moscow_date(item["created_at"])
        item["invoice_no"] = str(item.get("invoice_no") or "")
        item["owner_user_id"] = str(item.get("owner_user_id") or "")
        item["owner_login"] = str(item.get("owner_login") or "")
        item["owner_unknown"] = not item["owner_user_id"]
        item["firm_id"] = str(item.get("firm_id") or "")
        item["firm_name"] = str(item.get("firm_name") or "")
        item["total_bytes"] = int(item["source_bytes"] or 0) + int(item["export_bytes"] or 0)
        out.append(item)
    return out


def get_shipment(shipment_id: str) -> dict[str, Any] | None:
    init_history_db()
    sid = str(shipment_id or "").strip()
    if not sid or not _shipment_dir(sid).is_dir():
        return None
    with _db() as conn:
        row = conn.execute("SELECT * FROM shipments WHERE id = ?", (sid,)).fetchone()
    if row is None:
        # Disk orphan: rebuild index row from meta if possible
        meta_path = _meta_path(sid)
        if not meta_path.is_file():
            return None
        meta = _read_json(meta_path)
        sizes = _refresh_sizes(sid)
        with _db() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO shipments (
                    id, title, profile_type, created_at, updated_at,
                    source_bytes, export_bytes, source_count, export_count, invoice_no,
                    owner_user_id, owner_login, firm_id, firm_name
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    sid,
                    meta.get("title") or "поставка",
                    meta.get("profile_type") or "18233",
                    meta.get("created_at") or _iso(_utc_now()),
                    meta.get("updated_at") or _iso(_utc_now()),
                    sizes["source_bytes"],
                    sizes["export_bytes"],
                    sizes["source_count"],
                    sizes["export_count"],
                    str(meta.get("invoice_no") or ""),
                    str(meta.get("owner_user_id") or ""),
                    str(meta.get("owner_login") or ""),
                    str(meta.get("firm_id") or ""),
                    str(meta.get("firm_name") or ""),
                ),
            )
            row = conn.execute("SELECT * FROM shipments WHERE id = ?", (sid,)).fetchone()
    assert row is not None
    meta = _read_json(_meta_path(sid)) if _meta_path(sid).is_file() else {}
    workspace = None
    if _workspace_path(sid).is_file():
        try:
            workspace = _read_json(_workspace_path(sid))
        except (OSError, json.JSONDecodeError):
            workspace = None
    item = dict(row)
    item["owner_user_id"] = str(item.get("owner_user_id") or meta.get("owner_user_id") or "")
    item["owner_login"] = str(item.get("owner_login") or meta.get("owner_login") or "")
    item["owner_unknown"] = not item["owner_user_id"]
    item["firm_id"] = str(item.get("firm_id") or meta.get("firm_id") or "")
    item["firm_name"] = str(item.get("firm_name") or meta.get("firm_name") or "")
    item["created_at_moscow"] = moscow_label(item["created_at"])
    item["updated_at_moscow"] = moscow_label(item["updated_at"])
    item["updated_date_moscow"] = moscow_date(item["updated_at"])
    item["created_date_moscow"] = moscow_date(item["created_at"])
    if not item.get("invoice_no") and workspace:
        item["invoice_no"] = _invoice_from_workspace(workspace)
    item["total_bytes"] = int(item["source_bytes"] or 0) + int(item["export_bytes"] or 0)
    item["meta"] = meta
    item["sources"] = _list_files(_sources_dir(sid), "sources")
    item["exports"] = _list_files(_exports_dir(sid), "exports")
    item["workspace"] = workspace
    return item


def shipments_with_firm(firm_id: str) -> int:
    init_history_db()
    fid = str(firm_id or "").strip()
    if not fid:
        return 0
    with _db() as conn:
        row = conn.execute("SELECT COUNT(*) AS n FROM shipments WHERE firm_id = ?", (fid,)).fetchone()
    return int(row["n"] if row else 0)


def bind_firm(shipment_id: str, firm_id: str, firm_name: str) -> dict[str, Any] | None:
    """Привязать одну фирму к инвойсу. updated_at и workspace.json не меняются."""
    sid = str(shipment_id or "").strip()
    if not sid or get_shipment(sid) is None:
        return None
    fid = str(firm_id or "").strip()
    name = str(firm_name or "").strip()
    meta_path = _meta_path(sid)
    meta = _read_json(meta_path) if meta_path.is_file() else {"id": sid}
    meta["firm_id"] = fid
    meta["firm_name"] = name
    _write_json(meta_path, meta)
    with _db() as conn:
        conn.execute(
            "UPDATE shipments SET firm_id = ?, firm_name = ? WHERE id = ?",
            (fid, name, sid),
        )
    return get_shipment(sid)


_CLASSIFICATION_KEYS = ("rate_basis", "rate_date", "rate_value", "rate_code", "accept_status", "template_id")


def _classification_path(shipment_id: str) -> Path:
    return _shipment_dir(shipment_id) / "classification.json"


def get_classification(shipment_id: str) -> dict[str, str]:
    blank = {key: "" for key in _CLASSIFICATION_KEYS}
    path = _classification_path(shipment_id)
    if not path.is_file():
        return blank
    try:
        raw = _read_json(path)
    except (OSError, json.JSONDecodeError):
        return blank
    if not isinstance(raw, dict):
        return blank
    for key in _CLASSIFICATION_KEYS:
        blank[key] = str(raw.get(key) or "")
    return blank


def save_classification(shipment_id: str, patch: dict[str, Any]) -> dict[str, str] | None:
    """Боковой файл поставки. Историю строк и updated_at не двигает."""
    sid = str(shipment_id or "").strip()
    if not sid or get_shipment(sid) is None:
        return None
    current = get_classification(sid)
    for key in _CLASSIFICATION_KEYS:
        if key in patch:
            current[key] = str(patch.get(key) or "").strip()
    _write_json(_classification_path(sid), current)
    return current


def _permits_dir(shipment_id: str) -> Path:
    return _shipment_dir(shipment_id) / "permits"


def list_permits(shipment_id: str) -> list[dict[str, Any]]:
    return _list_files(_permits_dir(shipment_id), "permits")


def save_permit(shipment_id: str, filename: str, data: bytes) -> dict[str, Any] | None:
    sid = str(shipment_id or "").strip()
    if not sid or get_shipment(sid) is None:
        return None
    folder = _permits_dir(sid)
    folder.mkdir(parents=True, exist_ok=True)
    name = _unique_name(folder, filename)
    target = folder / name
    target.write_bytes(data)
    return {"name": name, "bytes": len(data)}


def delete_permit(shipment_id: str, name: str) -> bool:
    sid = str(shipment_id or "").strip()
    file_name = Path(str(name or "").replace("\\", "/")).name
    if not sid or not file_name or file_name in {".", ".."}:
        return False
    folder = _permits_dir(sid)
    path = (folder / file_name).resolve()
    try:
        path.relative_to(folder.resolve())
    except ValueError:
        return False
    if not path.is_file():
        return False
    path.unlink(missing_ok=True)
    return True


def resolve_permit(shipment_id: str, name: str) -> Path | None:
    sid = str(shipment_id or "").strip()
    file_name = Path(str(name or "").replace("\\", "/")).name
    if not sid or not file_name or file_name in {".", ".."}:
        return None
    folder = _permits_dir(sid)
    path = (folder / file_name).resolve()
    try:
        path.relative_to(folder.resolve())
    except ValueError:
        return None
    if not path.is_file():
        return None
    return path


def iter_workspace_items() -> list[tuple[str, str, list[dict[str, Any]]]]:
    """Все сохранённые строки поставок: id, название, items. Для подсказки из архива."""
    init_history_db()
    found: list[tuple[str, str, list[dict[str, Any]]]] = []
    with _db() as conn:
        rows = conn.execute("SELECT id, title FROM shipments").fetchall()
    for row in rows:
        sid = str(row["id"])
        path = _workspace_path(sid)
        if not path.is_file():
            continue
        try:
            if path.stat().st_size > 8_000_000:
                continue
            workspace = _read_json(path)
        except (OSError, json.JSONDecodeError):
            continue
        items = workspace.get("items") if isinstance(workspace, dict) else None
        if not isinstance(items, list):
            continue
        found.append((sid, str(row["title"] or ""), [item for item in items if isinstance(item, dict)]))
    return found


def rename_shipment(shipment_id: str, title: str) -> dict[str, Any] | None:
    sid = str(shipment_id or "").strip()
    title_text = (title or "").strip()
    if not sid or not title_text:
        return None
    if get_shipment(sid) is None:
        return None
    now = _iso(_utc_now())
    meta_path = _meta_path(sid)
    meta = _read_json(meta_path) if meta_path.is_file() else {"id": sid}
    meta["title"] = title_text
    meta["updated_at"] = now
    _write_json(meta_path, meta)
    if _workspace_path(sid).is_file():
        try:
            ws = _read_json(_workspace_path(sid))
            ws["title"] = title_text
            _write_json(_workspace_path(sid), ws)
        except (OSError, json.JSONDecodeError):
            pass
    with _db() as conn:
        conn.execute(
            "UPDATE shipments SET title = ?, updated_at = ? WHERE id = ?",
            (title_text, now, sid),
        )
        conn.commit()
    return get_shipment(sid)


class HistoryConflictError(Exception):
    """Someone else already saved this history row."""

    def __init__(self, shipment_id: str, updated_at: str, title: str = "") -> None:
        self.shipment_id = shipment_id
        self.updated_at = updated_at
        self.title = title
        super().__init__(f"conflict:{shipment_id}")


def save_workspace(
    shipment_id: str,
    workspace: dict[str, Any],
    *,
    title: str | None = None,
    base_updated_at: str | None = None,
    force: bool = False,
) -> dict[str, Any] | None:
    sid = str(shipment_id or "").strip()
    if not sid or get_shipment(sid) is None:
        return None
    with _db() as conn:
        row = conn.execute("SELECT updated_at, title FROM shipments WHERE id = ?", (sid,)).fetchone()
    current_updated = str(row["updated_at"] if row else "") or ""
    current_title = str(row["title"] if row else "") or ""
    expected = (base_updated_at or "").strip()
    if expected and not force and current_updated and expected != current_updated:
        raise HistoryConflictError(sid, current_updated, current_title)
    now = _iso(_utc_now())
    ws = dict(workspace or {})
    ws["history_id"] = sid
    title_text = (title if title is not None else ws.get("title") or "").strip()
    if title_text:
        ws["title"] = title_text
    invoice_no = _invoice_from_workspace(ws)
    _write_json(_workspace_path(sid), ws)
    meta_path = _meta_path(sid)
    meta = _read_json(meta_path) if meta_path.is_file() else {"id": sid}
    if title_text:
        meta["title"] = title_text
    meta["invoice_no"] = invoice_no
    meta["updated_at"] = now
    _write_json(meta_path, meta)
    with _db() as conn:
        if title_text:
            conn.execute(
                "UPDATE shipments SET title = ?, invoice_no = ?, updated_at = ? WHERE id = ?",
                (title_text, invoice_no, now, sid),
            )
        else:
            conn.execute(
                "UPDATE shipments SET invoice_no = ?, updated_at = ? WHERE id = ?",
                (invoice_no, now, sid),
            )
    return get_shipment(sid)


def store_export_zip(shipment_id: str, data: bytes, *, filename: str | None = None) -> dict[str, Any] | None:
    sid = str(shipment_id or "").strip()
    if not sid or get_shipment(sid) is None:
        return None
    exports = _exports_dir(sid)
    exports.mkdir(parents=True, exist_ok=True)
    meta_path = _meta_path(sid)
    meta = _read_json(meta_path) if meta_path.is_file() else {"id": sid}
    version = int(meta.get("export_version") or 0) + 1
    stamp = _utc_now().strftime("%Y%m%dT%H%M%SZ")
    hint = _safe_filename(filename or "export.zip")
    if not hint.lower().endswith(".zip"):
        hint = f"{Path(hint).stem}.zip"
    name = f"v{version:03d}_{stamp}_{hint}"
    target = exports / name
    target.write_bytes(data)
    now = _iso(_utc_now())
    meta["export_version"] = version
    meta["updated_at"] = now
    meta["last_export"] = name
    _write_json(meta_path, meta)
    with _db() as conn:
        conn.execute("UPDATE shipments SET updated_at = ? WHERE id = ?", (now, sid))
        conn.commit()
    _refresh_sizes(sid)
    return {
        "name": name,
        "bytes": len(data),
        "updated_at": now,
        "updated_at_moscow": moscow_label(now),
        "kind": "exports",
    }


def resolve_file(shipment_id: str, kind: str, name: str) -> Path | None:
    sid = str(shipment_id or "").strip()
    file_name = Path(str(name or "").replace("\\", "/")).name
    if not sid or not file_name or file_name in {".", ".."}:
        return None
    kind_key = str(kind or "").strip().lower()
    if kind_key in {"source", "sources"}:
        folder = _sources_dir(sid)
    elif kind_key in {"export", "exports"}:
        folder = _exports_dir(sid)
    else:
        return None
    path = (folder / file_name).resolve()
    try:
        path.relative_to(folder.resolve())
    except ValueError:
        return None
    if not path.is_file():
        return None
    return path


def delete_file(shipment_id: str, kind: str, name: str) -> bool:
    path = resolve_file(shipment_id, kind, name)
    if path is None:
        return False
    path.unlink(missing_ok=True)
    sid = str(shipment_id).strip()
    now = _iso(_utc_now())
    with _db() as conn:
        conn.execute("UPDATE shipments SET updated_at = ? WHERE id = ?", (now, sid))
        conn.commit()
    _refresh_sizes(sid)
    meta_path = _meta_path(sid)
    if meta_path.is_file():
        try:
            meta = _read_json(meta_path)
            meta["updated_at"] = now
            _write_json(meta_path, meta)
        except (OSError, json.JSONDecodeError):
            pass
    return True


def delete_shipment(shipment_id: str) -> bool:
    sid = str(shipment_id or "").strip()
    if not sid:
        return False
    root = _shipment_dir(sid)
    existed = root.is_dir()
    with _db() as conn:
        conn.execute("DELETE FROM shipments WHERE id = ?", (sid,))
        conn.commit()
    if existed:
        shutil.rmtree(root, ignore_errors=True)
    return existed


def total_disk_bytes() -> int:
    init_history_db()
    with _db() as conn:
        row = conn.execute(
            "SELECT COALESCE(SUM(source_bytes + export_bytes), 0) AS total FROM shipments"
        ).fetchone()
    return int(row["total"] if row else 0)
