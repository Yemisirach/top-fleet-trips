import re
import sqlite3
from datetime import date
from unittest import TestCase, IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from app.services.report_dates import payment_lines_sql, revenue_day_sql
from app.routers import supervisor


class DateRulesTests(TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript("""
            CREATE TABLE payment_request(id, trip_id, name, create_date, write_date, confirm_date, approve_date, amount_birr, amount);
            CREATE TABLE payment_request_line(id, payment_request_id, item, description, quantity, amount, total);
            INSERT INTO payment_request VALUES
              (1, 1, 'same day', '2026-12-10 22:00', '2026-12-12', '2026-12-11 08:00', '2026-12-12', 100, 100),
              (2, 2, 'confirmed later', '2026-12-11 08:00', '2026-12-12', '2026-12-12', '2026-12-12', 200, 200),
              (3, 3, 'not approved', '2026-12-11 08:00', '2026-12-11', NULL, NULL, 300, 300),
              (4, 4, 'previous day', '2026-12-10 08:00', '2026-12-11', '2026-12-11', '2026-12-11', 400, 400);
            INSERT INTO payment_request_line VALUES (1, 1, 'fuel', '', 2, 30, 60), (2, 1, 'fee', '', 1, 40, 40);
        """)

    def sql(self, statement):
        # Execute the production predicates with equivalent SQLite EAT date conversion.
        return re.sub(r"\((\w+\.\w+) AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa'\)::date", r"date(\1, '+3 hours')", statement)

    def test_supervisor_same_day_confirmed_payment_survives_later_edit(self):
        rows = self.db.execute(self.sql(payment_lines_sql(True)), {"report_date": "2026-12-11"}).fetchall()
        self.assertEqual([row[0] for row in rows], [1, 1])
        self.assertEqual(sum(row[-1] for row in rows), 100)  # header is not added again

    def test_manager_counts_approved_requests_on_creation_day(self):
        rows = self.db.execute(self.sql(payment_lines_sql()), {"report_date": "2026-12-11"}).fetchall()
        self.assertEqual({row[0] for row in rows}, {1, 2})
        self.assertEqual(sum(row[-1] for row in rows), 300)

    def test_revenue_matches_own_creation_or_update_and_local_midnight(self):
        self.db.executescript("""CREATE TABLE trip_receivable(create_date, write_date);
            INSERT INTO trip_receivable VALUES ('2026-12-10 22:00', '2026-12-12'),
            ('2026-12-01', '2026-12-11 09:00'), ('2026-12-10 20:59', '2026-12-12');""")
        rows = self.db.execute(self.sql('SELECT * FROM trip_receivable rr WHERE ' + revenue_day_sql()), {"report_date": "2026-12-11"}).fetchall()
        self.assertEqual(len(rows), 2)

    def test_line_only_costs_are_added_once_and_scoped(self):
        report = supervisor.build_operation_report(
            [{"license_plate": "123", "driver_name": "Driver"}],
            [{"plate": "123", "trip_id": 1, "source": "line", "label": "Fuel", "amount": 60, "request_name": "REQ1"},
             {"plate": "123", "trip_id": 1, "source": "line", "label": "Per diem", "amount": 40, "request_name": "REQ1"},
             {"plate": "456", "trip_id": 2, "source": "line", "label": "Fuel", "amount": 900}], [])
        self.assertEqual(report["totals"]["expensive"], 100)
        self.assertEqual(report["rows"][0]["fuel"], 60)


class RecoveryTests(IsolatedAsyncioTestCase):
    async def test_failed_query_preserves_complete_cached_report(self):
        saved = {"rows": [{"plate": "123"}], "totals": {"revenue": 99}}
        with patch.object(supervisor, 'saved_operation_report', return_value=saved), patch.object(supervisor, 'database_reachable', return_value=True), patch.object(supervisor, 'assigned_vehicles', AsyncMock(return_value=[])), patch.object(supervisor, 'operation_cost_lines', AsyncMock(side_effect=RuntimeError('offline'))), patch.object(supervisor, 'cache_set') as write, patch.object(supervisor, 'mark_database_unreachable'):
            result = await supervisor.supervisor_operation_report(date(2026, 12, 11), True, None, {"role": "supervisor", "name": "Alice"})
        self.assertEqual(result, saved)
        write.assert_not_called()

    async def test_failed_query_without_saved_report_is_503(self):
        with patch.object(supervisor, 'saved_operation_report', return_value=None), patch.object(supervisor, 'database_reachable', return_value=False):
            with self.assertRaises(HTTPException) as error:
                await supervisor.supervisor_operation_report(date(2026, 12, 11), True, None, {"role": "supervisor", "name": "Alice"})
        self.assertEqual(error.exception.status_code, 503)

    async def test_supervisor_daily_sheet_keeps_vehicle_identity(self):
        report = {"rows": [{"plate_number": "123", "driver_name": "Driver", "total_revenue": 100, "total_expensive": 30}]}
        with patch.object(supervisor, 'supervisor_operation_report', AsyncMock(return_value=report)):
            result = await supervisor.supervisor_daily_profit(date(2026, 12, 11), False, None, None, {"role": "supervisor", "name": "Alice"})
        self.assertEqual(result["rows"][0]["plate_number"], "123")
        self.assertEqual(result["rows"][0]["driver_name"], "Driver")
        self.assertEqual(result["totals"]["cost_total"], 30)

    async def test_expired_supervisor_cache_attempts_live_refresh(self):
        saved = {"rows": [{"plate_number": "123"}], "totals": {"revenue": 99}}
        with patch.object(supervisor, 'saved_operation_report', return_value=saved), patch.object(supervisor, 'cache_get', return_value=None), patch.object(supervisor, 'database_reachable', return_value=True), patch.object(supervisor, 'assigned_vehicles', AsyncMock(return_value=[])), patch.object(supervisor, 'operation_cost_lines', AsyncMock(return_value=[])) as costs, patch.object(supervisor, 'operation_revenue_lines', AsyncMock(return_value=[])), patch.object(supervisor, 'cache_set'):
            await supervisor.supervisor_operation_report(date(2026, 12, 11), False, None, {"role": "supervisor", "name": "Alice"})
        costs.assert_awaited_once()
