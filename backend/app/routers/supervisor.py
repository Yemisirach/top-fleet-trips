"""Daily costs and revenue, scoped before anything is returned or cached."""
from calendar import monthrange
import asyncio
from datetime import date, datetime, timedelta, timezone
from typing import Optional
import hashlib
import json
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import text, bindparam
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_user
from app.core.database import AsyncSessionLocal, get_session, mark_database_unreachable
from app.core.scope import names_match, plate_key
from app.routers.reports import _daily_profit_totals, daily_profit_report
from app.core.server_cache import cache_get, cache_get_stale, cache_set
from app.services.journey_assembly import fetch_trip_rows

router = APIRouter()


def assemble_report(rows, expenses, report_date, user):
    vehicles = {}
    for row in rows:
        if user.get("role") == "supervisor" and not names_match(row.get("supervisor_name"), user.get("name") or user.get("username")):
            continue
        vehicle = vehicles.setdefault(row["vehicle_id"], {
            "vehicle_id": row["vehicle_id"], "plate": row.get("license_plate"),
            "cost": 0, "revenue": 0, "trips": [],
        })
        lines = expenses.get(row["id"])
        source = "trip_expense_line"
        if lines is None:
            source = "payment_request"
            lines = row.get("payment_request_lines") or []
            if isinstance(lines, str):
                lines = json.loads(lines)
        cost = sum(float(line.get("total") or 0) for line in lines)
        revenue = float(row.get("total_revenue") or 0)
        vehicle["cost"] += cost
        vehicle["revenue"] += revenue
        vehicle["trips"].append({
            "id": row["id"], "reference": row.get("name"), "cost_source": source,
            "cost_items": lines, "cost": cost, "revenue": revenue,
            "unconfirmed_revenue": float(row.get("unconfirmed_revenue") or 0),
        })
    return {
        "report_date": report_date.isoformat(), "source": "odoo", "saved": False,
        "synced_at": datetime.now(timezone.utc).isoformat(),
        "date_basis": "Receivable created or updated on the selected day only.",
        "vehicles": list(vehicles.values()),
        "cost": sum(v["cost"] for v in vehicles.values()),
        "revenue": sum(v["revenue"] for v in vehicles.values()),
    }


@router.get("/daily-report")
async def daily_report(
    report_date: Optional[date] = Query(None), refresh: bool = Query(False),
    db: AsyncSession = Depends(get_session), user: dict = Depends(require_user),
):
    day = report_date or datetime.now(ZoneInfo("Africa/Addis_Ababa")).date()
    identity = hashlib.sha256(json.dumps([user.get("username"), user.get("role"), user.get("name")]).encode()).hexdigest()
    key = f"fleet:supervisor:daily:v5:{identity}:{day}"
    if not refresh:
        cached = cache_get(key)
        if cached is not None:
            return {**cached, "saved": True}
    try:
        rows = await fetch_trip_rows(db, activity_date=day)
        if user.get("role") == "supervisor":
            rows = [r for r in rows if names_match(r.get("supervisor_name"), user.get("name") or user.get("username"))]
        expenses = {}
        if rows:
            trip_ids = [r["id"] for r in rows]
            # Supervisor: payment request = created AND confirmed on SAME report date
            # Also include trip_expense_line for the same date
            result = await db.execute(text("""
                SELECT el.trip_id, et.name AS item, el.description, el.quantity, el.amount,
                       COALESCE(el.total_expense, el.amount * COALESCE(el.quantity, 1), 0) AS total
                FROM trip_expense_line el
                LEFT JOIN trip_expense_type et ON et.id = el.expense_type_id
                WHERE el.trip_id IN :ids
                  AND (
                    (el.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                    OR (el.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                  )
                ORDER BY el.id
            """).bindparams(bindparam("ids", expanding=True)), {"ids": trip_ids, "report_date": day})
            for record in result.mappings():
                line = dict(record)
                expenses.setdefault(line.pop("trip_id"), []).append(line)

            # Add payment requests: created AND confirmed/approved on SAME report date
            result = await db.execute(text("""
                SELECT pr.trip_id, pr.name AS item, '' AS description, 1 AS quantity,
                       COALESCE(pr.amount_birr, pr.amount, 0) AS amount,
                       COALESCE(pr.amount_birr, pr.amount, 0) AS total
                FROM payment_request pr
                WHERE pr.trip_id IN :ids
                  AND COALESCE(pr.amount_birr, pr.amount, 0) <> 0
                  AND (pr.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                  AND (pr.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                  AND (
                    (pr.confirm_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                    OR (pr.approve_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                  )
            """).bindparams(bindparam("ids", expanding=True)), {"ids": trip_ids, "report_date": day})
            for record in result.mappings():
                line = dict(record)
                expenses.setdefault(line.pop("trip_id"), []).append(line)

            # Add payment request lines: created AND confirmed/approved on SAME report date
            result = await db.execute(text("""
                SELECT pr.trip_id, btrim(COALESCE(prl.item, '') || ' ' || COALESCE(prl.description, '')) AS item,
                       '' AS description, COALESCE(prl.quantity, 1) AS quantity,
                       COALESCE(prl.amount, 0) AS amount,
                       COALESCE(prl.total, prl.amount * COALESCE(prl.quantity, 1), 0) AS total
                FROM payment_request pr
                JOIN payment_request_line prl ON prl.payment_request_id = pr.id
                WHERE pr.trip_id IN :ids
                  AND COALESCE(prl.total, prl.amount * COALESCE(prl.quantity, 1), 0) <> 0
                  AND (pr.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                  AND (pr.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                  AND (
                    (pr.confirm_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                    OR (pr.approve_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                  )
            """).bindparams(bindparam("ids", expanding=True)), {"ids": trip_ids, "report_date": day})
            for record in result.mappings():
                line = dict(record)
                expenses.setdefault(line.pop("trip_id"), []).append(line)
        payload = assemble_report(rows, expenses, day, user)
        cache_set(key, payload)
        return payload
    except Exception:
        cached = cache_get_stale(key)
        if cached is not None:
            return {**cached, "saved": True, "warning": "Odoo is unavailable. Showing the last successful sync for this date."}
        raise HTTPException(status_code=503, detail="No synced report is available for this date. Odoo did not answer.")


