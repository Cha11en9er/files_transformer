# -*- coding: utf-8 -*-
"""Фирмы, ставки, акцепт, курс, архив и разрешительные. Выгрузка Excel не меняется."""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient

from app.main import create_app
from app.services import auth_store, desk, history_store


CBR_XML = """<?xml version="1.0" encoding="windows-1251"?>
<ValCurs Date="28.11.2026" name="Foreign Currency Market">
  <Valute ID="R01235">
    <NumCode>840</NumCode>
    <CharCode>USD</CharCode>
    <Nominal>1</Nominal>
    <Name>US Dollar</Name>
    <Value>79,2500</Value>
  </Valute>
</ValCurs>
"""


class DeskRulesTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="desk_test_", ignore_cleanup_errors=True)
        base = Path(self._tmp.name)
        self._old = {
            "AUTH_ROOT": os.environ.get("AUTH_ROOT"),
            "HISTORY_ROOT": os.environ.get("HISTORY_ROOT"),
            "CATALOG_ROOT": os.environ.get("CATALOG_ROOT"),
            "SCHEMES_ROOT": os.environ.get("SCHEMES_ROOT"),
            "AUTH_SECRET": os.environ.get("AUTH_SECRET"),
        }
        os.environ["AUTH_ROOT"] = str(base / "auth")
        os.environ["HISTORY_ROOT"] = str(base / "history")
        os.environ["CATALOG_ROOT"] = str(base / "catalog")
        os.environ["SCHEMES_ROOT"] = str(base / "schemes")
        os.environ["AUTH_SECRET"] = "test-secret-value"
        auth_store.init_db()
        history_store.init_history_db()
        desk.init_db()
        self.client = TestClient(create_app(), follow_redirects=False)
        self.worker = auth_store.create_user(login="worker1", password="11111", role="worker")
        self.admin = auth_store.create_user(login="boss", password="11111", role="admin")
        src = base / "a.xlsx"
        src.write_bytes(b"aa")
        self.shipment = history_store.create_draft(
            title="INV-9",
            profile_type="18233",
            workspace={
                "title": "INV-9",
                "header_fields": {"invoice_no": "INV-9", "currency": "USD"},
                "items": [
                    {
                        "id": "row-1",
                        "article": "Bolt",
                        "commercial_data": {"qty": 2},
                        "customs_data": {"hs_code": "7318159008", "description_ru": "болт"},
                    }
                ],
            },
            sources=[(src, "a.xlsx")],
            owner_user_id=self.worker["id"],
            owner_login=self.worker["login"],
        )
        self.client.post("/api/v1/auth/login", json={"login": "worker1", "password": "11111"})

    def tearDown(self) -> None:
        for key, value in self._old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self._tmp.cleanup()

    def test_missing_rate_blocks_accept_and_keeps_workspace(self) -> None:
        before = history_store.get_shipment(self.shipment)
        assert before is not None
        stamp = before["updated_at"]
        ws_before = (history_store.history_root() / self.shipment / "workspace.json").read_text(encoding="utf-8")
        blocked = self.client.post(f"/api/v1/history/{self.shipment}/accept", json={"status": "accepted"})
        self.assertEqual(blocked.status_code, 400)
        review = self.client.post(
            f"/api/v1/history/{self.shipment}/classification/check",
            json={"items": before["workspace"]["items"]},
        ).json()
        self.assertEqual(review["problem_count"], 1)
        self.assertFalse(review["can_accept"])
        self.assertEqual(review["lines"][0]["duty"], "")
        marked = self.client.post(f"/api/v1/history/{self.shipment}/accept", json={"status": "review"})
        self.assertEqual(marked.status_code, 200)
        self.assertEqual(marked.json()["accept_status"], "review")
        after = history_store.get_shipment(self.shipment)
        assert after is not None
        self.assertEqual(after["updated_at"], stamp)
        ws_after = (history_store.history_root() / self.shipment / "workspace.json").read_text(encoding="utf-8")
        self.assertEqual(ws_before, ws_after)

    def test_rate_and_one_firm(self) -> None:
        saved = self.client.post(
            "/api/v1/duty-rates",
            json={"code": "7318 15 900 8", "duty": "5%", "vat": "20%", "excise": ""},
        )
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json()["code"], "7318159008")
        review = self.client.post(
            f"/api/v1/history/{self.shipment}/classification/check",
            json={"items": history_store.get_shipment(self.shipment)["workspace"]["items"]},
        ).json()
        self.assertTrue(review["can_accept"])
        self.assertEqual(review["lines"][0]["duty"], "5%")
        accepted = self.client.post(f"/api/v1/history/{self.shipment}/accept", json={"status": "accepted"})
        self.assertEqual(accepted.status_code, 200)
        firm = self.client.post("/api/v1/firms", json={"name": "ООО Ромашка", "email": "a@b.c"}).json()
        bound = self.client.post(f"/api/v1/history/{self.shipment}/firm", json={"firm_id": firm["id"]})
        self.assertEqual(bound.status_code, 200)
        self.assertEqual(bound.json()["firm_name"], "ООО Ромашка")
        other = self.client.post("/api/v1/firms", json={"name": "ООО Василёк"}).json()
        rebound = self.client.post(f"/api/v1/history/{self.shipment}/firm", json={"firm_id": other["id"]})
        self.assertEqual(rebound.json()["firm_name"], "ООО Василёк")
        listed = self.client.get("/api/v1/history/").json()["items"]
        row = next(item for item in listed if item["id"] == self.shipment)
        self.assertEqual(row["firm_id"], other["id"])
        self.assertFalse(self.client.get("/api/v1/firms").json()["mail_enabled"])
        self.client.post("/api/v1/auth/logout")
        self.client.post("/api/v1/auth/login", json={"login": "boss", "password": "11111"})
        blocked_delete = self.client.delete(f"/api/v1/firms/{other['id']}")
        self.assertEqual(blocked_delete.status_code, 409)

    def test_template_admin_only_and_permit_rejects_xml(self) -> None:
        denied = self.client.post("/api/v1/doc-templates", json={"name": "Общий", "header_text": "шапка"})
        self.assertEqual(denied.status_code, 403)
        xml = self.client.post(
            f"/api/v1/history/{self.shipment}/permits",
            files={"file": ("decl.xml", b"<dt/>", "application/xml")},
        )
        self.assertEqual(xml.status_code, 400)
        pdf = self.client.post(
            f"/api/v1/history/{self.shipment}/permits",
            files={"file": ("scan.pdf", b"%PDF-1.4", "application/pdf")},
        )
        self.assertEqual(pdf.status_code, 200)
        names = [item["name"] for item in self.client.get(f"/api/v1/history/{self.shipment}/permits").json()["items"]]
        self.assertEqual(names, ["scan.pdf"])
        sources = history_store.get_shipment(self.shipment)["sources"]
        self.assertTrue(all(item["name"] != "scan.pdf" for item in sources))

    def test_archive_match_and_cbr_and_journal_purge(self) -> None:
        src = Path(self._tmp.name) / "b.xlsx"
        src.write_bytes(b"bb")
        other = history_store.create_draft(
            title="Старая ткань",
            profile_type="18233",
            workspace={
                "title": "Старая ткань",
                "items": [
                    {
                        "id": "old",
                        "article": "Bolt",
                        "customs_data": {"hs_code": "7318159008", "description_ru": "болт"},
                        "commercial_data": {"qty": 1},
                    }
                ],
            },
            sources=[(src, "b.xlsx")],
            owner_user_id=self.worker["id"],
            owner_login="worker1",
        )
        found = self.client.post(
            "/api/v1/archive/match",
            json={"article": "bolt", "exclude_id": self.shipment},
        ).json()
        self.assertEqual(found["items"][0]["shipment_id"], other)
        self.assertEqual(found["items"][0]["hs_code"], "7318159008")
        quote = desk.parse_cbr_xml(CBR_XML, "USD")
        self.assertEqual(quote["text"], "79.25")
        self.assertEqual(desk.parse_cbr_xml(CBR_XML, "usd")["per_unit"], 79.25)
        old = (date.today() - timedelta(days=400)).isoformat() + "T00:00:00Z"
        with auth_store._db() as conn:
            conn.execute(
                """
                INSERT INTO audit_events (id, created_at, user_id, login, action, shipment_id, title, invoice_no, detail)
                VALUES ('old-1', ?, '', 'worker1', 'login', '', '', '', '')
                """,
                (old,),
            )
        self.client.post("/api/v1/auth/logout")
        self.client.post("/api/v1/auth/login", json={"login": "boss", "password": "11111"})
        purged = self.client.post("/api/v1/auth/audit/purge")
        self.assertEqual(purged.status_code, 200)
        self.assertGreaterEqual(purged.json()["deleted"], 1)
        self.assertIsNotNone(history_store.get_shipment(self.shipment))
        worker_purge = TestClient(create_app(), follow_redirects=False)
        worker_purge.post("/api/v1/auth/login", json={"login": "worker1", "password": "11111"})
        self.assertEqual(worker_purge.post("/api/v1/auth/audit/purge").status_code, 403)


if __name__ == "__main__":
    unittest.main()
