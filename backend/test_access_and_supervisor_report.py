import asyncio
from datetime import date
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from app.main import app, _supervisor_blocked, _assigned_detail
from app.routers.supervisor import assemble_report, build_operation_report, daily_report, daily_sheet_rows, expense_bucket, operation_rows_from_saved
from app.core import auth

SUPERVISOR = {"username": "alice", "name": "Alice", "role": "supervisor"}


class AccessTests(TestCase):
    def test_supervisor_policy_blocks_unscoped_and_financial_routes(self):
        for route in ["/api/trips", "/api/vehicles", "/api/journeys", "/api/dashboard/snapshot",
                      "/api/dashboard/vehicles", "/api/reports/payment-requests", "/api/reports/finance-cards",
                      "/api/vehicles/supervisors", "/api/integrations/odoo/schema"]:
            self.assertTrue(_supervisor_blocked(route), route)
        for route in ["/api/supervisor/daily-report", "/api/supervisor/performance", "/api/supervisor/daily-profit", "/api/supervisor/operation-report", "/api/dashboard/full", "/api/dashboard/vehicle-history/123"]:
            self.assertFalse(_supervisor_blocked(route), route)

    def test_http_denies_supervisor_direct_access(self):
        with patch("app.main.user_from_request", return_value=SUPERVISOR):
            client = TestClient(app)
            for route in ["/api/trips", "/api/vehicles", "/api/reports/payment-requests", "/api/dashboard/snapshot"]:
                self.assertEqual(client.get(route).status_code, 403)
            self.assertEqual(client.post("/api/vehicles/supervisors", json=[]).status_code, 403)

    def test_detail_ids_are_checked_against_assigned_data(self):
        snapshot = {"recent_journeys": [{"id": 1, "supervisor_name": "Alice"}, {"id": 2, "supervisor_name": "Bob"}]}
        with patch("app.core.scope._dashboard_cache", return_value=snapshot):
            self.assertTrue(_assigned_detail("/api/journeys/1", SUPERVISOR, "GET"))
            self.assertFalse(_assigned_detail("/api/journeys/2/timeline", SUPERVISOR, "GET"))
            self.assertFalse(_assigned_detail("/api/journeys/1", SUPERVISOR, "POST"))

    def test_report_totals_only_include_assigned_rows_and_do_not_double_count_costs(self):
        rows = [
            {"id": 1, "vehicle_id": 10, "supervisor_name": "Alice", "total_revenue": 300, "payment_request_lines": [{"total": 99}]},
            {"id": 2, "vehicle_id": 20, "supervisor_name": "Bob", "total_revenue": 9000},
            {"id": 3, "vehicle_id": 10, "supervisor_name": "Alice", "total_revenue": 100, "payment_request_lines": [{"item": "Fuel", "total": 25}]},
        ]
        report = assemble_report(rows, {1: [{"item": "Fuel", "total": 50}]}, date(2026, 11, 24), SUPERVISOR)
        self.assertEqual(report["cost"], 75)
        self.assertEqual(report["revenue"], 400)
        self.assertEqual(len(report["vehicles"]), 1)
        self.assertEqual(report["vehicles"][0]["trips"][0]["cost_items"][0]["total"], 50)

    def test_daily_sheet_is_one_row_per_assigned_vehicle_and_uses_that_dates_amounts(self):
        vehicles = [
            {"license_plate": "3-30726 AA", "driver_name": "Yonas Tadesse"},
            {"license_plate": "3-08545 AA", "driver_name": "Adisu Teshome"},
        ]
        profit_rows = [
            {"plate_number": "3-30726 AA", "driver_name": "Yonas Tadesse", "rent_amount": 180000, "daily_total_cost": 90230, "remarks": "Addis-Djibouti", "actual": "200000", "remark": "Semera agent"},
            {"plate_number": "330726", "rent_amount": 1000, "daily_total_cost": 0, "remarks": "Addis-Djibouti", "actual": "5000", "remark": "Semera agent"},
            {"plate_number": "9-99999 AA", "rent_amount": 9000, "daily_total_cost": 1000},
        ]
        rows = daily_sheet_rows(vehicles, profit_rows)
        self.assertEqual([row["plate_number"] for row in rows], ["3-30726 AA", "3-08545 AA"])
        self.assertEqual(rows[0]["rent_amount"], 181000)
        self.assertEqual(rows[0]["daily_total_cost"], 90230)
        self.assertEqual(rows[0]["remarks"], "Addis-Djibouti")
        self.assertEqual(rows[0]["actual"], "205000.00")
        self.assertEqual(rows[0]["remark"], "Semera agent")
        self.assertEqual(rows[1]["rent_amount"], 0)
        self.assertEqual(rows[1]["remarks"], "")
        self.assertIsNone(rows[1]["actual"])

    def test_operation_report_splits_that_dates_costs_and_skips_other_vehicles(self):
        self.assertEqual(expense_bucket("Fuel - Round-trip"), "fuel")
        self.assertEqual(expense_bucket("Per Diem - Standard"), "per_diem")
        self.assertEqual(expense_bucket("Loading labor"), "other")
        vehicles = [
            {"license_plate": "3-A43783/39875", "driver_name": "Demshu Deme", "vehicle_type": "High bed", "location_name": "Top 6", "trip_state": "available"},
            {"license_plate": "3-16658/34008", "driver_name": "Abdurazaq Dawud", "vehicle_type": "Truck Trailer", "location_name": "", "trip_state": "dispatched"},
        ]
        lines = [
            {"plate": "3-A43783/39875", "trip_id": 8, "source": "expense", "label": "Fuel", "amount": 203919.8},
            {"plate": "3-A43783/39875", "trip_id": 8, "source": "expense", "label": "Per Diem", "amount": 35000},
            {"plate": "3-A43783/39875", "trip_id": 8, "source": "expense", "label": "Mobile Top-up", "amount": 24150},
            {"plate": "3-A43783/39875", "trip_id": 8, "source": "request", "label": "Fuel", "amount": 999},
            {"plate": "9-99999", "trip_id": 1, "source": "expense", "label": "Fuel", "amount": 5000},
        ]
        revenue = [
            {"plate": "3-A43783/39875", "trip_id": 8, "source": "revenue_line", "amount": 12000, "note": "Car rental at Factory"},
            {"plate": "3-A43783/39875", "trip_id": 8, "source": "receivable", "amount": 440000, "note": "Old contract"},
            {"plate": "3-16658/34008", "trip_id": 9, "source": "receivable", "amount": 5000, "note": ""},
            {"plate": "9-99999", "trip_id": 1, "source": "revenue_line", "amount": 9000, "note": "Other day"},
        ]
        report = build_operation_report(vehicles, lines, revenue)
        self.assertEqual(len(report["rows"]), 2)
        first = report["rows"][0]
        self.assertEqual(first["vehicle_type"], "High bed")
        self.assertEqual(first["route"], "Top 6")
        self.assertEqual(first["fuel"], 203919.8)
        self.assertEqual(first["per_diem"], 35000)
        self.assertEqual(first["other"], 24150)
        self.assertEqual(first["total_expensive"], 263069.8)
        self.assertEqual(first["total_revenue"], 12000)
        self.assertEqual(report["rows"][1]["route"], "On road")
        self.assertEqual(report["rows"][1]["total_revenue"], 5000)
        self.assertEqual(report["totals"]["revenue"], 17000)
        self.assertEqual(report["revenue_note"], "Car rental at Factory")
        self.assertNotIn(5000, [row["fuel"] for row in report["rows"]])

    def test_saved_copy_keeps_assigned_vehicles_and_that_dates_totals(self):
        locations = [
            {"vehicle_plate": "16658-34008", "driver_name": "Abdurazaq Dawud", "supervisor_name": "Ketoran Tamana", "current_location_name": "Top 6", "state": "available"},
            {"vehicle_plate": "16651-34001", "driver_name": "Other Driver", "supervisor_name": "Dawit Gelana", "current_location_name": "", "state": "dispatched"},
        ]
        built = operation_rows_from_saved(
            "Ketoran Tamana",
            locations,
            {"1665834008": "SHACMAN"},
            [{"plate_number": "16658-34008", "rent_amount": 440000, "daily_total_cost": 263069.8, "revenue_description": "Car rental"}],
            [],
        )
        self.assertEqual(len(built["rows"]), 1)
        self.assertEqual(built["rows"][0]["vehicle_type"], "SHACMAN")
        self.assertEqual(built["rows"][0]["route"], "Top 6")
        self.assertEqual(built["rows"][0]["total_revenue"], 440000)
        self.assertEqual(built["rows"][0]["total_expensive"], 263069.8)
        self.assertEqual(built["rows"][0]["fuel"], 0)
        self.assertEqual(built["revenue_note"], "Car rental")

    def test_dashboard_drops_unscoped_company_aggregates(self):
        from app.core.scope import scope_dashboard
        data = {"summary": {"total_drivers": 99}, "payment_summary": {"company_revenue": 12345},
                "vehicles_by_brand": [{"count": 99}], "future_private_field": "secret"}
        scoped = scope_dashboard(data, SUPERVISOR)
        self.assertNotIn("payment_summary", scoped)
        self.assertNotIn("vehicles_by_brand", scoped)
        self.assertNotIn("future_private_field", scoped)
        self.assertEqual(scoped["summary"]["total_drivers"], 0)