async def assigned_plate_keys(db: AsyncSession, user: dict) -> set:
    name = str(user.get("name") or user.get("username") or "").strip()
    result = await db.execute(text("""
        SELECT DISTINCT v.license_plate
        FROM fleet_vehicle v
        JOIN LATERAL (
            SELECT fvs.user_id
            FROM fleet_vehicle_supervisor fvs
            WHERE fvs.vehicle_id = v.id
            ORDER BY fvs.write_date DESC NULLS LAST, fvs.create_date DESC NULLS LAST, fvs.id DESC
            LIMIT 1
        ) vehicle_supervisor ON true
        JOIN res_users supervisor_user ON supervisor_user.id = vehicle_supervisor.user_id
        JOIN res_partner supervisor_partner ON supervisor_partner.id = supervisor_user.partner_id
        WHERE lower(btrim(supervisor_partner.name)) = lower(btrim(:name))
    """), {"name": name})
    return {plate_key(row[0]) for row in result.fetchall() if plate_key(row[0])}


def _join_unique(values):
    seen = set()
    ordered = []
    for value in values:
        text_value = str(value or "").strip()
        if not text_value or text_value in seen:
            continue
        seen.add(text_value)
        ordered.append(text_value)
    return " · ".join(ordered)


def _actual_total(values):
    numbers = []
    text_values = []
    for value in values:
        text_value = str(value or "").strip()
        if not text_value:
            continue
        try:
            numbers.append(float(text_value.replace(",", "")))
        except ValueError:
            text_values.append(text_value)
    if numbers and not text_values:
        return "{:.2f}".format(sum(numbers))
    return _join_unique(text_values) or None


def daily_sheet_rows(vehicles, profit_rows):
    """One row per assigned vehicle. Amounts come only from that date's rows."""
    grouped = {}
    for row in profit_rows or []:
        key = plate_key(row.get("plate_number"))
        if not key:
            continue
        bucket = grouped.setdefault(key, {
            "revenue": 0.0,
            "cost": 0.0,
            "unconfirmed": 0.0,
            "driver": "",
            "remarks": [],
            "actuals": [],
            "notes": [],
        })
        bucket["revenue"] += float(row.get("rent_amount") or 0)
        bucket["cost"] += float(row.get("daily_total_cost") or 0)
        bucket["unconfirmed"] += float(row.get("unconfirmed_amount") or 0)
        if not bucket["driver"] and row.get("driver_name"):
            bucket["driver"] = row.get("driver_name")
        if row.get("remarks"):
            bucket["remarks"].append(row.get("remarks"))
        if row.get("actual") not in (None, ""):
            bucket["actuals"].append(row.get("actual"))
        if row.get("remark") or row.get("revenue_description"):
            bucket["notes"].append(row.get("remark") or row.get("revenue_description"))
    rows = []
    seen = set()
    for vehicle in vehicles or []:
        plate = vehicle.get("license_plate") or vehicle.get("plate") or ""
        key = plate_key(plate)
        if not key or key in seen:
            continue
        seen.add(key)
        bucket = grouped.get(key) or {}
        rows.append({
            "no": len(rows) + 1,
            "row_key": key,
            "driver_name": bucket.get("driver") or vehicle.get("driver_name") or "Unassigned",
            "plate_number": plate,
            "remarks": _join_unique(bucket.get("remarks") or []),
            "rent_amount": float(bucket.get("revenue") or 0),
            "daily_total_cost": float(bucket.get("cost") or 0),
            "unconfirmed_amount": float(bucket.get("unconfirmed") or 0),
            "actual": _actual_total(bucket.get("actuals") or []),
            "remark": _join_unique(bucket.get("notes") or []),
        })
    return rows


def expense_bucket(label: str) -> str:
    text_value = str(label or "").lower()
    if "fuel" in text_value or "ነዳጅ" in text_value:
        return "fuel"
    if any(word in text_value for word in ("per diem", "perdiem", "overtime", "allowance")):
        return "per_diem"
    return "other"


def route_assignment(location: str, state: str) -> str:
    name = str(location or "").strip()
    if name and name.lower() not in {"unknown", "pending", "none", "n/a", "-"}:
        return name
    if str(state or "").strip().lower() in {"dispatched", "in_progress", "assigned", "on_road", "on road"}:
        return "On road"
    return ""


