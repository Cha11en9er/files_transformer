# -*- coding: utf-8 -*-
"""SQL-экспорт (INSERT-скрипт по столбцам превью) и удаление учётки админом."""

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
from app.services import auth_store, scheme_store
from app.services.export_sql import build_sql_export
from tests.support_auth import login


def _preview() -> dict:
    return {
        "files": [
            {
                "filename": "INV_1 ИНВОЙС.xlsx",
                "sheets": [
                    {
                        "title": "Invoice Инвойс",
                        "headers": ["No. / №", "Design / Дизайн", "Amount / Сумма"],
                        "rows": [
                            [1, "O'Brien & Sons", 50.0],
                            [2, None, 120.5],
                            [None, "TOTAL / ИТОГО", 170.5],
                        ],
                    }
                ],
            }
        ]
    }


class SqlExportTest(unittest.TestCase):
    def test_headers_become_quoted_columns_in_order(self) -> None:
        script = build_sql_export(_preview(), title="INV_1")
        self.assertIn('CREATE TABLE "invoice"', script)
        self.assertLess(script.index('"No. / №"'), script.index('"Design / Дизайн"'))
        self.assertLess(script.index('"Design / Дизайн"'), script.index('"Amount / Сумма"'))

    def test_null_empty_and_quote_escaping(self) -> None:
        script = build_sql_export(_preview(), title="INV_1")
        self.assertIn("'O''Brien & Sons'", script)
        self.assertIn(", NULL,", script)
        self.assertNotIn("None", script)

    def test_numeric_column_typed_decimal(self) -> None:
        script = build_sql_export(_preview(), title="INV_1")
        self.assertIn('"Amount / Сумма" DECIMAL(18,3)', script)
        self.assertIn("VALUES (1, ", script)
        self.assertIn(", 120.5);", script)
        self.assertIn(", 170.5);", script)

    def test_shipment_info_table_from_header_fields(self) -> None:
        script = build_sql_export(
            {"files": []},
            title="INV_2",
            header_fields={"invoice_no": "INV_2", "buyer": ""},
        )
        self.assertIn('CREATE TABLE "shipment_info"', script)
        self.assertIn("'invoice_no'", script)
        self.assertNotIn("'buyer'", script)  # пустое поле не пишем

    def test_layout_changes_change_script(self) -> None:
        """Требование заказчика: поменяли столбцы на сайте — скрипт поменялся."""
        from app.services.column_layout import apply_sheet_layout

        items = [{"id": "1", "article": "A", "commercial_data": {}, "packing_data": {}, "customs_data": {}}]
        headers, keys, rows = apply_sheet_layout(
            ["No", "Art", "Price", "Amount"],
            ["no", "article", "price", "amount"],
            [[1, "A", 2, 30], [None, "TOTAL / ИТОГО", None, 30]],
            items,
            {"invoice": {"hidden": ["price"], "order": ["amount", "no", "article"]}},
            "invoice",
        )
        self.assertEqual(keys, ["amount", "no", "article"])
        preview = {
            "files": [{"filename": "x.xlsx", "sheets": [{"title": "Invoice Инвойс", "headers": headers, "rows": rows}]}]
        }
        script = build_sql_export(preview, title="T")
        create_part = script.split('CREATE TABLE "invoice"', 1)[1].split(";", 1)[0]
        self.assertLess(create_part.index(f'"{headers[0]}"'), create_part.index(f'"{headers[1]}"'))
        self.assertNotIn('"Price"', script)
        self.assertEqual(headers, ["Amount", "No", "Art"])

    def test_duplicate_headers_deduped(self) -> None:
        preview = {
            "files": [
                {
                    "filename": "x.xlsx",
                    "sheets": [{"title": "Invoice Инвойс", "headers": ["Color", "Color", "No"], "rows": [["red", "green", 1]]}],
                }
            ]
        }
        script = build_sql_export(preview, title="T")
        self.assertIn('"Color" NVARCHAR(1000)', script)
        self.assertIn('"Color_2" NVARCHAR(1000)', script)


class SqlExportApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="sql_api_", ignore_cleanup_errors=True)
        self._old = {key: os.environ.get(key) for key in ("SCHEMES_ROOT", "AUTH_ROOT")}
        os.environ["SCHEMES_ROOT"] = str(Path(self._tmp.name) / "schemes")
        os.environ["AUTH_ROOT"] = str(Path(self._tmp.name) / "auth")
        scheme_store.init_schemes_db()
        self.client = TestClient(create_app())
        login(self.client, Path(self._tmp.name) / "auth")

    def tearDown(self) -> None:
        for key, old in self._old.items():
            if old is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = old
        self._tmp.cleanup()

    def _payload(self) -> dict:
        return {
            "title": "INV_SQL",
            "profile_type": "18233",
            "header_fields": {"invoice_no": "INV_SQL"},
            "items": [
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
            ],
            "column_layout": {"invoice": {"order": ["amount", "price", "article", "no"]}},
            "format": "sql",
        }

    def test_export_route_returns_sql_file(self) -> None:
        response = self.client.post("/api/v1/shipments/export", json=self._payload())
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("application/sql", response.headers["content-type"])
        self.assertIn(".sql", response.headers["content-disposition"])
        body = response.content.decode("utf-8-sig")
        self.assertIn('CREATE TABLE "invoice"', body)
        self.assertIn("INSERT INTO", body)

    def test_sql_columns_match_preview(self) -> None:
        payload = self._payload()
        preview = self.client.post("/api/v1/shipments/export/preview", json={k: v for k, v in payload.items() if k != "format"})
        self.assertEqual(preview.status_code, 200)
        headers = preview.json()["files"][0]["sheets"][0]["headers"]
        sql = self.client.post("/api/v1/shipments/export", json=payload)
        body = sql.content.decode("utf-8-sig")
        create_part = body.split('CREATE TABLE "invoice"', 1)[1].split(";", 1)[0]
        for header in headers:
            self.assertIn(f'"{header}"', create_part)
        first = headers[0]
        second = headers[1]
        self.assertLess(create_part.index(f'"{first}"'), create_part.index(f'"{second}"'))

    def test_history_export_sql(self) -> None:
        from app.services import history_store

        payload = self._payload()
        hid = history_store.create_draft(
            title="INV_SQL",
            profile_type="18233",
            workspace={"title": "INV_SQL", "items": payload["items"], "profile_type": "18233"},
            sources=[],
            owner_user_id="admin-id",
            owner_login="admin",
        )
        response = self.client.post(f"/api/v1/history/{hid}/export", json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("application/sql", response.headers["content-type"])
        body = response.content.decode("utf-8-sig")
        self.assertIn('CREATE TABLE "invoice"', body)
        # SQL не пишет zip в историю: сохранённые архивы остаются Excel.
        detail = self.client.get(f"/api/v1/history/{hid}").json()
        self.assertEqual(int(detail.get("export_count") or 0), 0)


class UserDeleteApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="userdel_", ignore_cleanup_errors=True)
        self._old = os.environ.get("AUTH_ROOT")
        os.environ["AUTH_ROOT"] = str(Path(self._tmp.name) / "auth")
        os.environ["AUTH_SECRET"] = "test-secret-value-0123456789abcdef"
        auth_store.init_db()
        self.client = TestClient(create_app())
        login(self.client, Path(self._tmp.name) / "auth")

    def tearDown(self) -> None:
        if self._old is None:
            os.environ.pop("AUTH_ROOT", None)
        else:
            os.environ["AUTH_ROOT"] = self._old
        self._tmp.cleanup()

    def _create(self, login_name: str, role: str) -> dict:
        user = auth_store.create_user(login=login_name, password="11111", role=role)
        return user

    def test_admin_deletes_worker(self) -> None:
        worker = self._create("worker1", "worker")
        response = self.client.delete(f"/api/v1/auth/users/{worker['id']}")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIsNone(auth_store.get_user(worker["id"]))
        self.assertEqual(
            [item for item in auth_store.list_users() if item["login"] == "worker1"],
            [],
        )
        audit = self.client.get("/api/v1/auth/audit").json()
        actions = [event["action"] for card in audit.get("items", []) for event in card.get("events", [])]
        self.assertIn("user_deleted", actions)

    def test_last_active_admin_protected(self) -> None:
        admin = auth_store.get_by_login("admin")
        assert admin is not None
        response = self.client.delete(f"/api/v1/auth/users/{admin['id']}")
        self.assertEqual(response.status_code, 400)
        self.assertIn("последнего", response.json()["detail"])
        self.assertIsNotNone(auth_store.get_user(admin["id"]))

    def test_second_admin_can_delete_admin(self) -> None:
        extra = self._create("admin2", "admin")
        response = self.client.delete(f"/api/v1/auth/users/{extra['id']}")
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(auth_store.get_user(extra["id"]))

    def test_worker_forbidden(self) -> None:
        worker = self._create("worker2", "worker")
        self.client.post("/api/v1/auth/login", json={"login": "worker2", "password": "11111"})
        victim = self._create("worker3", "worker")
        response = self.client.delete(f"/api/v1/auth/users/{victim['id']}")
        self.assertEqual(response.status_code, 403)
        self.assertIsNotNone(auth_store.get_user(victim["id"]))

    def test_deleted_user_sessions_gone_and_login_fails(self) -> None:
        worker = self._create("worker4", "worker")
        raw, _session_id = auth_store.issue_refresh(worker["id"])
        response = self.client.delete(f"/api/v1/auth/users/{worker['id']}")
        self.assertEqual(response.status_code, 200)
        # Сессия удалена из базы: refresh не восстанавливает вход.
        self.client.cookies.set("ft_refresh", raw)
        refreshed = self.client.post("/api/v1/auth/refresh")
        self.assertEqual(refreshed.status_code, 401)
        login_attempt = self.client.post("/api/v1/auth/login", json={"login": "worker4", "password": "11111"})
        self.assertEqual(login_attempt.status_code, 401)


if __name__ == "__main__":
    unittest.main()
