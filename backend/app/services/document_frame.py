"""Рамка готового документа: полоса продавца, стороны, условия, места и брутто.

Один образец на все выгрузки. Имена и счета берутся из шапки поставки.
Печать и подпись не рисуются.
"""

from __future__ import annotations

from typing import Any

from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.worksheet import Worksheet

from app.services.bilingual import bilingual, label
from app.services.export_style import merge_row, style_letterhead_row, style_split_letterhead

_BAND = PatternFill("solid", fgColor="D9D9D9")
_BOX = Border(
    left=Side(style="thin", color="000000"),
    right=Side(style="thin", color="000000"),
    top=Side(style="thin", color="000000"),
    bottom=Side(style="thin", color="000000"),
)


def _text(header: dict[str, Any], *keys: str) -> str:
    for key in keys:
        value = header.get(key)
        if value not in (None, ""):
            return str(value).strip()
    return ""


def _join(*parts: str) -> str:
    return "\n".join(part for part in parts if part)


def _number(value: float) -> int | float:
    if abs(value - round(value)) < 1e-6:
        return int(round(value))
    return round(value, 2)


def _places_and_gross(items: list[dict[str, Any]] | None) -> tuple[float, float]:
    places = 0.0
    gross = 0.0
    for item in items or []:
        if not isinstance(item, dict):
            continue
        packing = item.get("packing_data") if isinstance(item.get("packing_data"), dict) else {}
        for key in ("packages", "rolls", "boxes"):
            raw = packing.get(key)
            if raw in (None, "", 0):
                continue
            try:
                places += float(raw)
            except (TypeError, ValueError):
                pass
            break
        raw_gross = packing.get("gross_weight")
        if raw_gross not in (None, ""):
            try:
                gross += float(raw_gross)
            except (TypeError, ValueError):
                pass
    return places, gross


def _split_row(ws: Worksheet, cols: int, left: str, right: str, *, bold: bool = False) -> None:
    split = min(6, max(cols, 1))
    pad = [None] * max(split - 2, 0)
    ws.append([left, *pad, right])
    if cols >= 2:
        style_split_letterhead(ws, ws.max_row, cols, split_at=split, bold=bold)
    ws.row_dimensions[ws.max_row].height = 32