def build_operation_report(vehicles, cost_lines, revenue_rows):
    """One row per assigned vehicle. Costs are split from that date's stored lines."""
    request_trips = {
        line.get("trip_id")
        for line in cost_lines or []
        if line.get("source") == "request" and line.get("trip_id")
    }
    erp_totals = {}
    splits = {}
    uncovered = {}
    for line in cost_lines or []:
        key = plate_key(line.get("plate") or line.get("plate_number"))
        if not key:
            continue
        amount = float(line.get("amount") or 0)
        if amount == 0:
            continue
        if line.get("source") == "request":
            erp_totals[key] = erp_totals.get(key, 0.0) + amount
            continue
        # A same-day payment request already carries these lines. Do not add the expense copy too.
        if line.get("source") == "expense" and line.get("trip_id") in request_trips:
            continue
        target = splits if line.get("source") == "line" or line.get("trip_id") in request_trips else uncovered
        bucket = target.setdefault(key, {"fuel": 0.0, "per_diem": 0.0, "other": 0.0})
        bucket[expense_bucket(line.get("label"))] += amount
    costs = {}
    for key in set(erp_totals) | set(splits) | set(uncovered):
        bucket = dict(uncovered.get(key) or {"fuel": 0.0, "per_diem": 0.0, "other": 0.0})
        if key in erp_totals:
            split = splits.get(key) or {"fuel": 0.0, "per_diem": 0.0, "other": 0.0}
            split_sum = split["fuel"] + split["per_diem"] + split["other"]
            if split_sum:
                split = dict(split)
                split["other"] += erp_totals[key] - split_sum
            else:
                split = {"fuel": 0.0, "per_diem": 0.0, "other": erp_totals[key]}
            for name in ("fuel", "per_diem", "other"):
                bucket[name] += split[name]
        costs[key] = bucket
    revenue = {}
    notes_by_plate = {}
    fallback_cost = {}
    for row in revenue_rows or []:
        key = plate_key(row.get("plate_number") or row.get("plate"))
        if not key:
            continue
        amount = row.get("amount")
        if amount is None:
            amount = row.get("rent_amount") or 0
        revenue[key] = revenue.get(key, 0.0) + float(amount or 0)
        note = row.get("revenue_description") or row.get("remark") or row.get("note") or ""
        if str(note).strip():
            notes_by_plate.setdefault(key, []).append(str(note).strip())
        cost = float(row.get("daily_total_cost") or 0)
        if cost:
            fallback_cost[key] = fallback_cost.get(key, 0.0) + cost
    payments = {}
    for line in cost_lines or []:
        if line.get("source") != "request":
            continue
        key = plate_key(line.get("plate") or line.get("plate_number"))
        if not key:
            continue
        name = str(line.get("request_name") or "Request").strip() or "Request"
        bucket = payments.setdefault(key, {})
        bucket[name] = bucket.get(name, 0.0) + float(line.get("amount") or 0)
    rows = []
    notes = []
    seen = set()
    for vehicle in vehicles or []:
        plate = vehicle.get("license_plate") or vehicle.get("plate") or ""
        key = plate_key(plate)
        if not key or key in seen:
            continue
        seen.add(key)
        cost = dict(costs.get(key) or {"fuel": 0.0, "per_diem": 0.0, "other": 0.0})
        if cost["fuel"] == 0 and cost["per_diem"] == 0 and cost["other"] == 0 and fallback_cost.get(key):
            cost["other"] = fallback_cost[key]
        total_expensive = cost["fuel"] + cost["per_diem"] + cost["other"]
        total_revenue = float(revenue.get(key) or 0)
        payment_requested = " · ".join(
            f"{name} {amount:,.2f}" for name, amount in (payments.get(key) or {}).items()
        )
        rows.append({
            "no": len(rows) + 1,
            "plate_number": plate,
            "vehicle_type": "",
            "payment_requested": payment_requested,
            "driver_name": vehicle.get("driver_name") or "Unassigned",
            "route": route_assignment(vehicle.get("location_name"), vehicle.get("trip_state")),
            "fuel": cost["fuel"],
            "per_diem": cost["per_diem"],
            "other": cost["other"],
            "total_expensive": total_expensive,
            "total_revenue": total_revenue,
            "remark": _join_unique(notes_by_plate.get(key) or []),
        })
        notes.extend(notes_by_plate.get(key) or [])
    totals = {
        "fuel": sum(row["fuel"] for row in rows),
        "per_diem": sum(row["per_diem"] for row in rows),
        "other": sum(row["other"] for row in rows),
        "expensive": sum(row["total_expensive"] for row in rows),
        "revenue": sum(row["total_revenue"] for row in rows),
    }
    return {"rows": rows, "totals": totals, "revenue_note": _join_unique(notes)}


async def assigned_vehicles(db: AsyncSession, name: str):
    result = await db.execute(text("""
        SELECT
            v.license_plate,
            COALESCE(driver.name, '') AS driver_name,
            COALESCE(model.name, '') AS vehicle_type,
            COALESCE(loc.name, '') AS location_name,
            COALESCE(latest.state, '') AS trip_state
        FROM fleet_vehicle v
        JOIN LATERAL (
            SELECT fvs.user_id
            FROM fleet_vehicle_supervisor fvs
            WHERE fvs.vehicle_id = v.id
            ORDER BY fvs.write_date DESC NULLS LAST, fvs.create_date DESC NULLS LAST, fvs.id DESC
            LIMIT 1
        ) vehicle_supervisor ON true
        JOIN res_users supervisor_user ON supervisor_user.id = vehicle_supervisor.user_id
        JOIN res_partner supervisor_partner ON supervisor_partner.id = supervisor_user.partner_id
        LEFT JOIN hr_employee driver ON driver.id = COALESCE(v.employee, v.driver_id)
        LEFT JOIN fleet_vehicle_model model ON model.id = v.model_id
        LEFT JOIN LATERAL (
            SELECT t.current_location_id, t.state
            FROM trip_trip t
            WHERE t.vehicle_id = v.id
            ORDER BY COALESCE(t.departure_date, t.create_date) DESC NULLS LAST, t.id DESC
            LIMIT 1
        ) latest ON true
        LEFT JOIN trip_location loc ON loc.id = latest.current_location_id
        WHERE lower(btrim(supervisor_partner.name)) = lower(btrim(:name))
          AND COALESCE(v.active, true) = true
        ORDER BY driver.name NULLS LAST, v.license_plate
    """), {"name": name})
    return result.mappings().all()


