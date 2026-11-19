"""SQL export: INSERT-скрипт по тем же таблицам, что у Excel.

Вход — результат `build_export_preview` (те же книги, листы, столбцы и их
порядок, что у скачиваемого zip и таблицы на экране). Поменяли разметку или
схему выгрузки на сайте — скрипт меняется вместе с ними. Диалект — переносимый
базовый SQL: двойные кавычки идентификаторов, NVARCHAR/DECIMAL, NULL в пустых
клетках. Файл отдаётся в UTF-8 с BOM, чтобы открывался в SSMS без плясок.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

_WORD_MAP = (
    ("invoice", "invoice"),
    ("инвойс", "invoice"),
    ("packing", "packing"),
    ("пакинг", "packing"),
    ("specification", "specification"),
    ("спецификац", "specification"),
    ("описание", "description"),
    ("description", "description"),
    ("тсд", "dt"),
    ("дт", "dt"),
)


def _slug(text: str, used: set[str]) -> str:
    raw = str(text or "").lower()
    name = ""
    for needle, slug in _WORD_MAP:
        if needle in raw:
            name = slug
            break
    if not name:
        cleaned = "".join(ch if ch.isascii() and (ch.isalnum() or ch == "_") else "_" for ch in raw)
        name = cleaned.strip("_") or "sheet"
        name = "_".join(part for part in name.split("_") if part)
    candidate = name or "sheet"
    counter = 2
    while candidate in used:
        candidate = f"{name}_{counter}"
        counter += 1
    used.add(candidate)
    return candidate


def _column_name(header: Any, used: set[str]) -> str:
    text = str(header or "").replace('"', "'").strip() or "column"
    candidate = text
    counter = 2
    while candidate.lower() in used:
        candidate = f"{text}_{counter}"
        counter += 1
    used.add(candidate.lower())
    return candidate


def _is_number(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    return isinstance(value, (int, float))


def _column_types(headers: list[str], rows: list[list[Any]]) -> list[str]:
    kinds: list[str] = []
    for index, _header in enumerate(headers):
        numeric = True
        seen = False
        for row in rows:
            if index >= len(row):
                continue
            cell = row[index]
            if cell is None or cell == "":
                continue
            seen = True
            if not _is_number(cell):
                numeric = False
                break
        kinds.append("DECIMAL(18,3)" if seen and numeric else "NVARCHAR(1000)")
    return kinds


def _literal(value: Any, kind: str) -> str:
    if value is None or value == "":
        return "NULL"
    if kind.startswith("DECIMAL"):
        number = value
        if isinstance(number, float) and number.is_integer():
            number = int(number)
        if isinstance(number, int):
            return str(number)
        return f"{float(number):.3f}".rstrip("0").rstrip(".")
    text = str(value)
    return "'" + text.replace("'", "''") + "'"


def _quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def build_sql_export(
    preview: dict[str, Any],
    *,
    title: str,
    header_fields: dict[str, Any] | None = None,
) -> str:
    """Preview JSON (файлы/листы/столбцы) → один .sql скрипт."""
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    out: list[str] = []
    out.append(f"-- files_transformer SQL export: {title}")
    out.append(f"-- {stamp}")
    out.append("-- Набор и порядок столбцов совпадают с таблицей сайта и Excel-выгрузкой.")
    out.append("-- Идентификаторы в двойных кавычках (MSSQL/PostgreSQL/SQLite; для MySQL включите ANSI_QUOTES).")
    out.append("")

    header_fields = header_fields or {}
    info_rows = [(str(key), str(value)) for key, value in header_fields.items() if value not in (None, "")]
    if info_rows:
        out.append("-- Реквизиты документа")
        out.append("CREATE TABLE \"shipment_info\" (\"field\" NVARCHAR(200), \"value\" NVARCHAR(1000));")
        for field, value in info_rows:
            out.append(
                f"INSERT INTO \"shipment_info\" (\"field\", \"value\") VALUES ({_literal(field, 'text')}, {_literal(value, 'text')});"
            )
        out.append("")

    used_tables: set[str] = set()
    for file_entry in preview.get("files") or []:
        filename = str(file_entry.get("filename") or "")
        for sheet in file_entry.get("sheets") or []:
            sheet_title = str(sheet.get("title") or "")
            headers = [str(header) for header in (sheet.get("headers") or [])]
            rows = sheet.get("rows") or []
            if not headers:
                continue
            table = _slug(sheet_title, used_tables)
            used: set[str] = set()
            names = [_column_name(header, used) for header in headers]
            kinds = _column_types(headers, rows)
            out.append(f"-- Лист «{sheet_title}» из файла {filename}")
            columns = ", ".join(f"{_quote_ident(name)} {kind}" for name, kind in zip(names, kinds))
            out.append(f"CREATE TABLE {_quote_ident(table)} ({columns});")
            for row in rows:
                values = ", ".join(
                    _literal(row[index] if index < len(row) else None, kind)
                    for index, kind in enumerate(kinds)
                )
                column_list = ", ".join(_quote_ident(name) for name in names)
                out.append(f"INSERT INTO {_quote_ident(table)} ({column_list}) VALUES ({values});")
            out.append("")

    return "\n".join(out).rstrip() + "\n"
