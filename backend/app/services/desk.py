"""Справочники второй части: фирмы, ставки, шаблоны шапки, курс, архивный поиск.

Отдельный sqlite. Поставки, журнал и файлы истории здесь не удаляются.
"""

from __future__ import annotations

import os
import re
import sqlite3
import uuid
import xml.etree.ElementTree as ET
from contextlib import contextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from urllib.request import urlopen

from app.services.export_style import is_total_label
from app.services.history_store import iter_workspace_items

_DEFAULT_ROOT = Path(__file__).resolve().parents[2] / "data" / "catalog"
_HS_DIGITS = re.compile(r"\d+")
_ACCEPT = {"", "review", "rework", "accepted"}
_BASIS = {"", "calc", "dt"}


class DeskError(Exception):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


def catalog_root() -> Path:
    raw = (os.getenv("CATALOG_ROOT") or "").strip()
    root = Path(raw) if raw else _DEFAULT_ROOT
    root.mkdir(parents=True, exist_ok=True)
    return root


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(catalog_root() / "catalog.db"), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


@contextmanager
def _db() -> Iterator[sqlite3.Connection]:
    conn = _connect()
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def init_db() -> None:
    with _db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS firms (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS duty_rates (
                code TEXT PRIMARY KEY,
                duty TEXT NOT NULL DEFAULT '',
                vat TEXT NOT NULL DEFAULT '',
                excise TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL,
                updated_by TEXT NOT NULL DEFAULT ''
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS doc_templates (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                firm_id TEXT NOT NULL DEFAULT '',
                cargo_note TEXT NOT NULL DEFAULT '',
                header_text TEXT NOT NULL DEFAULT '',
                footer_text TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL
            )
            """
        )


def hs_digits(value: object) -> str:
    return "".join(_HS_DIGITS.findall(str(value or "")))


def _firm_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "email": row["email"],
        "mail_enabled": False,
        "created_at": row["created_at"],
    }


def list_firms() -> list[dict[str, Any]]:
    init_db()
    with _db() as conn:
        rows = conn.execute("SELECT * FROM firms ORDER BY name COLLATE NOCASE").fetchall()
    return [_firm_row(row) for row in rows]


def get_firm(firm_id: str) -> dict[str, Any] | None:
    init_db()
    fid = str(firm_id or "").strip()
    if not fid:
        return None
    with _db() as conn:
        row = conn.execute("SELECT * FROM firms WHERE id = ?", (fid,)).fetchone()
    return _firm_row(row) if row else None


def create_firm(*, name: str, email: str = "") -> dict[str, Any]:
    init_db()
    title = " ".join(str(name or "").split())
    if not title:
        raise DeskError("Укажи название фирмы")
    firm_id = str(uuid.uuid4())
    mail = str(email or "").strip()
    with _db() as conn:
        conn.execute(
            "INSERT INTO firms (id, name, email, created_at) VALUES (?, ?, ?, ?)",
            (firm_id, title, mail, _now()),
        )
    firm = get_firm(firm_id)
    assert firm is not None
    return firm


def update_firm(firm_id: str, *, name: str | None = None, email: str | None = None) -> dict[str, Any]:
    firm = get_firm(firm_id)
    if firm is None:
        raise DeskError("Фирма не найдена", 404)
    title = firm["name"] if name is None else " ".join(str(name).split())
    if not title:
        raise DeskError("Укажи название фирмы")
    mail = firm["email"] if email is None else str(email or "").strip()
    with _db() as conn:
        conn.execute("UPDATE firms SET name = ?, email = ? WHERE id = ?", (title, mail, firm["id"]))
    fresh = get_firm(firm["id"])
    assert fresh is not None
    return fresh


def delete_firm(firm_id: str) -> None:
    firm = get_firm(firm_id)
    if firm is None:
        raise DeskError("Фирма не найдена", 404)
    from app.services.history_store import shipments_with_firm

    if shipments_with_firm(firm["id"]):
        raise DeskError("К фирме привязаны поставки. Сначала сними привязку.", 409)
    with _db() as conn:
        conn.execute("DELETE FROM firms WHERE id = ?", (firm["id"],))


def list_rates() -> list[dict[str, Any]]:
    init_db()
    with _db() as conn:
        rows = conn.execute("SELECT * FROM duty_rates ORDER BY code").fetchall()
    return [dict(row) for row in rows]


def rates_by_code() -> dict[str, dict[str, Any]]:
    return {str(row["code"]): row for row in list_rates()}


def upsert_rate(*, code: str, duty: str = "", vat: str = "", excise: str = "", updated_by: str = "") -> dict[str, Any]:
    init_db()
    digits = hs_digits(code)
    if len(digits) < 4:
        raise DeskError("Код ТН ВЭД — это цифры, не короче 4 знаков")
    with _db() as conn:
        conn.execute(
            """
            INSERT INTO duty_rates (code, duty, vat, excise, updated_at, updated_by)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(code) DO UPDATE SET
                duty = excluded.duty,
                vat = excluded.vat,
                excise = excluded.excise,
                updated_at = excluded.updated_at,
                updated_by = excluded.updated_by
            """,
            (digits, str(duty or "").strip(), str(vat or "").strip(), str(excise or "").strip(), _now(), updated_by),
        )
        row = conn.execute("SELECT * FROM duty_rates WHERE code = ?", (digits,)).fetchone()
    return dict(row)


def delete_rate(code: str) -> None:
    init_db()
    digits = hs_digits(code)
    with _db() as conn:
        cur = conn.execute("DELETE FROM duty_rates WHERE code = ?", (digits,))
    if cur.rowcount == 0:
        raise DeskError("Кода нет в справочнике", 404)


def _line_text(item: dict[str, Any]) -> tuple[str, str, str, str]:
    customs = item.get("customs_data") if isinstance(item.get("customs_data"), dict) else {}
    commercial = item.get("commercial_data") if isinstance(item.get("commercial_data"), dict) else {}
    article = str(item.get("article") or customs.get("article") or "").strip()
    model = str(item.get("model") or customs.get("model") or commercial.get("model") or "").strip()
    description = " ".join(
        str(customs.get(key) or "")
        for key in ("description_ru", "description", "description_en")
    ).strip()
    code = hs_digits(customs.get("tnved_code") or customs.get("hs_code") or item.get("hs_code"))
    return article, model, description, code


def goods_lines(items: list[Any] | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for index, item in enumerate(items or []):
        if not isinstance(item, dict):
            continue
        article, model, description, code = _line_text(item)
        if is_total_label(article) or is_total_label(description):
            continue
        commercial = item.get("commercial_data") if isinstance(item.get("commercial_data"), dict) else {}
        packing = item.get("packing_data") if isinstance(item.get("packing_data"), dict) else {}
        qty = commercial.get("qty")
        has_qty = qty not in (None, "", 0) or packing.get("rolls") not in (None, "", 0)
        if not (article or model or description or code or has_qty):
            continue
        out.append(
            {
                "index": index,
                "item_id": str(item.get("id") or ""),
                "article": article,
                "model": model,
                "description": description,
                "hs_code": code,
            }
        )
    return out


def review_lines(items: list[Any] | None, book: dict[str, dict[str, Any]] | None = None) -> dict[str, Any]:
    """Пустой код или код вне справочника не даёт акцептовать инвойс."""
    rates = book if book is not None else rates_by_code()
    rows: list[dict[str, Any]] = []
    problems = 0
    for line in goods_lines(items):
        code = line["hs_code"]
        rate = rates.get(code) if code else None
        problem = ""
        if not code:
            problem = "нет кода ТН ВЭД"
        elif rate is None:
            problem = "кода нет в справочнике ставок"
        if problem:
            problems += 1
        rows.append(
            {
                **line,
                "duty": "" if rate is None else str(rate.get("duty") or ""),
                "vat": "" if rate is None else str(rate.get("vat") or ""),
                "excise": "" if rate is None else str(rate.get("excise") or ""),
                "problem": problem,
            }
        )
    return {
        "lines": rows,
        "problem_count": problems,
        "can_accept": problems == 0 and len(rows) > 0,
    }


def normalize_status(value: str) -> str:
    status = str(value or "").strip()
    if status not in _ACCEPT:
        raise DeskError("Статус: проверка, доработка или акцепт")
    return status


def normalize_basis(value: str) -> str:
    basis = str(value or "").strip()
    if basis not in _BASIS:
        raise DeskError("Курс берётся на дату расчёта или на дату ДТ")
    return basis


def _norm_key(value: str) -> str:
    return " ".join(str(value or "").casefold().split())


def archive_matches(
    *,
    article: str = "",
    model: str = "",
    description: str = "",
    hs_code: str = "",
    exclude_id: str = "",
    limit: int = 15,
) -> list[dict[str, Any]]:
    want_article = _norm_key(article)
    want_model = _norm_key(model)
    want_desc = _norm_key(description)
    want_code = hs_digits(hs_code)
    if not any((want_article, want_model, want_desc, want_code)):
        return []
    hits: list[dict[str, Any]] = []
    for sid, title, items in iter_workspace_items():
        if sid == exclude_id:
            continue
        for line in goods_lines(items):
            keys = {
                "article": want_article and _norm_key(line["article"]) == want_article,
                "model": want_model and _norm_key(line["model"]) == want_model,
                "description": want_desc and _norm_key(line["description"]) == want_desc,
                "hs_code": want_code and line["hs_code"] == want_code,
            }
            matched = [name for name, ok in keys.items() if ok]
            if not matched:
                continue
            hits.append(
                {
                    "shipment_id": sid,
                    "title": title,
                    "article": line["article"],
                    "model": line["model"],
                    "description": line["description"],
                    "hs_code": line["hs_code"],
                    "matched": matched,
                }
            )
            if len(hits) >= limit:
                return hits
    return hits


def list_templates() -> list[dict[str, Any]]:
    init_db()
    with _db() as conn:
        rows = conn.execute("SELECT * FROM doc_templates ORDER BY name COLLATE NOCASE").fetchall()
    return [dict(row) for row in rows]


def save_template(payload: dict[str, Any], template_id: str = "") -> dict[str, Any]:
    init_db()
    name = " ".join(str(payload.get("name") or "").split())
    if not name:
        raise DeskError("Укажи название шаблона")
    tid = str(template_id or payload.get("id") or "").strip() or str(uuid.uuid4())
    row = (
        tid,
        name,
        str(payload.get("firm_id") or "").strip(),
        str(payload.get("cargo_note") or "").strip(),
        str(payload.get("header_text") or "").strip(),
        str(payload.get("footer_text") or "").strip(),
        _now(),
    )
    with _db() as conn:
        conn.execute(
            """
            INSERT INTO doc_templates (id, name, firm_id, cargo_note, header_text, footer_text, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                firm_id = excluded.firm_id,
                cargo_note = excluded.cargo_note,
                header_text = excluded.header_text,
                footer_text = excluded.footer_text,
                updated_at = excluded.updated_at
            """,
            row,
        )
        saved = conn.execute("SELECT * FROM doc_templates WHERE id = ?", (tid,)).fetchone()
    return dict(saved)


def delete_template(template_id: str) -> None:
    init_db()
    with _db() as conn:
        cur = conn.execute("DELETE FROM doc_templates WHERE id = ?", (str(template_id or "").strip(),))
    if cur.rowcount == 0:
        raise DeskError("Шаблон не найден", 404)


def parse_cbr_xml(xml_text: str, currency: str) -> dict[str, Any]:
    code = str(currency or "").strip().upper()
    if not code or code == "RUB":
        raise DeskError("Для рубля курс не нужен")
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError as exc:
        raise DeskError("Сайт ЦБ вернул не XML") from exc
    for node in root.findall("Valute"):
        char = (node.findtext("CharCode") or "").strip().upper()
        if char != code:
            continue
        nominal_raw = (node.findtext("Nominal") or "1").replace(",", ".")
        value_raw = (node.findtext("Value") or "").replace(",", ".")
        try:
            nominal = float(nominal_raw)
            value = float(value_raw)
        except ValueError as exc:
            raise DeskError("Курс ЦБ не разобрался") from exc
        if nominal <= 0:
            raise DeskError("Курс ЦБ не разобрался")
        per_unit = value / nominal
        return {
            "currency": code,
            "nominal": nominal,
            "value": value,
            "per_unit": round(per_unit, 6),
            "text": f"{per_unit:.4f}".rstrip("0").rstrip("."),
        }
    raise DeskError(f"На эту дату у ЦБ нет {code}", 404)


def fetch_cbr(on_date: date, currency: str, *, timeout: float = 12) -> dict[str, Any]:
    url = "https://www.cbr.ru/scripts/XML_daily.asp?date_req=" + on_date.strftime("%d/%m/%Y")
    try:
        with urlopen(url, timeout=timeout) as response:
            raw = response.read()
    except Exception as exc:  # noqa: BLE001 — сеть ЦБ не должна ронять кабинет
        raise DeskError("Не удалось взять курс с сайта ЦБ") from exc
    parsed = parse_cbr_xml(raw.decode("windows-1251", "replace"), currency)
    parsed["date"] = on_date.isoformat()
    parsed["source"] = "cbr"
    return parsed