async def operation_cost_lines(db: AsyncSession, report_date: date):
    result = await db.execute(text("""
        SELECT v.license_plate AS plate, t.id AS trip_id, 'expense' AS source,
               btrim(COALESCE(et.name, '') || ' ' || COALESCE(el.description, '')) AS label,
               COALESCE(el.total_expense, 0) AS amount,
               NULL::text AS request_name
        FROM trip_expense_line el
        JOIN trip_trip t ON t.id = el.trip_id
        JOIN fleet_vehicle v ON v.id = t.vehicle_id
        LEFT JOIN trip_expense_type et ON et.id = el.expense_type_id
        WHERE (el.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
           OR (el.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
        UNION ALL
        SELECT v.license_plate, pr.trip_id, 'request',
               COALESCE(NULLIF(btrim(pr.name), ''), 'Request'),
               COALESCE(pr.amount_birr, pr.amount, 0),
               NULLIF(btrim(pr.name), '')
        FROM payment_request pr
        JOIN trip_trip t ON t.id = pr.trip_id
        JOIN fleet_vehicle v ON v.id = t.vehicle_id
        WHERE COALESCE(pr.amount_birr, pr.amount, 0) <> 0
          AND (pr.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
          AND (pr.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
          AND (
            (pr.confirm_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
            OR (pr.approve_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
          )
        UNION ALL
        SELECT v.license_plate, pr.trip_id, 'line',
               btrim(COALESCE(prl.item, '') || ' ' || COALESCE(prl.description, '')),
               COALESCE(prl.total, prl.amount * COALESCE(prl.quantity, 1), 0),
               NULLIF(btrim(pr.name), '')
        FROM payment_request pr
        JOIN payment_request_line prl ON prl.payment_request_id = pr.id
        JOIN trip_trip t ON t.id = pr.trip_id
        JOIN fleet_vehicle v ON v.id = t.vehicle_id
        WHERE COALESCE(prl.total, prl.amount * COALESCE(prl.quantity, 1), 0) <> 0
          AND (pr.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
          AND (pr.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
          AND (
            (pr.confirm_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
            OR (pr.approve_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
          )
    """), {"report_date": report_date})
    return [dict(row) for row in result.mappings().all()]


async def operation_revenue_lines(db: AsyncSession, report_date: date):
    """Daily revenue is only a receivable created that day. Do not show another day's amount."""
    result = await db.execute(text("""
        SELECT v.license_plate AS plate, t.id AS trip_id, 'receivable'::text AS source,
               COALESCE(rr.amount_due, 0) AS amount,
               COALESCE(
                 (
                   SELECT COALESCE(NULLIF(btrim(trl.description), ''), NULLIF(btrim(tril.description), ''))
                   FROM trip_receivable_line tril
                   LEFT JOIN trip_revenue_line trl ON trl.id = tril.trip_revenue_line_id
                   WHERE tril.receivable_id = rr.id
                   ORDER BY tril.write_date DESC NULLS LAST, tril.id DESC
                   LIMIT 1
                 ),
                 NULLIF(btrim(rr.customer_name), '')
               ) AS note,
               rr.state::text AS state,
               EXTRACT(EPOCH FROM COALESCE(rr.write_date, rr.create_date)) AS write_ts
        FROM (
            SELECT DISTINCT ON (rr.trip_id, COALESCE(line.revenue_line_id, -rr.id))
                rr.*
            FROM trip_receivable rr
            LEFT JOIN LATERAL (
                SELECT rrl.trip_revenue_line_id AS revenue_line_id
                FROM trip_receivable_line rrl
                WHERE rrl.receivable_id = rr.id
                  AND rrl.trip_revenue_line_id IS NOT NULL
                ORDER BY rrl.id
                LIMIT 1
            ) line ON true
            WHERE COALESCE(rr.amount_due, 0) <> 0
              AND lower(COALESCE(rr.state, '')) = 'confirmed'
              AND (
                (rr.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                OR (rr.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
                OR (rr.date_created AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date
              )
            ORDER BY rr.trip_id,
                     COALESCE(line.revenue_line_id, -rr.id),
                     rr.write_date DESC NULLS LAST,
                     rr.id DESC
        ) rr
        JOIN trip_trip t ON t.id = rr.trip_id
        JOIN fleet_vehicle v ON v.id = t.vehicle_id
    """), {"report_date": report_date})
    return [dict(row) for row in result.mappings().all()]


@router.get("/daily-profit")
async def supervisor_daily_profit(
    report_date: Optional[date] = Query(None),
    refresh: bool = Query(False),
    supervisor: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_session),
    user: dict = Depends(require_user),
):
    role = user.get("role")
    if role == "supervisor":
        name = str(user.get("name") or user.get("username") or "").strip()
    elif role == "manager":
        name = str(supervisor or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="Choose a supervisor")
    else:
        raise HTTPException(status_code=403, detail="This daily report is for supervisors")
    vehicles = await assigned_vehicles(db, name)
    warning = None
    profit_rows = []
    report_day = report_date.isoformat() if report_date else None
    try:
        report = await daily_profit_report(report_date=report_date, refresh=refresh, db=db, user=user)
        profit_rows = report.get("rows") or []
        report_day = report.get("report_date") or report_day
    except Exception:
        warning = "Assigned vehicles are listed. Revenue and cost for this date are not available yet."
    rows = daily_sheet_rows(vehicles, profit_rows)
    payload = {
        "report_date": report_day,
        "rows": rows,
        "totals": _daily_profit_totals(rows),
        "scope": "assigned",
        "supervisor_name": name,
    }
    if warning:
        payload["warning"] = warning
    return payload


