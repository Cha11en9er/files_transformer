"""Saved export column schemes API: набор и порядок столбцов выгрузки."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from app.api.deps import current_user
from app.schemas.api import SchemeCreateRequest, SchemeUpdateRequest
from app.services import auth_store, scheme_store

router = APIRouter(prefix="/api/v1/schemes", tags=["schemes"])

_MAX_NAME = 120


def _name(value: str | None) -> str:
    name = (value or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Укажи название схемы")
    return name[:_MAX_NAME]


def _layout(payload: SchemeCreateRequest | SchemeUpdateRequest) -> dict[str, dict[str, list]]:
    raw = payload.column_layout or {}
    layout: dict[str, dict[str, list]] = {}
    for role, item in raw.items():
        layout[str(role)] = {
            "hidden": [str(key) for key in (item.hidden or [])],
            "extra": list(item.extra or []),
            "order": [str(key) for key in (item.order or [])],
        }
    return layout


def _owned_for_edit(user: dict, scheme_id: str) -> dict:
    scheme = scheme_store.get_scheme(scheme_id)
    if scheme is None:
        raise HTTPException(status_code=404, detail="Схема не найдена")
    if not scheme_store.can_edit(user, scheme):
        raise HTTPException(status_code=404, detail="Схема не найдена")
    return scheme


@router.get("/")
def list_schemes(request: Request, profile_type: str | None = None) -> dict:
    user = current_user(request)
    owner = None if user.get("role") == "admin" else str(user.get("id") or "")
    items = scheme_store.list_schemes(owner_user_id=owner, profile_type=profile_type)
    return {"items": items, "count": len(items)}


@router.post("/")
def create_scheme(payload: SchemeCreateRequest, request: Request) -> dict:
    user = current_user(request)
    name = _name(payload.name)
    profile = str(payload.profile_type.value if hasattr(payload.profile_type, "value") else payload.profile_type)
    layout = _layout(payload)
    same = [
        item
        for item in scheme_store.list_schemes(owner_user_id=str(user.get("id") or ""), profile_type=profile)
        if item["name"].lower() == name.lower()
    ]
    if same:
        raise HTTPException(status_code=409, detail="Схема с таким названием уже есть")
    scheme = scheme_store.create_scheme(name=name, profile_type=profile, column_layout=layout, user=user)
    auth_store.record_audit(user, "scheme_create", title=name, detail=f"профиль {profile}")
    return scheme


@router.patch("/{scheme_id}")
def update_scheme(scheme_id: str, payload: SchemeUpdateRequest, request: Request) -> dict:
    user = current_user(request)
    scheme = _owned_for_edit(user, scheme_id)
    name = _name(payload.name) if payload.name is not None else None
    if name and name.lower() != scheme["name"].lower():
        same = [
            item
            for item in scheme_store.list_schemes(owner_user_id=str(user.get("id") or ""), profile_type=scheme["profile_type"])
            if item["name"].lower() == name.lower()
        ]
        if same:
            raise HTTPException(status_code=409, detail="Схема с таким названием уже есть")
    layout = _layout(payload) if payload.column_layout is not None else None
    updated = scheme_store.update_scheme(scheme_id, name=name, column_layout=layout)
    auth_store.record_audit(user, "scheme_update", title=name or scheme["name"])
    return updated or {}


@router.delete("/{scheme_id}")
def delete_scheme(scheme_id: str, request: Request) -> dict:
    user = current_user(request)
    scheme = _owned_for_edit(user, scheme_id)
    if not scheme_store.delete_scheme(scheme_id):
        raise HTTPException(status_code=404, detail="Схема не найдена")
    auth_store.record_audit(user, "scheme_delete", title=scheme["name"])
    return {"ok": True}