def _thirds(cols: int) -> tuple[int, int]:
    if cols < 3:
        return 1, min(2, cols)
    left = max(1, cols // 3)
    mid = max(left + 1, (2 * cols) // 3)
    if mid >= cols:
        mid = cols - 1
    return left, mid


def _three(ws: Worksheet, cols: int, left: str, middle: str, right: str, *, bold: bool = False) -> None:
    left_end, mid_end = _thirds(cols)
    row = [None] * cols
    row[0] = left
    if left_end < cols:
        row[left_end] = middle
    if mid_end < cols:
        row[mid_end] = right
    ws.append(row)
    merge_row(ws, ws.max_row, 1, left_end)
    if mid_end > left_end:
        merge_row(ws, ws.max_row, left_end + 1, mid_end)
    if cols > mid_end:
        merge_row(ws, ws.max_row, mid_end + 1, cols)
    for col in (1, left_end + 1, mid_end + 1):
        if col > cols:
            continue
        cell = ws.cell(ws.max_row, col)
        cell.alignment = Alignment(wrap_text=True, vertical="center")
        if bold:
            cell.font = Font(bold=True)
    ws.row_dimensions[ws.max_row].height = 48


def _company_band(ws: Worksheet, seller: str, cols: int) -> None:
    if not seller:
        return
    ws.append([seller])
    style_letterhead_row(ws, ws.max_row, cols, company=True)
    cell = ws.cell(ws.max_row, 1)
    cell.fill = _BAND
    cell.alignment = Alignment(horizontal="center", vertical="center")
    cell.font = Font(bold=True, size=14, underline="single")


def _terms(ws: Worksheet, header: dict[str, Any], cols: int, *, manufacturer: bool = False) -> None:
    delivery = _text(header, "delivery_terms")
    payment = _text(header, "payment_terms")
    delivery_date = _text(header, "delivery_date")
    warehouse = _text(header, "warehouse_address")
    maker = _text(header, "manufacturer") if manufacturer else ""
    for line in (
        f"{label('delivery', colon=True)} {delivery}" if delivery else "",
        f"{label('payment', colon=True)} {payment}" if payment else "",
        f"{label('delivery_date', colon=True)} {delivery_date}" if delivery_date else "",
        f"{label('warehouse', colon=True)} {warehouse}" if warehouse else "",
        f"{label('manufacturer', colon=True)} {maker}" if maker else "",
    ):
        if not line:
            continue
        ws.append([line])
        style_letterhead_row(ws, ws.max_row, cols)


def frame_kind(kind: str) -> str:
    low = (kind or "").lower()
    if "pack" in low or "пак" in low:
        return "packing"
    if "spec" in low or "специф" in low:
        return "specification"
    if "desc" in low or "описан" in low:
        return "description"
    return "invoice"


def write_document_frame(ws: Worksheet, kind: str, header: dict[str, Any] | None, cols: int) -> None:
    """Шапка листа. kind: invoice, packing, specification, description или имя листа."""
    kind = frame_kind(kind)
    header = header or {}
    cols = max(int(cols or 1), 1)
    seller = _text(header, "seller")
    seller_block = _join(seller, _text(header, "seller_address"), _text(header, "bank"))
    buyer = _text(header, "buyer")
    buyer_block = _join(buyer, _text(header, "buyer_address"))
    recipient = _text(header, "consignee", "recipient")
    recipient_block = _join(recipient, _text(header, "consignee_address", "recipient_address"))
    invoice_no = _text(header, "invoice_no")
    date = _text(header, "invoice_date", "date")
    contract = _text(header, "contract_no")
    contract_date = _text(header, "contract_date")
    contract_line = f"{label('contract_word', colon=True)} {contract}".strip()
    if contract and contract_date:
        contract_line = f"{contract_line} dd {contract_date}"
    container = _text(header, "container_no", "container")

    _company_band(ws, seller, cols)
    ws.append([])

    if kind == "packing":
        ws.append([label("packing")])
        style_letterhead_row(ws, ws.max_row, cols, title=True)
        ws.append([f"{bilingual('To invoice', 'К инвойсу')}: {invoice_no}".strip()])
        style_letterhead_row(ws, ws.max_row, cols)
        ws.append([f"{label('date', colon=True)} {date}".strip()])
        style_letterhead_row(ws, ws.max_row, cols)
        ws.append([])
        _three(ws, cols, label("the_seller", colon=True), label("the_buyer", colon=True), label("recipient", colon=True), bold=True)
        _three(ws, cols, seller_block, buyer_block, recipient_block)
        if contract:
            ws.append([contract_line])
            style_letterhead_row(ws, ws.max_row, cols)
        if container:
            ws.append([f"{label('container', colon=True)} {container}"])
            style_letterhead_row(ws, ws.max_row, cols)
        _terms(ws, header, cols)
        ws.append([])
        return

    if kind in {"specification", "description"}:
        title_key = "specification" if kind == "specification" else "description"
        title = f"{label(title_key)} № {invoice_no}".strip()
        if date:
            title = f"{title} dd {date}"
        ws.append([title])
        style_letterhead_row(ws, ws.max_row, cols, title=True)
        if contract:
            ws.append([contract_line])
            style_letterhead_row(ws, ws.max_row, cols)
        if buyer or seller:
            _split_row(ws, cols, f"{label('the_buyer', colon=True)} {buyer}".strip(), f"{label('the_seller', colon=True)} {seller}".strip())
        _terms(ws, header, cols, manufacturer=True)
        ws.append([])
        return

    _split_row(ws, cols, label("invoice", colon=True), invoice_no, bold=True)
    _split_row(ws, cols, label("date", colon=True), date, bold=True)
    ws.append([])
    ws.append([label("the_seller", colon=True)])
    style_letterhead_row(ws, ws.max_row, cols)
    _split_row(ws, cols, seller_block, label("delivery_basis"), bold=True)
    spec_line = f"{bilingual('Specifications from', 'Спецификация к')} {invoice_no}".strip()
    if date:
        spec_line = f"{spec_line} dd {date}"
    _split_row(ws, cols, "", contract_line if contract else spec_line)
    if contract:
        _split_row(ws, cols, "", spec_line)
    ws.append([])
    _split_row(ws, cols, label("the_buyer", colon=True), label("recipient", colon=True), bold=True)
    _split_row(ws, cols, buyer_block, recipient_block)
    _terms(ws, header, cols, manufacturer=True)
    ws.append([])


def write_document_footer(
    ws: Worksheet,
    header: dict[str, Any] | None,
    items: list[dict[str, Any]] | None,
    cols: int,
) -> None:
    """Подвал под таблицей: места, брутто, директор. Пустые числа не печатаются."""
    header = header or {}
    cols = max(int(cols or 1), 1)
    places, gross = _places_and_gross(items)
    director = _text(header, "director", "signatory")
    if not places and not gross and not director:
        return
    ws.append([])
    if places or gross:
        ws.append([bilingual("TOTAL", "ИТОГО")])
        first = ws.max_row
        ws.cell(first, 1).font = Font(bold=True)
        if places:
            ws.append([bilingual("Places", "Места"), _number(places)])
        if gross:
            ws.append([bilingual("Gross weight, kg", "Брутто, кг"), _number(gross)])
        for row in range(first, ws.max_row + 1):
            for col in (1, 2):
                if col <= cols:
                    ws.cell(row, col).border = _BOX
    if director:
        ws.append([])
        ws.append([f"{bilingual('Director', 'Директор')}: {director}"])
        style_letterhead_row(ws, ws.max_row, cols)
