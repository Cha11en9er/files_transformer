# -*- coding: utf-8 -*-
"""Схемы выгрузки: CRUD, права, порядок столбцов в экспорте."""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient

from app.main import create_app
from app.services import scheme_store
from tests.support_auth import login


class SchemeStoreTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="schemes_test_", ignore_cleanup_errors=True)
        self._old = os.environ.get("SCHEMES_ROOT")
        os.environ["SCHEMES_ROOT"] = str(Path(self._tmp.name) / "schemes")
        scheme_store.init_schemes_db()

    def tearDown(self) -> None:
        if self._old is None:
            os.environ.pop("SCHEMES_ROOT", None)
        else:
            os.environ["SCHEMES_ROOT"] = self._old
        self._tmp.cleanup()

    def test_create_list_update_delete(self) -> None:
        user = {"id": "u1", "login": "worker", "role": "worker"}
        scheme = scheme_store.create_scheme(
            name="Поставщик А",
            profile_type="18233",
            column_layout={"invoice": {"hidden": ["color"], "extra": [], "order": ["amount", "no"]}},
            user=user,
        )
        self.assertTrue(scheme["id"])
        self.assertEqual(scheme["owner_login"], "worker")
        self.assertEqual(scheme["column_layout"]["invoice"]["order"], ["amount", "no"])
        self.assertIn("18233", [item["profile_type"] for item in scheme_store.list_schemes()])
        self.assertEqual(len(scheme_store.list_schemes(owner_user_id="u1")), 1)
        self.assertEqual(scheme_store.list_schemes(owner_user_id="u2"), [])

        updated = scheme_store.update_scheme(scheme["id"], name="Поставщик Б")
        self.assertEqual(updated["name"], "Поставщик Б")
        self.assertNotEqual(updated["updated_at"], scheme["created_at"])

        self.assertTrue(scheme_store.delete_scheme(scheme["id"]))
        self.assertIsNone(scheme_store.get_scheme(scheme["id"]))

    def test_edit_rights_owner_and_admin_only(self) -> None:
        user = {"id": "u1", "login": "worker", "role": "worker"}
        admin = {"id": "u9", "login": "admin", "role": "admin"}
        scheme = scheme_store.create_scheme(name="S", profile_type="18233", column_layout={}, user=user)
        self.assertTrue(scheme_store.can_edit(user, scheme))
        self.assertTrue(scheme_store.can_edit(admin, scheme))
        self.assertFalse(scheme_store.can_edit({"id": "u2", "login": "other", "role": "worker"}, scheme))


class SchemesApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="schemes_api_", ignore_cleanup_errors=True)
        self._old_schemes = os.environ.get("SCHEMES_ROOT")
        os.environ["SCHEMES_ROOT"] = str(Path(self._tmp.name) / "schemes")
        self._old_auth = os.environ.get("AUTH_ROOT")
        os.environ["AUTH_ROOT"] = str(Path(self._tmp.name) / "auth")
        scheme_store.init_schemes_db()
        self.client = TestClient(create_app())

    def tearDown(self) -> None:
        for key, old in (("SCHEMES_ROOT", self._old_schemes), ("AUTH_ROOT", self._old_auth)):
            if old is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = old
        self._tmp.cleanup()

    def _login_worker(self) -> None:
        from app.services import auth_store

        auth_store.init_db()
        if auth_store.get_by_login("worker") is None:
            auth_store.create_user(login="worker", password="11111", role="worker")
        response = self.client.post("/api/v1/auth/login", json={"login": "worker", "password": "11111"})
        self.assertEqual(response.status_code, 200)

    def test_requires_login(self) -> None:
        response = self.client.get("/api/v1/schemes/")
        self.assertEqual(response.status_code, 401)

    def test_worker_crud_roundtrip(self) -> None:
        self._login_worker()
        layout = {"invoice": {"hidden": ["color"], "extra": [], "order": ["amount", "price"]}}
        created = self.client.post(
            "/api/v1/schemes/",
            json={"name": "Goldluck", "profile_type": "BEIJING", "column_layout": layout},
        )
        self.assertEqual(created.status_code, 200, created.text)
        scheme = created.json()
        self.assertEqual(scheme["profile_type"], "BEIJING")
        self.assertEqual(scheme["column_layout"]["invoice"]["order"], ["amount", "price"])

        listed = self.client.get("/api/v1/schemes/")
        self.assertEqual(listed.status_code, 200)
        self.assertEqual(listed.json()["count"], 1)

        renamed = self.client.patch(f"/api/v1/schemes/{scheme['id']}", json={"name": "Голлак"})
        self.assertEqual(renamed.status_code, 200)
        self.assertEqual(renamed.json()["name"], "Голлак")

        deleted = self.client.delete(f"/api/v1/schemes/{scheme['id']}")
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get("/api/v1/schemes/").json()["count"], 0)

    def test_duplicate_name_rejected(self) -> None:
        self._login_worker()
        body = {"name": "Схема", "profile_type": "18233", "column_layout": {}}
        first = self.client.post("/api/v1/schemes/", json=body)
        self.assertEqual(first.status_code, 200)
        second = self.client.post("/api/v1/schemes/", json={**body, "name": " схема "})
        self.assertEqual(second.status_code, 409)

    def test_empty_name_rejected(self) -> None:
        self._login_worker()
        response = self.client.post("/api/v1/schemes/", json={"name": "  ", "profile_type": "18233"})
        self.assertEqual(response.status_code, 400)

    def test_worker_cannot_edit_foreign_scheme(self) -> None:
        from app.services import auth_store

        auth_store.init_db()
        if auth_store.get_by_login("admin") is None:
            auth_store.create_user(login="admin", password="11111", role="admin")
        if auth_store.get_by_login("worker") is None:
            auth_store.create_user(login="worker", password="11111", role="worker")
        admin_scheme = scheme_store.create_scheme(
            name="Admin scheme",
            profile_type="18233",
            column_layout={"invoice": {"order": ["amount"]}},
            user={"id": "admin-id", "login": "admin", "role": "admin"},
        )
        self.client.post("/api/v1/auth/login", json={"login": "worker", "password": "11111"})
        listed = self.client.get("/api/v1/schemes/")
        self.assertEqual(listed.json()["count"], 0)
        renamed = self.client.patch(f"/api/v1/schemes/{admin_scheme['id']}", json={"name": "Hack"})
        self.assertEqual(renamed.status_code, 404)
        deleted = self.client.delete(f"/api/v1/schemes/{admin_scheme['id']}")
        self.assertEqual(deleted.status_code, 404)
        # Админ видит и может править чужую схему.
        self.client.post("/api/v1/auth/login", json={"login": "admin", "password": "11111"})
        listed = self.client.get("/api/v1/schemes/")
        self.assertEqual(listed.json()["count"], 1)
        renamed = self.client.patch(f"/api/v1/schemes/{admin_scheme['id']}", json={"name": "Admin renamed"})
        self.assertEqual(renamed.status_code, 200)


