"""Excel export workers — Word spec §3.2 / §4.1 / §7.

Profile 18233: three workbooks (invoice, packing, specification with colors).
PDF-описания в первом этапе не формируются.
Profile BEIJING: one workbook with sheets Invoice, Packing list, Specification, Description.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Font

from app.parsing.header_extract import (
    currency_from_sources,
    export_header_fields,
)
from app.services.document_frame import write_document_footer, write_document_frame
from app.services.column_layout import (
    BEIJING_INVOICE_KEYS,
    BEIJING_PACKING_KEYS,
    BEIJING_SPEC_KEYS,
    ELEMENT_INVOICE_KEYS,
    ELEMENT_PACKING_KEYS,
    ELEMENT_SPEC_KEYS,
    FABRIC_INVOICE_KEYS,
    FABRIC_PACKING_KEYS,
    FABRIC_SPEC_KEYS,
    apply_sheet_layout,
)
from app.services.export_18233_templates import (
    _detect_kit,
    _layout_kit,
    invoice_table_rows,
    is_fabric_layout,
    packing_table_rows,
    preview_headers,
    spec_table_rows,
)
from app.services.export_beijing import (
    description_headers,
    description_rows,
    export_beijing_book,
    invoice_headers,
    invoice_rows,
    packing_headers,
    packing_rows,
    spec_headers,
    spec_rows,
)
from app.services.export_tsd import export_tsd_book, is_tsd_layout, tsd_preview
from app.services.export_style import (
    safe_export_stem,
    style_data_table,
    unfreeze_workbook,
)


def _write_sheet(ws, headers: list[str], rows: list[list[Any]]) -> None:
    ws.append(headers)
    for row in rows:
        ws.append(row)


def _product_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Строки товара для выгрузки. Пустой артикул не повод выкинуть лот с qty/кодом/описанием."""

    def _is_goods(item: dict[str, Any]) -> bool:
        traces = item.get("source_traces") or {}
        if traces.get("invoice") or traces.get("specification") or traces.get("packing"):
            return True
        if item.get("article") or item.get("model"):
            return True
        commercial = item.get("commercial_data") or {}
        packing = item.get("packing_data") or {}
        customs = item.get("customs_data") or {}
        if commercial.get("qty") not in (None, "") or packing.get("meters") not in (None, ""):
            return True
        if customs.get("hs_code") or customs.get("tnved_code") or customs.get("description") or customs.get("description_ru"):
            return True
        return False

    products = [item for item in items if _is_goods(item)]
    if not products:
        products = list(items)

    def _sort_key(item: dict[str, Any]) -> int:
        traces = item.get("source_traces") or {}
        inv = traces.get("invoice") or {}
        no = inv.get("no")
        try:
            return int(no)
        except (TypeError, ValueError):
            return 999

    products.sort(key=_sort_key)
    return products


def _kit_label(items: list[dict[str, Any]], header: dict[str, Any] | None) -> str:
    kit = _detect_kit(items, header)
    if kit:
        return kit
    inv = str((header or {}).get("invoice_no") or "")
    # Хвост после дефиса — код комплекта (626-1). Номер без дефиса комплектом не является.
    if "-" in inv:
        tail = inv.split("-")[-1].strip()
        if tail and tail.lower() != "all" and tail != inv:
            return tail
    return ""


def _aligned_invoice_rows(
    items: list[dict[str, Any]],
    fabric: bool = True,
    header: dict[str, Any] | None = None,
    column_layout: dict[str, Any] | None = None,
) -> tuple[list[str], list[list[Any]]]:
    headers = preview_headers("626-1" if fabric else "18312", items, header)["invoice"]
    keys = FABRIC_INVOICE_KEYS if fabric else ELEMENT_INVOICE_KEYS
    headers, _keys, rows = apply_sheet_layout(
        headers, keys, invoice_table_rows(items, fabric), items, column_layout, "invoice"
    )
    return headers, rows


