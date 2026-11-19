"""Saved export column schemes: набор и порядок столбцов по ролям.

Схема управляет только уже распознанными данными: она двигает, прячет и
добавляет столбцы выхода, но не учит разбор новым полям. Рабочий видит свои
схемы, админ — все. Хранится в SQLite рядом с остальными данными сайта.
"""

from __future__ import annotations

import json
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

_DEFAULT_ROOT = Path(__file__).resolve().parents[2] / "data" / "schemes"


def schemes_root() -> Path:
    raw = (os.getenv("SCHEMES_ROOT") or "").strip()
    root = Path(raw) if raw else _DEFAULT_ROOT
    root.mkdir(parents=True, exist_ok=True)
    return root


def _db_path() -> Path:
    return schemes_root() / "schemes.db"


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


def init_schemes_db() -> None:
    with _db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS schemes (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                profile_type TEXT NOT NULL,
                layout TEXT NOT NULL DEFAULT '{}',
                owner_user_id TEXT NOT NULL DEFAULT '',
                owner_login TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _row_to_scheme(row: sqlite3.Row) -> dict[str, Any]:
    try:
        layout = json.loads(row["layout"] or "{}")
    except ValueError:
        layout = {}
    return {
        "id": str(row["id"]),
        "name": str(row["name"]),
        "profile_type": str(row["profile_type"]),
        "column_layout": layout,
        "owner_user_id": str(row["owner_user_id"]),
        "owner_login": str(row["owner_login"]),
        "created_at": str(row["created_at"]),
        "updated_at": str(row["updated_at"]),
    }


def list_schemes(*, owner_user_id: str | None = None, profile_type: str | None = None) -> list[dict[str, Any]]:
    """owner_user_id None — все схемы (админ); строка — только свои."""
    query = "SELECT * FROM schemes"
    clauses: list[str] = []
    params: list[str] = []
    if owner_user_id is not None:
        clauses.append("owner_user_id = ?")
        params.append(owner_user_id)
    if profile_type:
        clauses.append("profile_type = ?")
        params.append(profile_type)
    if clauses:
        query += " WHERE " + " AND ".join(clauses)
    query += " ORDER BY lower(name), created_at"
    with _db() as conn:
        rows = conn.execute(query, params).fetchall()
    return [_row_to_scheme(row) for row in rows]


def get_scheme(scheme_id: str) -> dict[str, Any] | None:
    with _db() as conn:
        row = conn.execute("SELECT * FROM schemes WHERE id = ?", (str(scheme_id),)).fetchone()
    return _row_to_scheme(row) if row else None


def create_scheme(
    *,
    name: str,
    profile_type: str,
    column_layout: dict[str, Any],
    user: dict[str, Any],
) -> dict[str, Any]:
    now = _utc_now()
    scheme_id = str(uuid.uuid4())
    with _db() as conn:
        conn.execute(
            """
            INSERT INTO schemes (id, name, profile_type, layout, owner_user_id, owner_login, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                scheme_id,
                str(name),
                str(profile_type),
                json.dumps(column_layout or {}, ensure_ascii=False),
                str(user.get("id") or ""),
                str(user.get("login") or ""),
                now,
                now,
            ),
        )
    return get_scheme(scheme_id) or {}


def update_scheme(
    scheme_id: str,
    *,
    name: str | None = None,
    column_layout: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    sets: list[str] = []
    params: list[Any] = []
    if name is not None:
        sets.append("name = ?")
        params.append(str(name))
    if column_layout is not None:
        sets.append("layout = ?")
        params.append(json.dumps(column_layout, ensure_ascii=False))
    if not sets:
        return get_scheme(scheme_id)
    sets.append("updated_at = ?")
    params.append(_utc_now())
    params.append(str(scheme_id))
    with _db() as conn:
        conn.execute(f"UPDATE schemes SET {', '.join(sets)} WHERE id = ?", params)
    return get_scheme(scheme_id)


def delete_scheme(scheme_id: str) -> bool:
    with _db() as conn:
        cursor = conn.execute("DELETE FROM schemes WHERE id = ?", (str(scheme_id),))
        return cursor.rowcount > 0


def can_edit(user: dict[str, Any], scheme: dict[str, Any] | None) -> bool:
    """Править и удалять может автор схемы или админ."""
    if scheme is None:
        return False
    if user.get("role") == "admin":
        return True
    return str(scheme.get("owner_user_id") or "") == str(user.get("id") or "")