class SchemeOrderExportTest(unittest.TestCase):
    """Порядок столбцов из схемы попадает и в превью, и в zip."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="schemes_export_", ignore_cleanup_errors=True)
        self._old_schemes = os.environ.get("SCHEMES_ROOT")
        os.environ["SCHEMES_ROOT"] = str(Path(self._tmp.name) / "schemes")
        self._old_auth = os.environ.get("AUTH_ROOT")
        os.environ["AUTH_ROOT"] = str(Path(self._tmp.name) / "auth")
        self.client = TestClient(create_app())
        login(self.client, Path(self._tmp.name) / "auth")

    def tearDown(self) -> None:
        for key, old in (("SCHEMES_ROOT", self._old_schemes), ("AUTH_ROOT", self._old_auth)):
            if old is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = old
        self._tmp.cleanup()

    def _items(self) -> list[dict]:
        return [
            {
                "id": "11111111-1111-4111-8111-111111111111",
                "article": "BOLT-8",
                "model": "",
                "normalized_article": "bolt-8",
                "commercial_data": {"qty": 10, "unit": "pcs", "price": 2, "amount": 20},
                "packing_data": {"packages": 1, "net_weight": 3, "gross_weight": 4},
                "customs_data": {"hs_code": "7318150000"},
                "source_traces": {"invoice": {}},
                "extra_columns": {},
            }
        ]

    def test_preview_respects_order(self) -> None:
        response = self.client.post(
            "/api/v1/shipments/export/preview",
            json={
                "title": "INV_ORDER",
                "profile_type": "18233",
                "header_fields": {"invoice_no": "INV_ORDER"},
                "items": self._items(),
                "column_layout": {"invoice": {"order": ["amount", "price", "article", "no"]}},
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        headers = response.json()["files"][0]["sheets"][0]["headers"]
        body = "|".join(headers)
        self.assertLess(body.index("Сумма"), body.index("Цена"))
        self.assertLess(body.index("Цена"), body.index("Дизайн"))
        self.assertLess(body.index("Дизайн"), body.index("№"))
        # Не упомянутые в схеме ключи идут после упомянутых в естественном порядке.
        self.assertLess(body.index("№"), body.index("Таможенный код"))

    def test_zip_matches_preview_order(self) -> None:
        from io import BytesIO

        from openpyxl import load_workbook

        layout = {"invoice": {"order": ["amount", "price", "article", "no"]}}
        body = {
            "title": "INV_ORDER",
            "profile_type": "18233",
            "header_fields": {"invoice_no": "INV_ORDER"},
            "items": self._items(),
            "column_layout": layout,
        }
        preview = self.client.post("/api/v1/shipments/export/preview", json=body)
        self.assertEqual(preview.status_code, 200)
        zip_response = self.client.post("/api/v1/shipments/export", json=body)
        self.assertEqual(zip_response.status_code, 200, zip_response.text)
        from zipfile import ZipFile

        with ZipFile(BytesIO(zip_response.content)) as zf:
            invoice_name = next(name for name in zf.namelist() if "ИНВОЙС" in name)
            workbook = load_workbook(BytesIO(zf.read(invoice_name)))
        sheet = workbook.active
        header_row: list[str] | None = None
        for row in sheet.iter_rows(min_row=1, max_row=30):
            values = [str(cell.value) if cell.value is not None else "" for cell in row]
            if any("Дизайн" in value for value in values):
                header_row = values
                break
        self.assertIsNotNone(header_row, "не нашли строку заголовков таблицы в книге")
        joined = "|".join(header_row)
        self.assertIn("Сумма", joined)
        self.assertLess(joined.index("Сумма"), joined.index("Цена"))
        preview_headers = preview.json()["files"][0]["sheets"][0]["headers"]
        self.assertEqual(header_row, [str(h) for h in preview_headers])
        joined = "|".join(header_row)
        self.assertLess(joined.index("Сумма"), joined.index("Цена"))
        self.assertLess(joined.index("Цена"), joined.index("Дизайн"))


if __name__ == "__main__":
    unittest.main()
