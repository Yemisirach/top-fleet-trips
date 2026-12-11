"""Background fleet store loop — continuously refreshes cached reports from live Odoo."""

import asyncio
import logging
import sys
import os
from datetime import datetime
from zoneinfo import ZoneInfo

# Add backend path for imports
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

from app.core.database import AsyncSessionLocal
from app.core.server_cache import cache_mark_synced, cache_stored_at, cache_sync_status
from app.core.settings import get_settings
from app.routers.dashboard import get_full_dashboard
from app.routers.journeys import get_journeys
from app.routers.reports import (
    _load_payment_requests,
    current_location_report,
    current_location_summary_report,
    daily_profit_report,
    finance_cards_report,
    finance_summary_report,
    income_statement_report,
)
from app.routers.trips import list_trips
from app.routers.vehicles import list_vehicles

logger = logging.getLogger("fleet.store_loop")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

settings = get_settings()
STORE_USER = {"role": "manager", "username": "fleet-store", "name": "Fleet store"}


async def _refresh(name: str, cache_key: str, call) -> bool:
    before = cache_stored_at(cache_key)
    try:
        async with AsyncSessionLocal() as db:
            await asyncio.wait_for(call(db), timeout=settings.db_query_timeout_seconds + 1)
    except Exception as exc:
        logger.warning("fleet store loop %s failed: %s", name, type(exc).__name__)
        return False
    after = cache_stored_at(cache_key)
    return bool(after and after != before)


async def _store_operation_cost_split(db):
    from app.routers.supervisor import store_operation_cost_split

    day = datetime.now(ZoneInfo("Africa/Addis_Ababa")).date()
    return await store_operation_cost_split(db, day)


async def sync_fleet_store(source: str) -> dict:
    """Refresh the saved fleet copy. One dataset at a time, so the pool stays free."""
    jobs = [
        ("payments", "fleet:reports:payment-requests:v2-trip", lambda db: _load_payment_requests(db, "fleet:reports:payment-requests:v2-trip")),
        ("locations", "fleet:reports:current-location:v3", lambda db: current_location_report(refresh=True, db=db, user=STORE_USER)),
        ("location-summary", "fleet:reports:current-location-summary:v4", lambda db: current_location_summary_report(refresh=True, db=db, user=STORE_USER)),
        ("dashboard", "fleet:dashboard:full:v7", lambda db: get_full_dashboard(mode="live", refresh=True, db=db, user=STORE_USER)),
        ("finance-cards", "fleet:reports:finance-cards:v7:today", lambda db: finance_cards_report(as_of=None, refresh=True, db=db)),
        ("finance-daily", "fleet:reports:finance-summary:v7:daily:all::", lambda db: finance_summary_report(period="daily", group_by="all", from_date=None, to_date=None, refresh=True, db=db)),
        ("finance-weekly", "fleet:reports:finance-summary:v7:weekly:all::", lambda db: finance_summary_report(period="weekly", group_by="all", from_date=None, to_date=None, refresh=True, db=db)),
        ("finance-monthly", "fleet:reports:finance-summary:v7:monthly:all::", lambda db: finance_summary_report(period="monthly", group_by="all", from_date=None, to_date=None, refresh=True, db=db)),
        ("finance-yearly", "fleet:reports:finance-summary:v7:yearly:all::", lambda db: finance_summary_report(period="yearly", group_by="all", from_date=None, to_date=None, refresh=True, db=db)),
        ("daily-profit", "fleet:reports:daily-profit:v19:today", lambda db: daily_profit_report(report_date=None, refresh=True, db=db, user=STORE_USER)),
        ("income", "fleet:reports:income-statement:v2", lambda db: income_statement_report(refresh=True, db=db)),
        ("trips", "fleet:trips:list:v1:0:500", lambda db: list_trips(skip=0, limit=500, refresh=True, db=db)),
        ("vehicles", "fleet:vehicles:list:v1:0:500", lambda db: list_vehicles(skip=0, limit=500, refresh=True, db=db)),
        ("journeys", "fleet:journeys:list:v3::::::True", lambda db: get_journeys(plate=None, driver=None, from_date=None, to_date=None, status=None, include_trips=True, refresh=True, db=db)),
        ("operation-cost-split", f"fleet:reports:operation-cost-split:v1:{datetime.now(ZoneInfo('Africa/Addis_Ababa')).date().isoformat()}", _store_operation_cost_split),
    ]
    stored: list[str] = []
    failed: list[str] = []
    for name, cache_key, call in jobs:
        if await _refresh(name, cache_key, call):
            stored.append(name)
        else:
            failed.append(name)
    if stored:
        status = cache_mark_synced(source, stored, failed)
    else:
        status = cache_sync_status()
        status["live"] = False
        status["failed"] = failed
    status["stored_count"] = len(stored)
    status["failed_count"] = len(failed)
    logger.info("fleet store loop %s stored=%s failed=%s", source, len(stored), len(failed))
    return status


async def store_loop() -> None:
    await asyncio.sleep(20)  # Initial delay to let API start
    while True:
        started = asyncio.get_running_loop().time()
        try:
            await sync_fleet_store("background-loop")
        except Exception:
            logger.exception("fleet store background loop failed")
        elapsed = asyncio.get_running_loop().time() - started
        await asyncio.sleep(max(5, 30 - elapsed))


def main() -> None:
    asyncio.run(store_loop())


if __name__ == "__main__":
    main()