def _aligned_packing_rows(
    items: list[dict[str, Any]],
    fabric: bool = True,
    header: dict[str, Any] | None = None,
    column_layout: dict[str, Any] | None = None,
) -> tuple[list[str], list[list[Any]]]:
    headers = preview_headers("626-1" if fabric else "18312", items, header)["packing"]
    keys = FABRIC_PACKING_KEYS if fabric else ELEMENT_PACKING_KEYS
    headers, _keys, rows = apply_sheet_layout(
        headers, keys, packing_table_rows(items, fabric), items, column_layout, "packing"
    )
    return headers, rows


def _aligned_spec_rows(
    items: list[dict[str, Any]],
    fabric: bool = True,
    header: dict[str, Any] | None = None,
    column_layout: dict[str, Any] | None = None,
) -> tuple[list[str], list[list[Any]]]:
    headers = preview_headers("626-1" if fabric else "18312", items, header)["specification"]
    keys = FABRIC_SPEC_KEYS if fabric else ELEMENT_SPEC_KEYS
    headers, _keys, rows = apply_sheet_layout(
        headers, keys, spec_table_rows(items, fabric), items, column_layout, "specification"
    )
    return headers, rows


def build_export_preview(
    items: list[dict[str, Any]],
    *,
    profile_type: str,
    header: dict[str, Any] | None = None,
    shipment_title: str = "export",
    column_layout: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """JSON preview of files that export() will write. No PDF/txt."""
    products = _product_items(items)
    header = prepare_export_header(products, header)
    if str(profile_type).upper() in {"BEIJING", "PROFILETYPE.BEIJING"}:
        stem = safe_export_stem(shipment_title)
        if is_tsd_layout(products):
            return {
                "profile_type": "BEIJING",
                "files": [tsd_preview(products, header, f"ТСД {stem}.xlsx", column_layout)],
            }
        ccy = currency_from_sources(products, header) or ""
        inv_h, _k, inv_r = apply_sheet_layout(
            invoice_headers(ccy), BEIJING_INVOICE_KEYS, invoice_rows(products), products, column_layout, "invoice"
        )
        pl_h, _k, pl_r = apply_sheet_layout(
            packing_headers(), BEIJING_PACKING_KEYS, packing_rows(products), products, column_layout, "packing"
        )
        spec_h, _k, spec_r = apply_sheet_layout(
            spec_headers(ccy), BEIJING_SPEC_KEYS, spec_rows(products), products, column_layout, "specification"
        )
        return {
            "profile_type": "BEIJING",
            "files": [
                {
                    "filename": f"{stem} для ЭД.xlsx",
                    "sheets": [
                        {"title": "Invoice Инвойс", "headers": inv_h, "rows": inv_r},
                        {"title": "Packing Пакинг", "headers": pl_h, "rows": pl_r},
                        {"title": "Specification Спецификация", "headers": spec_h, "rows": spec_r},
                    ],
                }
            ],
        }

    stem = safe_export_stem(shipment_title)
    # Профиль 18233 — всегда три книги. Авто-ТСД одной книгой профиль не подменяет.
    kit = _kit_label(products, header)
    layout = _layout_kit(kit, products, header)
    fabric = is_fabric_layout(layout, products)
    suffix = f" {kit}" if kit else ""
    inv_h, inv_r = _aligned_invoice_rows(products, fabric, header, column_layout)
    pl_h, pl_r = _aligned_packing_rows(products, fabric, header, column_layout)
    spec_h, spec_r = _aligned_spec_rows(products, fabric, header, column_layout)
    return {
        "profile_type": "18233",
        "files": [
            {
                "filename": f"{stem} ИНВОЙС{suffix}.xlsx",
                "sheets": [{"title": "Invoice Инвойс", "headers": inv_h, "rows": inv_r}],
            },
            {
                "filename": f"{stem} ПАКИНГ{suffix}.xlsx",
                "sheets": [{"title": "Packing Пакинг", "headers": pl_h, "rows": pl_r}],
            },
            {
                "filename": f"{stem}{suffix} СПЕЦИФИКАЦИЯ С ЦВЕТАМИ.xlsx",
                "sheets": [{"title": "Specification Спецификация", "headers": spec_h, "rows": spec_r}],
            },
        ],
    }


def _write_letterhead(ws, kind: str, header: dict[str, Any] | None, cols: int = 10) -> None:
    write_document_frame(ws, kind, header, cols)


def _save_simple_book(
    path: Path,
    title: str,
    headers: list[str],
    rows: list[list[Any]],
    header: dict[str, Any] | None = None,
    items: list[dict[str, Any]] | None = None,
) -> Path:
    wb = Workbook()
    ws = wb.active
    ws.title = title[:31] or "Sheet1"
    _write_letterhead(ws, title, header, cols=max(len(headers), 1))
    # Пустая строка-разделитель не всегда попадает в max_row, шапка таблицы тогда красится не туда.
    header_row = ws._current_row + 1
    _write_sheet(ws, headers, rows)
    for row in ws.iter_rows(min_row=ws.max_row - len(rows), max_row=ws.max_row, min_col=1, max_col=len(headers)):
        for cell in row:
            if type(cell.value) is int:
                cell.number_format = "0"
            elif isinstance(cell.value, float):
                cell.number_format = "0.000" if abs(cell.value) >= 100 or (cell.column in {6, 8, 9} and title == "specification") else "0.00"
            if isinstance(cell.value, str) and cell.value.upper().startswith("TOTAL"):
                cell.font = Font(bold=True)
    style_data_table(
        ws,
        header_row=header_row,
        cols=len(headers),
        n_rows=1 + len(rows),
        headers=headers,
        width_range=(10, 15),
    )
    write_document_footer(ws, header, items, len(headers))
    unfreeze_workbook(wb)
    path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(path)
    return path


def prepare_export_header(
    items: list[dict[str, Any]] | None,
    header: dict[str, Any] | None,
) -> dict[str, Any]:
    """Operator header wins; only blank manufacturer/currency are filled from goods."""
    return export_header_fields(header or {}, items or [])


def export_beijing(
    items: list[dict[str, Any]],
    output_path: Path,
    header: dict[str, Any] | None = None,
    column_layout: dict[str, Any] | None = None,
) -> Path:
    products = _product_items(items)
    header = prepare_export_header(products, header)
    if is_tsd_layout(products):
        stem = output_path.stem
        if "для ЭД" in stem:
            output_path = output_path.with_name(f"ТСД {stem.replace(' для ЭД', '')}.xlsx")
        return export_tsd_book(products, output_path, header, column_layout=column_layout)
    return export_beijing_book(products, output_path, header, column_layout=column_layout)


def export_18233(
    items: list[dict[str, Any]],
    output_dir: Path,
    header: dict[str, Any] | None = None,
    shipment_title: str = "18233",
    column_layout: dict[str, Any] | None = None,
) -> list[Path]:
    """Three Excel files with the same product rows. No txt/PDF stubs."""
    output_dir.mkdir(parents=True, exist_ok=True)
    products = _product_items(items)
    header = prepare_export_header(products, header)
    stem = safe_export_stem(shipment_title)
    kit = _kit_label(products, header)
    layout = _layout_kit(kit, products, header)
    fabric = is_fabric_layout(layout, products)
    suffix = f" {kit}" if kit else ""
    writers = {
        "invoice": lambda: _aligned_invoice_rows(products, fabric, header, column_layout),
        "packing": lambda: _aligned_packing_rows(products, fabric, header, column_layout),
        "specification": lambda: _aligned_spec_rows(products, fabric, header, column_layout),
    }
    paths: list[Path] = []
    names = [
        (f"{stem} ИНВОЙС{suffix}.xlsx", "invoice", "Invoice Инвойс"),
        (f"{stem} ПАКИНГ{suffix}.xlsx", "packing", "Packing Пакинг"),
        (f"{stem}{suffix} СПЕЦИФИКАЦИЯ С ЦВЕТАМИ.xlsx", "specification", "Specification Спецификация"),
    ]
    for filename, kind, sheet_title in names:
        headers, rows = writers[kind]()
        paths.append(
            _save_simple_book(
                output_dir / filename,
                sheet_title,
                headers,
                rows,
                header=header,
                items=products,
            )
        )
    return paths


_CHECK_FIELDS = {
    "pieces": "штуки",
    "packages": "места",
    "amount": "сумма",
    "net": "нетто",
    "gross": "брутто",
    "volume": "объём",
    "area": "площадь",
}
_ROUTE_RU = {
    "known": "знакомая форма, модель не вызывалась",
    "similar": "похожая форма, модель без фото",
    "unknown": "незнакомая форма, смотрела модель",
}


def write_recognition_book(path: Path, recognition: dict[str, Any] | None) -> Path | None:
    """Рядом с книгами профиля: итог каждого листа и листы, которые в лоты не вошли.

    Два разных числа одного поля остаются двумя числами.
    """
    data = recognition or {}
    checks = [item for item in (data.get("checks") or []) if isinstance(item, dict)]
    leftovers = [item for item in (data.get("leftovers") or []) if isinstance(item, dict)]
    unreadable = [item for item in (data.get("unreadable") or []) if isinstance(item, dict)]
    if not checks and not leftovers and not unreadable:
        return None
    book = Workbook()
    sheet = book.active
    sheet.title = "Проверка"
    bold = Font(bold=True)
    headers = ["Лист", "Роль", "Поле", "Сумма строк", "Итог листа", "Замечание"]
    for col, title in enumerate(headers, start=1):
        cell = sheet.cell(1, col, title)
        cell.font = bold
    row_index = 2
    reasons = [str(item) for item in (data.get("reasons") or []) if item]
    sheet.cell(row_index, 1, _ROUTE_RU.get(str(data.get("route") or ""), str(data.get("route") or "")))
    sheet.cell(row_index, 6, "; ".join(reasons))
    row_index += 1
    for check in checks:
        gaps = {str(item.get("field")): item for item in (check.get("gaps") or []) if isinstance(item, dict)}
        printed = check.get("printed") if isinstance(check.get("printed"), dict) else {}
        sums = check.get("sums") if isinstance(check.get("sums"), dict) else {}
        fields = list(dict.fromkeys([*printed.keys(), *sums.keys(), *gaps.keys()]))
        for field in fields:
            gap = gaps.get(str(field)) or {}
            sheet.cell(row_index, 1, check.get("name") or "")
            sheet.cell(row_index, 2, check.get("role") or "")
            sheet.cell(row_index, 3, _CHECK_FIELDS.get(str(field), str(field)))
            sheet.cell(row_index, 4, gap.get("rows", sums.get(field)))
            sheet.cell(row_index, 5, gap.get("printed", printed.get(field)))
            if str(field) in gaps:
                sheet.cell(row_index, 6, "два числа, одно не выбрано")
            row_index += 1
    for item in leftovers:
        sheet.cell(row_index, 1, item.get("name") or "")
        sheet.cell(row_index, 2, item.get("role") or "")
        sheet.cell(row_index, 6, item.get("why") or "не вошло в лоты")
        row_index += 1
    for item in unreadable:
        sheet.cell(row_index, 1, item.get("name") or "")
        sheet.cell(row_index, 2, item.get("role") or "скан")
        sheet.cell(row_index, 6, "только картинка")
        row_index += 1
    widths = (42, 18, 16, 16, 16, 42)
    for col, width in enumerate(widths, start=1):
        sheet.column_dimensions[chr(64 + col)].width = width
    path.parent.mkdir(parents=True, exist_ok=True)
    book.save(path)
    return path