SAVED_COPY_WARNING = "Showing the saved copy. The live database did not answer."


def database_reachable() -> bool:
    from app.core.database import database_port_open
    return database_port_open()


def _saved_type_by_plate():
    types = {}
    for vehicle in cache_get_stale("fleet:vehicles:list:v1:0:500") or []:
        key = plate_key(vehicle.get("license_plate"))
        model = str(vehicle.get("model") or "").strip()
        if key and model and model.upper() != "UNKNOWN":
            types[key] = model
    return types


def _saved_profit_rows(day: date):
    wanted = day.isoformat()
    keys = []
    for version in ("v27", "v26", "v25", "v24", "v23", "v22", "v21", "v20", "v19", "v16"):
        keys.append(f"fleet:reports:daily-profit:{version}:{wanted}")
        keys.append(f"fleet:reports:daily-profit:{version}:today")
    for key in keys:
        report = cache_get_stale(key) or {}
        if str(report.get("report_date") or "")[:10] == wanted and report.get("rows"):
            return report["rows"]
    return []


def _saved_day_trips(day: date):
    from app.core.server_cache import _redis
    client = _redis()
    if client is None:
        return []
    needle = day.isoformat()
    try:
        for key in client.scan_iter("fleet:reports:finance-trips:v4:line:weekly:*:stale", count=50):
            if needle not in key:
                continue
            raw = client.get(key)
            if not raw:
                continue
            data = json.loads(raw)
            return [trip for trip in data.get("trips") or [] if str(trip.get("trip_day") or "")[:10] == needle]
    except Exception:
        return []
    return []


def operation_cost_split_key(day: date) -> str:
    return f"fleet:reports:operation-cost-split:v1:{day.isoformat()}"


def cost_split_from_lines(lines) -> dict:
    """Plate split from that date's payment-request lines. A plate with no lines is omitted."""
    plates = []
    seen = set()
    for line in lines or []:
        plate = line.get("plate") or line.get("plate_number") or ""
        key = plate_key(plate)
        if not key or key in seen:
            continue
        seen.add(key)
        plates.append({"license_plate": plate, "driver_name": "", "location_name": "", "trip_state": ""})
    built = build_operation_report(plates, lines, [])
    split = {}
    for row in built["rows"]:
        fuel = float(row.get("fuel") or 0)
        per_diem = float(row.get("per_diem") or 0)
        other = float(row.get("other") or 0)
        if not (fuel or per_diem or other):
            continue
        split[plate_key(row.get("plate_number"))] = {
            "fuel": fuel,
            "per_diem": per_diem,
            "other": other,
            "total_expensive": fuel + per_diem + other,
        }
    return split


async def store_operation_cost_split(db: AsyncSession, report_date: Optional[date] = None):
    """Save today's fuel, per diem, and other from the live database for the next sync copy."""
    day = report_date or datetime.now(ZoneInfo("Africa/Addis_Ababa")).date()
    lines = await operation_cost_lines(db, day)
    payload = {"report_date": day.isoformat(), "plates": cost_split_from_lines(lines)}
    cache_set(operation_cost_split_key(day), payload, ttl_seconds=36 * 60 * 60)
    return payload


def saved_cost_split(day: date) -> dict:
    payload = cache_get_stale(operation_cost_split_key(day)) or {}
    if str(payload.get("report_date") or "")[:10] != day.isoformat():
        return {}
    plates = payload.get("plates") or {}
    return plates if isinstance(plates, dict) else {}


def operation_rows_from_saved(name, locations, type_by_plate, profit_rows, day_trips, day: Optional[date] = None):
    """Assigned vehicles from the saved copy. Money comes only from that date's saved rows."""
    money = {}
    routes = {}
    notes = []
    notes_by_plate = {}
    for row in profit_rows or []:
        key = plate_key(row.get("plate_number"))
        if not key:
            continue
        bucket = money.setdefault(key, {"revenue": 0.0, "cost": 0.0})
        bucket["revenue"] += float(row.get("rent_amount") or row.get("actual_daily_total_revenue") or 0)
        bucket["cost"] += float(row.get("daily_total_cost") or 0)
        note = row.get("revenue_description") or row.get("remark") or ""
        if str(note).strip():
            notes.append(note)
            notes_by_plate.setdefault(key, []).append(str(note).strip())
        remark = str(row.get("remarks") or "").strip()
        if remark and key not in routes:
            routes[key] = remark
    for trip in day_trips or []:
        key = plate_key(trip.get("plate_number"))
        route = str(trip.get("route") or "").strip()
        if key and route and key not in routes:
            routes[key] = route
    rows = []
    seen = set()
    sources = list(locations or [])
    for trip in day_trips or []:
        if names_match(trip.get("supervisor_name"), name):
            sources.append({
                "vehicle_plate": trip.get("plate_number"),
                "driver_name": trip.get("driver_name"),
                "supervisor_name": trip.get("supervisor_name"),
                "current_location_name": trip.get("route"),
                "state": "",
            })
    for loc in sources:
        if not names_match(loc.get("supervisor_name"), name):
            continue
        plate = loc.get("vehicle_plate") or loc.get("license_plate") or ""
        key = plate_key(plate)
        if not key or key in seen:
            continue
        seen.add(key)
        location = str(loc.get("current_location_name") or loc.get("current_location_note") or "").strip()
        route = route_assignment(location, loc.get("state")) or routes.get(key) or ""
        slot = money.get(key) or {}
        split = (saved_cost_split(day) if day else {}).get(key) or {}
        fuel = float(split.get("fuel") or 0)
        per_diem = float(split.get("per_diem") or 0)
        other = float(split.get("other") or 0)
        if fuel or per_diem or other:
            cost = fuel + per_diem + other
        else:
            cost = float(slot.get("cost") or 0)
        rows.append({
            "no": len(rows) + 1,
            "plate_number": plate,
            "vehicle_type": "",
            "payment_requested": "",
            "driver_name": loc.get("driver_name") or "Unassigned",
            "route": route,
            "fuel": fuel,
            "per_diem": per_diem,
            "other": other,
            "total_expensive": cost,
            "total_revenue": float(slot.get("revenue") or 0),
            "remark": " · ".join(notes_by_plate.get(key) or []),
        })
    totals = {
        "fuel": sum(row["fuel"] for row in rows),
        "per_diem": sum(row["per_diem"] for row in rows),
        "other": sum(row["other"] for row in rows),
        "expensive": sum(row["total_expensive"] for row in rows),
        "revenue": sum(row["total_revenue"] for row in rows),
    }
    return {"rows": rows, "totals": totals, "revenue_note": _join_unique(notes)}


