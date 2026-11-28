"""Фирмы, ставки, шапка, курс, акцепт, разрешительные, поиск по архиву."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.api.deps import current_user, require_admin
from app.services import auth_store, desk, history_store
from app.services.desk import DeskError

router = APIRouter(prefix="/api/v1", tags=["desk"])

_PERMIT_OK = {
    ".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp",
    ".doc", ".docx", ".xls", ".xlsx",
}
_PERMIT_BAN = {".xml", ".exe", ".js", ".bat", ".cmd", ".msi", ".ps1", ".html", ".htm", ".svg"}
_PERMIT_LIMIT = 20 * 1024 * 1024


class FirmIn(BaseModel):
    name: str = ""
    email: str = ""


class FirmBindIn(BaseModel):
    firm_id: str = ""


class RateIn(BaseModel):
    code: str = ""
    duty: str = ""
    vat: str = ""
    excise: str = ""


class TemplateIn(BaseModel):
    name: str = ""
    firm_id: str = ""
    cargo_note: str = ""
    header_text: str = ""
    footer_text: str = ""


class ClassificationIn(BaseModel):
    rate_basis: str = ""
    rate_date: str = ""
    rate_value: str = ""
    rate_code: str = ""
    template_id: str = ""
    items: list[dict[str, Any]] | None = None


class CheckIn(BaseModel):
    items: list[dict[str, Any]] = Field(default_factory=list)


class AcceptIn(BaseModel):
    status: str = ""


class MatchIn(BaseModel):
    article: str = ""
    model: str = ""
    description: str = ""
    hs_code: str = ""
    exclude_id: str = ""


def _raise(exc: DeskError) -> None:
    raise HTTPException(status_code=exc.status, detail=exc.message) from exc


def _owned(user: dict[str, Any], shipment_id: str) -> dict[str, Any]:
    item = history_store.get_shipment(shipment_id)
    if item is None or not auth_store.can_see_shipment(user, item):
        raise HTTPException(status_code=404, detail="Поставка в истории не найдена")
    return item


def _workspace_items(item: dict[str, Any], override: list[dict[str, Any]] | None) -> list[Any]:
    if override is not None:
        return override
    workspace = item.get("workspace") if isinstance(item.get("workspace"), dict) else {}
    rows = workspace.get("items")
    return rows if isinstance(rows, list) else []


@router.get("/firms")
def firms() -> dict[str, Any]:
    items = desk.list_firms()
    return {"items": items, "mail_enabled": False}


@router.post("/firms")
def create_firm(payload: FirmIn, request: Request) -> dict[str, Any]:
    user = current_user(request)
    try:
        firm = desk.create_firm(name=payload.name, email=payload.email)
    except DeskError as exc:
        _raise(exc)
    auth_store.record_audit(user, "firm_created", detail=firm["name"])
    return firm


@router.patch("/firms/{firm_id}")
def patch_firm(firm_id: str, payload: FirmIn, request: Request) -> dict[str, Any]:
    user = current_user(request)
    try:
        firm = desk.update_firm(firm_id, name=payload.name, email=payload.email)
    except DeskError as exc:
        _raise(exc)
    auth_store.record_audit(user, "firm_updated", detail=firm["name"])
    return firm


@router.delete("/firms/{firm_id}")
def remove_firm(firm_id: str, request: Request) -> dict[str, Any]:
    user = require_admin(request)
    try:
        existing = desk.get_firm(firm_id)
        desk.delete_firm(firm_id)
    except DeskError as exc:
        _raise(exc)
    auth_store.record_audit(user, "firm_deleted", detail=(existing or {}).get("name") or firm_id)
    return {"ok": True}


@router.post("/history/{history_id}/firm")
def bind_firm(history_id: str, payload: FirmBindIn, request: Request) -> dict[str, Any]:
    user = current_user(request)
    item = _owned(user, history_id)
    fid = payload.firm_id.strip()
    name = ""
    if fid:
        firm = desk.get_firm(fid)
        if firm is None:
            raise HTTPException(status_code=404, detail="Фирма не найдена")
        name = firm["name"]
    saved = history_store.bind_firm(item["id"], fid, name)
    if saved is None:
        raise HTTPException(status_code=404, detail="Поставка в истории не найдена")
    auth_store.record_audit(
        user,
        "firm_bound",
        shipment_id=item["id"],
        title=str(item.get("title") or ""),
        invoice_no=str(item.get("invoice_no") or ""),
        detail=name or "без фирмы",
    )
    return {"id": saved["id"], "firm_id": saved.get("firm_id") or "", "firm_name": saved.get("firm_name") or ""}


@router.get("/duty-rates")
def duty_rates() -> dict[str, Any]:
    return {"items": desk.list_rates()}


@router.post("/duty-rates")
def save_rate(payload: RateIn, request: Request) -> dict[str, Any]:
    user = current_user(request)
    try:
        row = desk.upsert_rate(
            code=payload.code,
            duty=payload.duty,
            vat=payload.vat,
            excise=payload.excise,
            updated_by=str(user.get("login") or ""),
        )
    except DeskError as exc:
        _raise(exc)
    auth_store.record_audit(user, "rate_saved", detail=row["code"])
    return row


@router.delete("/duty-rates/{code}")
def remove_rate(code: str, request: Request) -> dict[str, Any]:
    user = current_user(request)
    try:
        desk.delete_rate(code)
    except DeskError as exc:
        _raise(exc)
    auth_store.record_audit(user, "rate_deleted", detail=desk.hs_digits(code))
    return {"ok": True}


@router.get("/doc-templates")
def templates(request: Request) -> dict[str, Any]:
    current_user(request)
    return {"items": desk.list_templates(), "applied_to_excel": False}


@router.post("/doc-templates")
def create_template(payload: TemplateIn, request: Request) -> dict[str, Any]:
    user = require_admin(request)
    try:
        row = desk.save_template(payload.model_dump())
    except DeskError as exc:
        _raise(exc)
    auth_store.record_audit(user, "template_saved", detail=row["name"])
    return row


@router.patch("/doc-templates/{template_id}")
def patch_template(template_id: str, payload: TemplateIn, request: Request) -> dict[str, Any]:
    user = require_admin(request)
    try:
        row = desk.save_template(payload.model_dump(), template_id)
    except DeskError as exc:
        _raise(exc)
    auth_store.record_audit(user, "template_saved", detail=row["name"])
    return row


@router.delete("/doc-templates/{template_id}")
def remove_template(template_id: str, request: Request) -> dict[str, Any]:
    user = require_admin(request)
    try:
        desk.delete_template(template_id)
    except DeskError as exc:
        _raise(exc)
    auth_store.record_audit(user, "template_deleted", detail=template_id)
    return {"ok": True}


@router.get("/cbr")
def cbr(currency: str, on: str, request: Request) -> dict[str, Any]:
    current_user(request)
    try:
        on_date = datetime.strptime(on.strip(), "%Y-%m-%d").date()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Дата курса в виде ГГГГ-ММ-ДД") from exc
    if on_date > date.today():
        raise HTTPException(status_code=400, detail="Дата курса ещё не наступила")
    try:
        return desk.fetch_cbr(on_date, currency)
    except DeskError as exc:
        _raise(exc)


@router.post("/archive/match")
def match_archive(payload: MatchIn, request: Request) -> dict[str, Any]:
    current_user(request)
    items = desk.archive_matches(
        article=payload.article,
        model=payload.model,
        description=payload.description,
        hs_code=payload.hs_code,
        exclude_id=payload.exclude_id,
    )
    return {"items": items}


@router.post("/history/{history_id}/classification/check")
def check_classification(history_id: str, payload: CheckIn, request: Request) -> dict[str, Any]:
    user = current_user(request)
    item = _owned(user, history_id)
    rows = payload.items if payload.items else _workspace_items(item, None)
    return desk.review_lines(rows)


@router.get("/history/{history_id}/classification")
def read_classification(history_id: str, request: Request) -> dict[str, Any]:
    user = current_user(request)
    item = _owned(user, history_id)
    stored = history_store.get_classification(item["id"])
    review = desk.review_lines(_workspace_items(item, None))
    return {**stored, "review": review, "firm_id": item.get("firm_id") or "", "firm_name": item.get("firm_name") or ""}


@router.post("/history/{history_id}/classification")
def write_classification(history_id: str, payload: ClassificationIn, request: Request) -> dict[str, Any]:
    user = current_user(request)
    item = _owned(user, history_id)
    try:
        basis = desk.normalize_basis(payload.rate_basis)
    except DeskError as exc:
        _raise(exc)
    patch = {
        "rate_basis": basis,
        "rate_date": payload.rate_date.strip(),
        "rate_value": payload.rate_value.strip(),
        "rate_code": payload.rate_code.strip().upper(),
        "template_id": payload.template_id.strip(),
    }
    saved = history_store.save_classification(item["id"], patch)
    if saved is None:
        raise HTTPException(status_code=404, detail="Поставка в истории не найдена")
    review = desk.review_lines(_workspace_items(item, payload.items))
    auth_store.record_audit(
        user,
        "classification_saved",
        shipment_id=item["id"],
        title=str(item.get("title") or ""),
        invoice_no=str(item.get("invoice_no") or ""),
        detail=basis or "без курса",
    )
    return {**saved, "review": review}


@router.post("/history/{history_id}/accept")
def accept_invoice(history_id: str, payload: AcceptIn, request: Request) -> dict[str, Any]:
    user = current_user(request)
    item = _owned(user, history_id)
    try:
        status = desk.normalize_status(payload.status)
    except DeskError as exc:
        _raise(exc)
    review = desk.review_lines(_workspace_items(item, None))
    if status == "accepted" and not review["can_accept"]:
        raise HTTPException(
            status_code=400,
            detail="Инвойс нельзя акцептовать: есть код вне справочника или пустой код. Статус — проверка или доработка.",
        )
    saved = history_store.save_classification(item["id"], {"accept_status": status})
    if saved is None:
        raise HTTPException(status_code=404, detail="Поставка в истории не найдена")
    label = {"accepted": "акцепт", "review": "проверка", "rework": "доработка", "": "снят"}.get(status, status)
    auth_store.record_audit(
        user,
        "invoice_status",
        shipment_id=item["id"],
        title=str(item.get("title") or ""),
        invoice_no=str(item.get("invoice_no") or ""),
        detail=label,
    )
    return {**saved, "review": review}


@router.get("/history/{history_id}/permits")
def permits(history_id: str, request: Request) -> dict[str, Any]:
    user = current_user(request)
    item = _owned(user, history_id)
    return {"items": history_store.list_permits(item["id"])}


@router.post("/history/{history_id}/permits")
async def upload_permit(history_id: str, request: Request, file: UploadFile = File(...)) -> dict[str, Any]:
    user = current_user(request)
    item = _owned(user, history_id)
    name = str(file.filename or "file")
    suffix = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if suffix in _PERMIT_BAN or suffix not in _PERMIT_OK:
        raise HTTPException(status_code=400, detail="К позиции можно приложить pdf, картинку или Excel. XML и exe не принимаются.")
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Файл пустой")
    if len(data) > _PERMIT_LIMIT:
        raise HTTPException(status_code=400, detail="Файл больше 20 МБ")
    stored = history_store.save_permit(item["id"], name, data)
    if stored is None:
        raise HTTPException(status_code=404, detail="Поставка в истории не найдена")
    auth_store.record_audit(
        user,
        "permit_added",
        shipment_id=item["id"],
        title=str(item.get("title") or ""),
        invoice_no=str(item.get("invoice_no") or ""),
        detail=stored["name"],
    )
    return stored


@router.delete("/history/{history_id}/permits/{name}")
def remove_permit(history_id: str, name: str, request: Request) -> dict[str, Any]:
    user = current_user(request)
    item = _owned(user, history_id)
    if not history_store.delete_permit(item["id"], name):
        raise HTTPException(status_code=404, detail="Файл не найден")
    auth_store.record_audit(
        user,
        "permit_deleted",
        shipment_id=item["id"],
        title=str(item.get("title") or ""),
        invoice_no=str(item.get("invoice_no") or ""),
        detail=name,
    )
    return {"ok": True}


@router.get("/history/{history_id}/permits/{name}")
def download_permit(history_id: str, name: str, request: Request) -> FileResponse:
    user = current_user(request)
    _owned(user, history_id)
    path = history_store.resolve_permit(history_id, name)
    if path is None:
        raise HTTPException(status_code=404, detail="Файл не найден")
    ascii_name = path.name.encode("ascii", "replace").decode("ascii").replace("?", "_")
    disposition = f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(path.name)}"
    return FileResponse(path, headers={"Content-Disposition": disposition, "Cache-Control": "private, no-store"})