class ReportFailureTests(IsolatedAsyncioTestCase):
    async def test_db_failure_without_saved_data_is_unavailable_not_zero(self):
        from fastapi import HTTPException
        with patch("app.routers.supervisor.fetch_trip_rows", AsyncMock(side_effect=RuntimeError("offline"))), \
             patch("app.routers.supervisor.cache_get_stale", return_value=None):
            with self.assertRaises(HTTPException) as error:
                await daily_report(date(2026, 11, 24), True, None, SUPERVISOR)
        self.assertEqual(error.exception.status_code, 503)

    async def test_saved_report_keeps_original_sync_timestamp(self):
        saved = {"synced_at": "previous", "cost": 123, "vehicles": []}
        with patch("app.routers.supervisor.fetch_trip_rows", AsyncMock(side_effect=RuntimeError("offline"))), \
             patch("app.routers.supervisor.cache_get_stale", return_value=saved):
            report = await daily_report(date(2026, 11, 24), True, None, SUPERVISOR)
        self.assertEqual(report["synced_at"], "previous")
        self.assertEqual(report["cost"], 123)
        self.assertTrue(report["saved"])

    async def test_shared_fallback_password_is_not_accepted(self):
        with patch.object(auth, "USERS", {"alice": {**SUPERVISOR, "password": "$2b$invalid"}}), \
             patch.object(auth, "_verify_password", return_value=False), \
             patch.object(auth, "_authenticate_odoo_xmlrpc", return_value=None):
            self.assertIsNone(await auth.authenticate("alice", "123"))