def operation_cache_key(name: str, day: date) -> str:
    slug = "".join(ch.lower() if ch.isalnum() else "-" for ch in str(name or "")).strip("-") or "supervisor"
    return f"fleet:reports:operation-report:v12:{slug}:{day.isoformat()}"


def report_has_expense_split(report: dict) -> bool:
    rows = report.get("rows") or []
    expensive = sum(float(row.get("total_expensive") or 0) for row in rows)
    if expensive <= 0:
        return True
    return any(
        float(row.get("fuel") or 0) or float(row.get("per_diem") or 0) or float(row.get("other") or 0)
        for row in rows
    )


def cached_operation_report(name: str, day: date):
    cached = cache_get_stale(operation_cache_key(name, day)) or {}
    if not cached.get("rows"):
        return None
    if str(cached.get("report_date") or "")[:10] != day.isoformat():
        return None
    if not names_match(cached.get("supervisor_name"), name):
        return None
    if not report_has_expense_split(cached):
        return None
    return {
        "report_date": day.isoformat(),
        "supervisor_name": name,
        "rows": cached["rows"],
        "totals": cached.get("totals") or {},
        "revenue_note": cached.get("revenue_note") or "",
        "scope": "assigned",
        "warning": SAVED_COPY_WARNING,
        "saved_copy": True,
    }


def saved_operation_report(name: str, day: date):
    cached = cached_operation_report(name, day)
    profit_rows = _saved_profit_rows(day)
    cached_money = float((cached or {}).get("totals", {}).get("revenue") or 0) + float((cached or {}).get("totals", {}).get("expensive") or 0)
    profit_money = sum(float(row.get("rent_amount") or row.get("actual_daily_total_revenue") or 0) + float(row.get("daily_total_cost") or 0) for row in profit_rows)
    if cached and (cached_money or not profit_money):
        return cached
    dashboard = cache_get_stale("fleet:dashboard:full:v7") or {}
    locations = dashboard.get("vehicle_locations") or []
    if not locations:
        return None
    built = operation_rows_from_saved(name, locations, _saved_type_by_plate(), _saved_profit_rows(day), _saved_day_trips(day), day)
    if not built["rows"]:
        return None
    return {
        "report_date": day.isoformat(),
        "supervisor_name": name,
        "rows": built["rows"],
        "totals": built["totals"],
        "revenue_note": built["revenue_note"],
        "scope": "assigned",
        "warning": SAVED_COPY_WARNING,
        "saved_copy": True,
    }


def saved_daily_performance(name: str, day: date):
    report = saved_operation_report(name, day)
    if not report:
        return None
    rows = []
    for row in report["rows"]:
        revenue = float(row["total_revenue"] or 0)
        cost = float(row["total_expensive"] or 0)
        rows.append({
            "plate": row["plate_number"],
            "driver": row["driver_name"],
            "buckets": [{"revenue": revenue, "cost": cost, "profit": revenue - cost}],
            "revenue": revenue,
            "cost": cost,
            "profit": revenue - cost,
        })
    return {
        "period": "daily",
        "anchor": day.isoformat(),
        "from": day.isoformat(),
        "to": day.isoformat(),
        "supervisor_name": name,
        "columns": [{"key": day.isoformat(), "label": day.isoformat()}],
        "rows": rows,
        "totals": {
            "revenue": sum(row["revenue"] for row in rows),
            "cost": sum(row["cost"] for row in rows),
            "profit": sum(row["profit"] for row in rows),
            "vehicles": len(rows),
        },
        "warning": SAVED_COPY_WARNING,
        "saved_copy": True,
    }


def _report_supervisor_name(user: dict, supervisor: Optional[str]) -> str:
    role = user.get("role")
    if role == "supervisor":
        return str(user.get("name") or user.get("username") or "").strip()
    if role == "manager":
        name = str(supervisor or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="Choose a supervisor")
        return name
    raise HTTPException(status_code=403, detail="This daily report is for supervisors")


@router.get("/operation-report")
async def supervisor_operation_report(
    report_date: Optional[date] = Query(None),
    refresh: bool = Query(False),
    supervisor: Optional[str] = Query(None),
    user: dict = Depends(require_user),
):
    name = _report_supervisor_name(user, supervisor)
    day = report_date or datetime.now(ZoneInfo("Africa/Addis_Ababa")).date()
    saved = saved_operation_report(name, day)
    if not refresh or not database_reachable():
        if saved:
            return saved
        if not database_reachable():
            raise HTTPException(status_code=503, detail=SAVED_COPY_WARNING)
    try:
        async with asyncio.timeout(8):
            async with AsyncSessionLocal() as db:
                vehicles = await assigned_vehicles(db, name)
                warning = None
                lines = []
                revenue_lines = []
                try:
                    lines = await operation_cost_lines(db, day)
                    cache_set(
                        operation_cost_split_key(day),
                        {"report_date": day.isoformat(), "plates": cost_split_from_lines(lines)},
                        ttl_seconds=36 * 60 * 60,
                    )
                except Exception:
                    warning = "Expense split is not available yet. Totals use the stored daily cost."
                try:
                    revenue_lines = await operation_revenue_lines(db, day)
                except Exception:
                    warning = warning or "Revenue for this date is not available yet."
                built = build_operation_report(vehicles, lines, revenue_lines)
                payload = {
                    "report_date": day.isoformat(),
                    "supervisor_name": name,
                    "rows": built["rows"],
                    "totals": built["totals"],
                    "revenue_note": built["revenue_note"],
                    "scope": "assigned",
                }
                if warning:
                    payload["warning"] = warning
                elif not built["rows"] and saved:
                    return saved
                cache_set(operation_cache_key(name, day), payload, ttl_seconds=36 * 60 * 60)
                return payload
    except Exception:
        mark_database_unreachable()
        if saved:
            return saved
        raise HTTPException(status_code=503, detail=SAVED_COPY_WARNING)


def _period_window(period: str, anchor: date):
    if period == "yearly":
        start = date(anchor.year, 1, 1)
        end = date(anchor.year, 12, 31)
        columns = [{"key": f"{anchor.year}-{month:02d}", "label": date(anchor.year, month, 1).strftime("%b")} for month in range(1, 13)]
        return start, end, columns
    if period == "monthly":
        start = date(anchor.year, anchor.month, 1)
        end = date(anchor.year, anchor.month, monthrange(anchor.year, anchor.month)[1])
        columns = []
        cursor = start
        while cursor <= end:
            columns.append({"key": cursor.isoformat(), "label": str(cursor.day)})
            cursor += timedelta(days=1)
        return start, end, columns
    columns = [{"key": anchor.isoformat(), "label": anchor.isoformat()}]
    return anchor, anchor, columns


def _bucket_key(period: str, trip_day: date) -> str:
    if period == "yearly":
        return f"{trip_day.year}-{trip_day.month:02d}"
    return trip_day.isoformat()


@router.get("/performance")
async def supervisor_performance(
    period: str = Query("daily", pattern="^(daily|monthly|yearly)$"),
    anchor: Optional[date] = Query(None),
    supervisor: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_session),
    user: dict = Depends(require_user),
):
    role = user.get("role")
    if role == "supervisor":
        name = str(user.get("name") or user.get("username") or "").strip()
    elif role == "manager":
        name = str(supervisor or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="Choose a supervisor")
    else:
        raise HTTPException(status_code=403, detail="Performance is for supervisors and managers")
    day = anchor or datetime.now(ZoneInfo("Africa/Addis_Ababa")).date()
    if period == "daily" and not database_reachable():
        saved = saved_daily_performance(name, day)
        if saved:
            return saved
        raise HTTPException(status_code=503, detail=SAVED_COPY_WARNING)
    start, end, columns = _period_window(period, day)
    vehicles = (await db.execute(text("""
        SELECT v.license_plate, COALESCE(driver.name, '') AS driver_name
        FROM fleet_vehicle v
        JOIN LATERAL (
            SELECT fvs.user_id
            FROM fleet_vehicle_supervisor fvs
            WHERE fvs.vehicle_id = v.id
            ORDER BY fvs.write_date DESC NULLS LAST, fvs.create_date DESC NULLS LAST, fvs.id DESC
            LIMIT 1
        ) vehicle_supervisor ON true
        JOIN res_users supervisor_user ON supervisor_user.id = vehicle_supervisor.user_id
        JOIN res_partner supervisor_partner ON supervisor_partner.id = supervisor_user.partner_id
        LEFT JOIN hr_employee driver ON driver.id = COALESCE(v.driver_id, v.employee)
        WHERE lower(btrim(supervisor_partner.name)) = lower(btrim(:name))
          AND COALESCE(v.active, true) = true
        ORDER BY driver.name NULLS LAST, v.license_plate
    """), {"name": name})).mappings().all()
    if period == "daily":
        trips = (await db.execute(text("""
            SELECT
                v.license_plate,
                :start AS trip_day,
                CASE WHEN EXISTS (
                    SELECT 1 FROM trip_receivable rr
                    WHERE rr.trip_id = t.id AND COALESCE(rr.amount_due, 0) <> 0
                      AND ((rr.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start OR (rr.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start OR (rr.date_created AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start)
                ) THEN COALESCE((SELECT SUM(amount_due) FROM (SELECT DISTINCT ON (COALESCE(line.revenue_line_id, -rr.id)) rr.amount_due FROM trip_receivable rr LEFT JOIN LATERAL (SELECT rrl.trip_revenue_line_id AS revenue_line_id FROM trip_receivable_line rrl WHERE rrl.receivable_id = rr.id AND rrl.trip_revenue_line_id IS NOT NULL ORDER BY rrl.id LIMIT 1) line ON true WHERE rr.trip_id = t.id AND COALESCE(rr.amount_due, 0) <> 0 AND lower(COALESCE(rr.state, '')) = 'confirmed' AND ((rr.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start OR (rr.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start OR (rr.date_created AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start) ORDER BY COALESCE(line.revenue_line_id, -rr.id), rr.write_date DESC NULLS LAST, rr.id DESC) once_per_line), 0)
                ELSE 0
                END AS revenue,
                COALESCE((SELECT SUM(COALESCE(pr.amount_birr, pr.amount, 0)) FROM payment_request pr WHERE pr.trip_id = t.id AND COALESCE(pr.amount_birr, pr.amount, 0) <> 0 AND ((pr.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start OR (pr.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start)), 0) + COALESCE((SELECT SUM(COALESCE(el.total_expense, 0)) FROM trip_expense_line el WHERE el.trip_id = t.id AND ((el.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start OR (el.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start) AND NOT EXISTS (SELECT 1 FROM payment_request pr WHERE pr.trip_id = el.trip_id AND COALESCE(pr.amount_birr, pr.amount, 0) <> 0 AND ((pr.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start OR (pr.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start))), 0) AS cost
            FROM trip_trip t
            JOIN fleet_vehicle v ON v.id = t.vehicle_id
            WHERE EXISTS (SELECT 1 FROM trip_revenue_line rl LEFT JOIN LATERAL (SELECT rrl.create_date, rrl.write_date FROM trip_receivable_line rrl WHERE rrl.trip_revenue_line_id = rl.id ORDER BY rrl.write_date DESC NULLS LAST, rrl.id DESC LIMIT 1) lrl ON true WHERE rl.trip_id = t.id AND ((rl.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start OR (rl.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start OR (lrl.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start OR (lrl.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start))
               OR EXISTS (SELECT 1 FROM trip_expense_line el WHERE el.trip_id = t.id AND ((el.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start OR (el.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :start))
        """), {"start": start})).mappings().all()
    else:
        trips = (await db.execute(text("""
            WITH touched AS (
                SELECT v.license_plate,
                       CASE
                         WHEN (lrl.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN :start AND :end
                           THEN (lrl.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date
                         WHEN (lrl.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN :start AND :end
                           THEN (lrl.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date
                         WHEN (rl.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN :start AND :end
                           THEN (rl.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date
                         ELSE (rl.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date
                       END AS trip_day,
                       COALESCE(lrl.total, rl.total_revenue, rl.amount * COALESCE(rl.quantity, 1), 0) AS revenue,
                       0::float AS cost
                FROM trip_revenue_line rl
                JOIN trip_trip t ON t.id = rl.trip_id
                JOIN fleet_vehicle v ON v.id = t.vehicle_id
                LEFT JOIN LATERAL (
                    SELECT rrl.total, rrl.create_date, rrl.write_date
                    FROM trip_receivable_line rrl
                    WHERE rrl.trip_revenue_line_id = rl.id
                    ORDER BY rrl.write_date DESC NULLS LAST, rrl.id DESC
                    LIMIT 1
                ) lrl ON true
                WHERE (rl.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN :start AND :end
                   OR (rl.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN :start AND :end
                   OR (lrl.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN :start AND :end
                   OR (lrl.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN :start AND :end
                UNION ALL
                SELECT v.license_plate,
                       CASE
                         WHEN (el.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN :start AND :end
                           THEN (el.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date
                         ELSE (el.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date
                       END,
                       0::float,
                       COALESCE(el.total_expense, el.amount * COALESCE(el.quantity, 1), 0)
                FROM trip_expense_line el
                JOIN trip_trip t ON t.id = el.trip_id
                JOIN fleet_vehicle v ON v.id = t.vehicle_id
                WHERE (el.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN :start AND :end
                   OR (el.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN :start AND :end
            )
            SELECT license_plate, trip_day, SUM(revenue) AS revenue, SUM(cost) AS cost
            FROM touched
            WHERE trip_day BETWEEN :start AND :end
            GROUP BY license_plate, trip_day
        """), {"start": start, "end": end})).mappings().all()
    by_plate = {}
    for vehicle in vehicles:
        key = plate_key(vehicle["license_plate"])
        if not key or key in by_plate:
            continue
        by_plate[key] = {
            "plate": vehicle["license_plate"],
            "driver": vehicle["driver_name"] or "Unassigned",
            "buckets": {column["key"]: {"revenue": 0.0, "cost": 0.0} for column in columns},
        }
    for trip in trips:
        row = by_plate.get(plate_key(trip["license_plate"]))
        trip_day = trip["trip_day"]
        if row is None or not isinstance(trip_day, date):
            continue
        bucket = row["buckets"].get(_bucket_key(period, trip_day))
        if bucket is None:
            continue
        bucket["revenue"] += float(trip["revenue"] or 0)
        bucket["cost"] += float(trip["cost"] or 0)
    rows = []
    for row in by_plate.values():
        buckets = []
        revenue = 0.0
        cost = 0.0
        for column in columns:
            bucket = row["buckets"][column["key"]]
            profit = bucket["revenue"] - bucket["cost"]
            revenue += bucket["revenue"]
            cost += bucket["cost"]
            buckets.append({"revenue": bucket["revenue"], "cost": bucket["cost"], "profit": profit})
        rows.append({
            "plate": row["plate"],
            "driver": row["driver"],
            "buckets": buckets,
            "revenue": revenue,
            "cost": cost,
            "profit": revenue - cost,
        })
    totals = {
        "revenue": sum(row["revenue"] for row in rows),
        "cost": sum(row["cost"] for row in rows),
        "profit": sum(row["profit"] for row in rows),
        "vehicles": len(rows),
    }
    return {
        "period": period,
        "anchor": day.isoformat(),
        "from": start.isoformat(),
        "to": end.isoformat(),
        "supervisor_name": name,
        "columns": columns,
        "rows": rows,
        "totals": totals,
    }
