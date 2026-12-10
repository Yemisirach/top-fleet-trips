"use client";
import { Fragment, useEffect, useState, useMemo, useCallback, useRef } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronRight, Map, PanelRightOpen } from "lucide-react";
import Sidebar, { type SidebarView } from "@/components/layout/Sidebar";
import Topbar from "@/components/layout/Topbar";
import AnalyticsStrip, { addisTodayKey, daysInMonth, overviewFocusDate, overviewPeriodLabel, touchedOnAddisDay, tripInCurrentPeriod, type OverviewPeriod } from "@/components/dashboard/AnalyticsStrip";
import TripCard from "@/components/dashboard/TripCard";
import TripTable from "@/components/dashboard/TripTable";
import { useDashboard } from "@/hooks/useDashboard";
import { useFleetUser } from "@/hooks/useFleetUser";
import { useTheme } from "@/hooks/useTheme";
import { isSupervisor, plateKey } from "@/lib/scope";
import { buildJourneyRoute, buildMayetUrl, displayLocation, getJourneyDestinations, mayetSearchTerm, money, normalizeState, stateLabel, paymentLabel, tripDisplayName } from "@/lib/formatters";
import { copyTextToClipboard } from "@/lib/clipboard";
import { API_BASE, fetchCachedJson, formatSyncTime, readCachedJson, sessionIsActive } from "@/lib/api";
import LastSyncLabel, { tripLastSync } from "@/components/layout/LastSync";
import type { DailyProfit, DailyProfitRow, PaymentRequest, Trip } from "@/types/trip";
import SupervisorReports from "@/components/reports/SupervisorReports";

const DashboardMap = dynamic(
  () => import("@/components/dashboard/DashboardMap"),
  { ssr: false }
);

function CompactLocation({ value }: { value: string }) {
  const text = String(value || "").trim();
  if (!text) return <span className="muted">–</span>;
  const words = text.split(/\s+/);
  if (words.length <= 2 && text.length <= 24) return <span>{text}</span>;
  return (
    <details className="gps-note-compact">
      <summary>{words.slice(0, 2).join(" ")}...</summary>
      <div>{text}</div>
    </details>
  );
}

function tripLineLabel(item?: string, description?: string) {
  const itemText = String(item || "").trim();
  const descriptionText = String(description || "").trim();
  const raw = /^line\s+\d+$/i.test(itemText)
    ? descriptionText
    : itemText || descriptionText || "Item";
  return raw
    .replace(/^cancelled\s+request:\s*/i, "")
    .replace(/\s*-\s*(cancelled|canceled|posted|done)\b/gi, "")
    .trim() || "Item";
}

const OVERVIEW_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function setOverviewDatePart(current: string, part: { year?: string; month?: string; day?: string }): string {
  const year = part.year || current.slice(0, 4);
  const month = part.month || current.slice(5, 7);
  const requestedDay = Number(part.day || current.slice(8, 10));
  const day = String(Math.min(requestedDay, daysInMonth(Number(year), Number(month)))).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function overviewYearChoices(trips: Trip[], selected: string): string[] {
  const years = new Set<string>([selected.slice(0, 4), addisTodayKey().slice(0, 4)]);
  trips.forEach((trip) => {
    const raw = trip.departure_date || trip.create_date || trip.arrival_date;
    if (raw) years.add(String(raw).slice(0, 4));
  });
  return Array.from(years).filter((year) => /^\d{4}$/.test(year)).sort((a, b) => b.localeCompare(a));
}

const VIEW_META: Record<SidebarView, [string, string]> = {
  overview: ["Overview", "Fleet summary and recent activity"],
  trips: ["Journeys", "Grouped routes and trips"],
  supervisors: ["Supervisors", "Driver and vehicle scope"],
  payments: ["Payments", "Revenue and expense overview"],
  locations: ["Locations", "Current vehicle locations"],
  map: ["Map", "Live map"],
  planner: ["Overview", "Fleet summary and recent activity"],
  reports: ["Reports", "Financial and operational reports"],
  finance: ["Finance Summary", "Receivable counted once on the latest trip"],
};

function getInitialDashboardState(): { view: SidebarView; status: string; route: string; scoped: boolean; period: OverviewPeriod; date: string } {
  if (typeof window === "undefined") return { view: "overview", status: "all", route: "", scoped: false, period: "daily", date: addisTodayKey() };
  const params = new URLSearchParams(window.location.search);
  const nextView = params.get("view") as SidebarView | null;
  const period = params.get("period");
  return {
    view: nextView && VIEW_META[nextView] && nextView !== "planner" ? nextView : "overview",
    status: params.get("status") || "all",
    route: params.get("route") || "",
    scoped: params.get("scoped") === "1",
    period: period === "weekly" || period === "month" || period === "yearly" ? period : "daily",
    date: params.get("date") || addisTodayKey(),
  };
}

export default function DashboardPage() {
  const router = useRouter();
  const fleetUser = useFleetUser();
  const { theme, toggle: toggleTheme } = useTheme();
  const { data, allTrips, loading, load } = useDashboard();
  const [view, setView] = useState<SidebarView>("overview");
  const [statusFilter, setStatusFilter] = useState("all");
  const [routeFilter, setRouteFilter] = useState("");
  const [tripDateScope, setTripDateScope] = useState(false);
  const [searchValue, setSearchValue] = useState("");
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [expandedRawTripId, setExpandedRawTripId] = useState<string | null>(null);
  const [overviewPeriod, setOverviewPeriod] = useState<OverviewPeriod>("daily");
  const [overviewDate, setOverviewDate] = useState(addisTodayKey);
  const [paymentRequests, setPaymentRequests] = useState<PaymentRequest[]>([]);
  const [dailyByDate, setDailyByDate] = useState<Record<string, DailyProfit["totals"]>>({});
  const [dailyRowsByDate, setDailyRowsByDate] = useState<Record<string, DailyProfitRow[]>>({});
  const [selectedSupervisor, setSelectedSupervisor] = useState<string | null>(null);

  useEffect(() => {
    const cacheKey = "reports:payment-requests:odoo-db-v7-approve";
    const cached = readCachedJson<PaymentRequest[]>(cacheKey);
    if (cached) setPaymentRequests(cached);
    fetchCachedJson<PaymentRequest[]>(`${API_BASE}/reports/payment-requests`, undefined, {
      ttlMs: 60_000,
      cacheKey,
    }).then(setPaymentRequests).catch(() => undefined);
  }, []);

  const profitHasMoney = (totals?: DailyProfit["totals"] | null) =>
    Number(totals?.revenue_total || 0) !== 0 || Number(totals?.cost_total || 0) !== 0;

  const savedDailyProfit = (date: string) => {
    const keys = [
      `reports:daily-profit:${date}`,
      `reports:daily-profit-v13:${date}`,
      `reports:weekly-day:v1:${date}`,
      "reports:daily-profit-v13:latest",
      "reports:daily-profit:latest",
    ];
    let empty: DailyProfit | undefined;
    for (const key of keys) {
      const saved = readCachedJson<DailyProfit>(key);
      if (!saved?.totals) continue;
      if (!(saved.report_date === date || key.endsWith(`:${date}`))) continue;
      if (profitHasMoney(saved.totals)) return saved;
      empty = empty || saved;
    }
    return empty;
  };

  useEffect(() => {
    if (view !== "overview" || !overviewDate) return;
    let cancelled = false;
    const apply = (reportDate?: string | null, totals?: DailyProfit["totals"] | null, rows?: DailyProfitRow[] | null) => {
      if (cancelled || !totals) return;
      const day = reportDate || overviewDate;
      const nextRows = rows || [];
      if (reportDate && reportDate !== overviewDate) {
        setDailyByDate((current) => current[day] ? current : { ...current, [day]: totals });
        if (nextRows.length) setDailyRowsByDate((current) => current[day]?.length ? current : { ...current, [day]: nextRows });
        return;
      }
      setDailyByDate((current) => ({ ...current, [overviewDate]: totals }));
      setDailyRowsByDate((current) => ({ ...current, [overviewDate]: nextRows }));
    };
    const cached = savedDailyProfit(overviewDate);
    apply(cached?.report_date || overviewDate, cached?.totals, cached?.rows);
    const onLocal = (event: Event) => {
      const detail = (event as CustomEvent<{ cacheKey?: string; data?: DailyProfit }>).detail;
      const published = detail?.cacheKey?.includes("daily-profit") || detail?.cacheKey?.includes("weekly-day") ? detail.data : undefined;
      if (published?.totals && published.report_date) {
        setDailyByDate((current) => ({ ...current, [published.report_date as string]: published.totals }));
        if (published.rows) setDailyRowsByDate((current) => ({ ...current, [published.report_date as string]: published.rows }));
      }
      const saved = savedDailyProfit(overviewDate);
      apply(saved?.report_date || overviewDate, saved?.totals, saved?.rows);
      const payments = readCachedJson<PaymentRequest[]>("reports:payment-requests:odoo-db-v7-approve");
      if (payments) setPaymentRequests(payments);
    };
    const pull = () => fetchCachedJson<DailyProfit>(`${API_BASE}/reports/daily-profit?report_date=${overviewDate}`, undefined, {
      ttlMs: 60_000,
      cacheKey: `reports:daily-profit:${overviewDate}`,
      ignoreSaved: true,
    }).then((report) => apply(report.report_date, report.totals, report.rows)).catch(() => undefined);
    window.addEventListener("fleet-local-ready", onLocal);
    window.addEventListener("fleet-cache-updated", onLocal);
    window.addEventListener("fleet-live-synced", pull);
    void pull();
    const timer = window.setInterval(() => { if (!cancelled) void pull(); }, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("fleet-local-ready", onLocal);
      window.removeEventListener("fleet-cache-updated", onLocal);
      window.removeEventListener("fleet-live-synced", pull);
    };
  }, [overviewDate, view]);

  // Auth check
  useEffect(() => {
    void sessionIsActive().then((active) => { if (!active) router.push("/login"); });
  }, [router]);

  useEffect(() => {
    const applyUrl = () => {
      const next = getInitialDashboardState();
      setView(next.view);
      setStatusFilter(next.status);
      setRouteFilter(next.route);
      setTripDateScope(next.scoped);
      setOverviewPeriod(next.period);
      setOverviewDate(next.date);
    };
    applyUrl();
    window.addEventListener("popstate", applyUrl);
    return () => window.removeEventListener("popstate", applyUrl);
  }, []);

  useEffect(() => {
    if (!isSupervisor(fleetUser)) return;
    const params = new URLSearchParams(window.location.search);
    router.replace(params.get("view") === "trips" ? "/supervisor?view=journeys" : "/supervisor");
  }, [fleetUser, router]);

  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    void loadRef.current();
  }, []);

  // Filtered trips
  const filteredTrips = useMemo(() => {
    const q = searchValue.toLowerCase().trim();
    let result = allTrips;
    if (q) {
      result = result.filter((t) => {
        const destinations = Array.isArray(t.destinations) ? t.destinations.join(" ") : "";
        const legs = Array.isArray(t.trips)
          ? t.trips.map((l) => `${l.origin || ""} ${l.destination || ""} ${l.status || ""}`).join(" ")
          : "";
        const haystack = [
          t.id, t.vehicle_plate, t.vehicle_brand, t.driver_name, t.origin,
          destinations, stateLabel(t.status), t.status, t.customer_name,
          t.total_revenue, t.total_expense, t.paid_amount, t.pending_payment,
          t.current_location, t.current_location_note, paymentLabel(t), legs,
        ].join(" ").toLowerCase();
        return haystack.includes(q);
      });
    }
    if (statusFilter !== "all") {
      result = result.filter((t) => {
        const s = normalizeState(t.status);
        const isActive = ["available", "assigned", "dispatched"].includes(s);
        return s === statusFilter || (statusFilter === "active" && isActive);
      });
    }
    return result;
  }, [allTrips, searchValue, statusFilter]);

  const scopedTrips = useMemo(() => {
    if (!tripDateScope) return filteredTrips;
    const focus = overviewFocusDate(overviewDate);
    return filteredTrips.filter((trip) => {
      if (!tripInCurrentPeriod(trip, overviewPeriod, focus)) return false;
      return !routeFilter || getJourneyDestinations(trip) === routeFilter;
    });
  }, [filteredTrips, overviewDate, overviewPeriod, routeFilter, tripDateScope]);

  const overviewDayTrips = useMemo(() => {
    if (overviewPeriod !== "daily") return filteredTrips;
    const day = overviewDate;
    const rows = dailyRowsByDate[day] || [];
    const ids = new Set(rows.map((row) => String(row.trip_id || "")).filter((id) => id && id !== "0"));
    const plates = new Set(rows.map((row) => plateKey(row.plate_number)).filter(Boolean));
    const stamp = `${day}T12:00:00Z`;
    const seenPlates = new Set<string>();
    const seenIds = new Set<string>();
    const matched = filteredTrips.flatMap((trip) => {
      const legIds = (trip.trips || []).map((leg) => String(leg.id || "")).filter(Boolean);
      const plate = plateKey(trip.vehicle_plate);
      const inReport = ids.has(String(trip.id)) || legIds.some((id) => ids.has(id)) || Boolean(plate && plates.has(plate));
      if (!touchedOnAddisDay(trip, day) && !inReport) return [];
      if (plate) seenPlates.add(plate);
      legIds.forEach((id) => seenIds.add(id));
      if (touchedOnAddisDay(trip, day)) return [trip];
      return [{ ...trip, write_date: stamp }];
    });
    const extra = rows.flatMap((row) => {
      const id = String(row.trip_id || "");
      const plate = plateKey(row.plate_number);
      if ((plate && seenPlates.has(plate)) || (id && seenIds.has(id))) return [];
      if (plate) seenPlates.add(plate);
      return [{
        id: `day:${day}:${id || row.plate_number || row.no}`,
        vehicle_plate: row.plate_number,
        driver_name: row.driver_name,
        destination: row.remarks,
        origin: row.remarks,
        create_date: stamp,
        write_date: stamp,
        total_revenue: Number(row.rent_amount || 0),
        total_expense: Number(row.daily_total_cost || 0),
        status: "done",
        state: "done",
      } as Trip];
    });
    return [...matched, ...extra];
  }, [dailyRowsByDate, filteredTrips, overviewDate, overviewPeriod]);

  const rawTripRows = useMemo(() => data.all_trip_rows ?? [], [data.all_trip_rows]);
  const filteredRawTripRows = useMemo(() => {
    const q = searchValue.toLowerCase().trim();
    if (!q) return rawTripRows;
    return rawTripRows.filter((t) =>
      [
        t.id,
        t.name,
        t.vehicle_plate,
        t.vehicle_id,
        t.driver_name,
        t.origin,
        t.destination,
        t.current_location,
        t.current_location_note,
        t.status,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
  }, [rawTripRows, searchValue]);

  const supervisorRows = useMemo(() => {
    return Object.values(
      filteredTrips.reduce<Record<string, { name: string; vehicles: Set<string>; trips: number; active: number; revenue: number; expense: number }>>(
        (acc, t) => {
          const name = t.supervisor_name || t.driver_name || "";
          if (!name && t.is_vehicle_location_only) return acc;
          const rowName = name || "Unassigned supervisor";
          if (!acc[rowName]) {
            acc[rowName] = { name: rowName, vehicles: new Set(), trips: 0, active: 0, revenue: 0, expense: 0 };
          }
          acc[rowName].vehicles.add(t.vehicle_plate || "N/A");
          acc[rowName].trips++;
          acc[rowName].revenue += Number(t.total_revenue || 0);
          acc[rowName].expense += Number(t.total_expense || 0);
          if (["available", "assigned", "dispatched"].includes(normalizeState(t.status))) {
            acc[rowName].active++;
          }
          return acc;
        },
        {}
      )
    ).sort((a, b) => b.active - a.active || b.trips - a.trips || a.name.localeCompare(b.name));
  }, [filteredTrips]);

  const locationDetailRows = useMemo(() => {
    return (data.vehicle_locations || [])
      .map((row) => {
        const trip = {
          id: row.trip_id || `vehicle:${row.vehicle_id || row.vehicle_plate}`,
          vehicle_id: row.vehicle_id ? String(row.vehicle_id) : undefined,
          vehicle_plate: row.vehicle_plate,
          vehicle_brand: row.vehicle_brand,
          driver_name: row.driver_name,
          supervisor_name: row.supervisor_name,
          destination: row.destination_name,
          current_location: row.current_location_name,
          current_location_note: row.current_location_note,
          status: row.state || "available",
          state: row.state || "available",
          departure_date: row.departure_date,
          arrival_date: row.arrival_date,
          create_date: row.create_date,
          write_date: row.write_date || row.arrival_date || row.departure_date,
          mayet_url: undefined,
        };
        const destinations = row.destination_name || "Destination not set";
        const dbLocation =
          row.current_location_name ||
          row.current_location_note ||
          row.destination_name ||
          "Pending";
        return {
          trip,
          destinations,
          dbLocation,
          touched: touchedOnAddisDay({ create_date: row.create_date, write_date: row.write_date } as Trip, overviewDate),
        };
      })
      .filter((row) => {
        if (overviewPeriod !== "daily") return true;
        const plates = new Set((dailyRowsByDate[overviewDate] || []).map((item) => plateKey(item.plate_number)).filter(Boolean));
        return row.touched || plates.has(plateKey(row.trip.vehicle_plate));
      })
      .sort((a, b) => {
        const aActive = ["available", "assigned", "dispatched"].includes(normalizeState(a.trip.status));
        const bActive = ["available", "assigned", "dispatched"].includes(normalizeState(b.trip.status));
        if (aActive !== bActive) return aActive ? -1 : 1;
        return String(a.trip.vehicle_plate || "").localeCompare(String(b.trip.vehicle_plate || ""));
      });
  }, [dailyRowsByDate, data.vehicle_locations, overviewDate, overviewPeriod]);

  const formatDateTime = (value?: string) => {
    if (!value) return "Not set";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleString("en-GB", {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const clearTripScope = () => {
    setRouteFilter("");
    setTripDateScope(false);
  };

  const handleViewChange = useCallback((v: SidebarView, status?: string) => {
    clearTripScope();
    if (v === "overview" || v === "trips" || v === "supervisors" || v === "locations") {
      setView(v);
      setStatusFilter(status || "all");
      setMobileSidebarOpen(false);
      const url = v === "overview" ? "/" : `/?view=${v}`;
      window.history.pushState(null, "", url);
      return;
    }
    if (v === "finance" || v === ("finance" as string)) { router.push("/finance"); return; }
    if (v === "reports" || v === ("reports" as string)) { router.push("/reports"); return; }
    if (v === "payments" || v === ("payments" as string)) { router.push("/payments"); return; }
    if (v === "map" || v === ("map" as string)) { router.push("/map"); return; }
    setView(v);
    setStatusFilter(status || "all");
    setMobileSidebarOpen(false);
  }, [router]);

  const handleOpenView = useCallback((v: string, status?: string, extra?: { route?: string; scoped?: boolean }) => {
    if (v === "overview") { router.push("/"); setView("overview"); setStatusFilter("all"); clearTripScope(); return; }
    if (v === "finance") { router.push("/finance"); return; }
    if (v === "reports") { router.push("/reports"); return; }
    if (v === "map") { router.push("/map"); return; }
    if (v === "payments") { router.push("/payments"); return; }
    if (v === "trips") {
      const params = new URLSearchParams({ view: "trips", status: status || "all" });
      if (extra?.scoped) {
        params.set("scoped", "1");
        params.set("period", overviewPeriod);
        params.set("date", overviewDate);
        if (extra.route) params.set("route", extra.route);
      }
      router.push(`/?${params.toString()}`);
      setView("trips");
      setStatusFilter(status || "all");
      setRouteFilter(extra?.scoped ? extra.route || "" : "");
      setTripDateScope(Boolean(extra?.scoped));
      return;
    }
    if (v === "supervisors" || v === "locations") router.push(`/?view=${v}`);
    setView(v as SidebarView);
    setStatusFilter(status || "all");
    clearTripScope();
  }, [overviewDate, overviewPeriod, router]);

  const [title, subtitle] = VIEW_META[view];
  const vehicleConflicts = data.vehicle_conflicts ?? [];

  return (
    <div className="app-shell">
      {/* Mobile overlay */}
      <div
        className={`overlay${mobileSidebarOpen ? " open" : ""}`}
        id="overlay"
        onClick={() => setMobileSidebarOpen(false)}
      />

      {/* Sidebar */}
      <Sidebar currentView={view} onViewChange={handleViewChange} mobileOpen={mobileSidebarOpen} />

      {/* Main */}
      <div className="app-main" id="main">
        <Topbar
          title={title}
          subtitle={subtitle}
          modeLabel={data._stale_live_cache ? "Cached Odoo" : undefined}
          modeWarning={data._stale_live_cache ? undefined : data._warning}
          theme={theme}
          onThemeToggle={toggleTheme}
          onMenuClick={() => setMobileSidebarOpen((o) => !o)}
          searchValue={searchValue}
          onSearchChange={setSearchValue}
        />

        <div
          className={`main-content fleet-page ${
            view === "overview" ? (theme === "dark" ? "dashboard-dark-page" : "dashboard-light-page") : ""
          }`}
          style={{ display: "grid", gap: 24 }}
        >
          {searchValue.trim() && (
            <div className="panel">
              <div className="panel-header">
                <div className="panel-title">Search</div>
                <LastSyncLabel searching />
              </div>
              <div className="panel-body search-sync-results">
                {filteredTrips.slice(0, 12).map((trip) => (
                  <a key={trip.id} href={`/detail?journey_id=${encodeURIComponent(String(trip.id))}`}>
                    <strong>{trip.vehicle_plate || trip.id}</strong>
                    <span>{trip.driver_name || "Unassigned"} · {trip.current_location || trip.current_location_note || trip.destination || "No location"}</span>
                    <span>Last sync {formatSyncTime(tripLastSync(trip))}</span>
                  </a>
                ))}
                {filteredTrips.length === 0 && <div className="empty">No saved matches for this search.</div>}
              </div>
            </div>
          )}

          {/* ── Overview ── */}
          {view === "overview" && (
            <>
              <div className="overview-period-bar">
                <label htmlFor="overview-period">View</label>
                <select
                  id="overview-period"
                  aria-label="Overview period"
                  value={overviewPeriod}
                  onChange={(event) => setOverviewPeriod(event.target.value as OverviewPeriod)}
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="month">Month</option>
                  <option value="yearly">Yearly</option>
                </select>
                <label htmlFor="overview-year">Year</label>
                <select
                  id="overview-year"
                  aria-label="Selected year"
                  value={overviewDate.slice(0, 4)}
                  onChange={(event) => setOverviewDate(setOverviewDatePart(overviewDate, { year: event.target.value }))}
                >
                  {overviewYearChoices(allTrips, overviewDate).map((year) => <option key={year} value={year}>{year}</option>)}
                </select>
                <label htmlFor="overview-month">Month</label>
                <select
                  id="overview-month"
                  aria-label="Selected month"
                  value={overviewDate.slice(5, 7)}
                  onChange={(event) => setOverviewDate(setOverviewDatePart(overviewDate, { month: event.target.value }))}
                >
                  {OVERVIEW_MONTHS.map((name, index) => {
                    const value = String(index + 1).padStart(2, "0");
                    return <option key={value} value={value}>{name}</option>;
                  })}
                </select>
                <label htmlFor="overview-day">Day</label>
                <select
                  id="overview-day"
                  aria-label="Selected day"
                  value={overviewDate.slice(8, 10)}
                  onChange={(event) => setOverviewDate(setOverviewDatePart(overviewDate, { day: event.target.value }))}
                >
                  {Array.from({ length: daysInMonth(Number(overviewDate.slice(0, 4)), Number(overviewDate.slice(5, 7))) }, (_, index) => {
                    const value = String(index + 1).padStart(2, "0");
                    return <option key={value} value={value}>{value}</option>;
                  })}
                </select>
              </div>
              <AnalyticsStrip data={data} trips={overviewDayTrips} paymentRequests={paymentRequests} dailyTotals={overviewPeriod === "daily" ? dailyByDate[overviewDate] || null : null} period={overviewPeriod} focusDate={overviewDate} onOpenView={handleOpenView} />

              {/* Recent trip table + financial summary */}
              <div className="grid grid-cols-1 gap-4">
                <div className="panel">
                  <div className="panel-header">
                    <div className="panel-title">{overviewPeriod === "daily" ? "Created or updated" : "Recent Journeys"}</div>
                    <div className="muted">{overviewPeriod === "daily" ? `Created or updated ${overviewPeriodLabel(overviewPeriod, overviewFocusDate(overviewDate))}` : overviewPeriodLabel(overviewPeriod, overviewFocusDate(overviewDate))}</div>
                  </div>
                  <div className="journey-table-panel-body overflow-x-auto">
                    <TripTable trips={overviewPeriod === "daily" ? overviewDayTrips : filteredTrips.filter((trip) => tripInCurrentPeriod(trip, overviewPeriod, overviewFocusDate(overviewDate)))} />
                  </div>
                </div>
              </div>

              <div className="panel dashboard-location-panel">
                <div className="panel-header dashboard-location-header">
                  <div>
                    <div className="panel-title">DB Current Locations</div>
                    <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                      {overviewPeriod === "daily"
                        ? `${locationDetailRows.length} vehicles created or updated ${overviewPeriodLabel("daily", overviewFocusDate(overviewDate))}`
                        : `${locationDetailRows.length} journeys with DB current location, destination, last update, and detail links`}
                    </div>
                  </div>
                </div>
                <div className="dashboard-location-table-wrap dashboard-location-table-scroll">
                  <table className="fleet-table dashboard-location-table">
                    <thead>
                      <tr>
                        {["Vehicle", "Driver", "DB Current", "Destination", "Last Update", "State", "Actions"].map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {locationDetailRows.map(({ trip, destinations, dbLocation }) => {
                        const plate = trip.vehicle_plate || String(trip.vehicle_id || trip.id);
                        const tripId = String(trip.id);
                        const mayetSearch = mayetSearchTerm(plate);
                        return (
                          <tr key={`${trip.id}-${plate}`}>
                            <td><strong>{plate}</strong></td>
                            <td>{trip.driver_name || "Unassigned driver"}</td>
                            <td>{dbLocation}</td>
                            <td>{destinations}</td>
                            <td>{formatDateTime(trip.write_date || trip.departure_date)}</td>
                            <td><span className={`pill ${normalizeState(trip.status)}`}>{stateLabel(trip.status)}</span></td>
                            <td>
                              <div className="dashboard-location-table-actions">
                                <a className="fleet-btn" href={`/map?journey_id=${encodeURIComponent(tripId)}&vehicle=${encodeURIComponent(plate)}`}>
                                  Map
                                </a>
                                <a className="fleet-btn" href={`/detail?journey_id=${encodeURIComponent(tripId)}`}>
                                  Detail
                                </a>
                                <a
                                  className="fleet-btn fleet-btn-secondary"
                                  href={buildMayetUrl(trip.mayet_url, plate, tripId)}
                                  target="_blank"
                                  rel="noreferrer"
                                  onClick={() => mayetSearch && void copyTextToClipboard(mayetSearch)}
                                  title={`Copies ${mayetSearch} before opening Mayet`}
                                >
                                  Mayet
                                </a>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {locationDetailRows.length === 0 && (
                        <tr>
                          <td colSpan={9} className="empty">No journey location details found.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {vehicleConflicts.length > 0 && (
                <div className="panel driver-conflict-panel">
                  <div className="panel-header">
                    <div>
                      <div className="panel-title">Vehicle Assignment Conflicts</div>
                      <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                        Active Odoo trips where one vehicle appears with more than one driver.
                      </div>
                    </div>
                    <span className="pill cancelled">{vehicleConflicts.length} conflicts</span>
                  </div>
                  <div className="panel-body driver-conflict-list">
                    {vehicleConflicts.slice(0, 6).map((conflict) => (
                      <div key={conflict.vehicle_plate} className="driver-conflict-row">
                        <div>
                          <strong>{conflict.vehicle_plate}</strong>
                          <span>{conflict.driver_count} drivers active now</span>
                        </div>
                        <div className="driver-conflict-vehicles">
                          {conflict.drivers.map((driver) => (
                            <button
                              key={driver}
                              type="button"
                              className="fleet-btn"
                              onClick={() => setSearchValue(driver)}
                            >
                              {driver}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            </>
          )}

          {/* ── Supervisors ── */}
          {view === "supervisors" && (
            <div className="panel">
              <div className="panel-header">
                <div className="panel-title">Supervisors</div>
              </div>
              <div style={{ overflowX: "auto" }}>
                <table className="fleet-table pin-scroll" id="supervisor-table">
                  <thead>
                    <tr>
                      {["Supervisor", "Vehicles", "Trips", "Active Scope", "Revenue", "Expense", "Net"].map((h) => (
                        <th key={h} className={h === "Supervisor" ? "pin-col" : undefined}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {supervisorRows.map((row) => {
                      const net = row.revenue - row.expense;
                      const open = selectedSupervisor === row.name;
                      return (
                        <tr key={row.name} onClick={() => setSelectedSupervisor(open ? null : row.name)} style={{ cursor: "pointer" }} title="Open performance">
                          <td className="pin-col">{open ? "▾ " : ""}{row.name}</td>
                          <td>{Array.from(row.vehicles).join(", ")}</td>
                          <td>{row.trips}</td>
                          <td>
                            {row.active > 0 ? (
                              <span className="pill green">{row.active} Active</span>
                            ) : (
                              <span className="pill muted">Idle</span>
                            )}
                          </td>
                          <td className="green">{money(row.revenue)}</td>
                          <td className="red">{money(row.expense)}</td>
                          <td className={net >= 0 ? "green" : "red"}>{money(net)}</td>
                        </tr>
                      );
                    })}
                    {supervisorRows.length === 0 && (
                      <tr>
                        <td colSpan={7} className="empty">No supervisors match this view.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {selectedSupervisor && (
                <div style={{ padding: 16, borderTop: "1px solid var(--border)" }}>
                  <div className="panel-title" style={{ marginBottom: 12 }}>{selectedSupervisor} · reports</div>
                  <SupervisorReports
                    supervisor={selectedSupervisor}
                    plates={Array.from(supervisorRows.find((row) => row.name === selectedSupervisor)?.vehicles || [])}
                  />
                </div>
              )}
            </div>
          )}

          {/* ── Trips ── */}
          {view === "trips" && (
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
                <h2 id="trips-title" style={{ fontWeight: 900, fontSize: 18, margin: 0 }}>
                  {statusFilter === "trip_rows" ? "All Trips" : statusFilter === "active" ? "Active Journeys" : "Journeys"}
                </h2>
                {tripDateScope && (
                  <span className="muted" style={{ fontSize: 13 }}>
                    {overviewPeriodLabel(overviewPeriod, overviewFocusDate(overviewDate))}{routeFilter ? ` · ${routeFilter}` : ""}
                  </span>
                )}
                <span id="search-meta" className="muted" style={{ fontSize: 13 }}>
                  {statusFilter === "trip_rows"
                    ? `${filteredRawTripRows.length} of ${rawTripRows.length} shown`
                    : `${scopedTrips.length} of ${allTrips.length} shown`}
                </span>
                <select
                  id="status-select"
                  className="fleet-input"
                  style={{ width: "auto", minHeight: 36 }}
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="all">All</option>
                  <option value="trip_rows">All Trips</option>
                  <option value="active">Active</option>
                  {Array.from(new Set(allTrips.map(t => normalizeState(t.status)).filter(Boolean))).sort().map(s => (
                    <option key={s} value={s}>{stateLabel(s)}</option>
                  ))}
                </select>
              </div>
              {statusFilter === "trip_rows" ? (
                <div className="panel raw-trip-table-panel" id="trip-list">
                  <div style={{ overflowX: "auto" }}>
                    <table className="fleet-table raw-trip-table">
                      <thead>
                        <tr>
                          {["ID", "Trip", "Vehicle", "Driver", "Origin", "Destination", "Date", "State", "Revenue", "Expense"].map((h) => (
                            <th key={h}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredRawTripRows.map((trip) => {
                          const tripId = String(trip.id);
                          const isExpanded = expandedRawTripId === tripId;
                          const plate = trip.vehicle_plate || trip.vehicle_id || "N/A";
                          const revenue = Number(trip.total_revenue || 0);
                          const expense = Number(trip.total_expense || 0);
                          const net = revenue - expense;
                          const route = buildJourneyRoute(trip);
                          const lineItems = Array.isArray(trip.payment_request_lines) ? trip.payment_request_lines : [];
                          const displayLines = lineItems.length
                            ? lineItems
                            : expense > 0
                              ? [{ item: "Recorded expense", quantity: 1, amount: expense, total: expense }]
                              : [];
                          return (
                            <Fragment key={tripId}>
                              <tr
                                aria-expanded={isExpanded}
                                className="hoverable-row"
                                style={{ cursor: "pointer" }}
                                onClick={() => setExpandedRawTripId((current) => (current === tripId ? null : tripId))}
                                title="Click to expand trip details"
                              >
                                <td>
                                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                    <button
                                      type="button"
                                      aria-label={isExpanded ? "Collapse trip" : "Expand trip"}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        setExpandedRawTripId((current) => (current === tripId ? null : tripId));
                                      }}
                                      style={{
                                        width: 28,
                                        height: 28,
                                        borderRadius: 8,
                                        border: "1px solid var(--line)",
                                        background: "var(--panel-2)",
                                        color: "var(--text)",
                                        display: "inline-flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        flex: "0 0 auto",
                                      }}
                                    >
                                      {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                                    </button>
                                    <span>{trip.id}</span>
                                  </div>
                                </td>
                                <td>{tripDisplayName(trip)}</td>
                                <td>{plate}</td>
                                <td>{trip.driver_name || "Unassigned"}</td>
                                <td>{trip.origin || "N/A"}</td>
                                <td>{displayLocation(trip.destination, "N/A")}</td>
                                <td>{formatDateTime(trip.departure_date || trip.create_date)}</td>
                                <td><span className={`pill ${normalizeState(trip.status)}`}>{stateLabel(trip.status)}</span></td>
                                <td className="green">{money(trip.total_revenue)}</td>
                                <td className="red">{money(trip.total_expense)}</td>
                              </tr>
                              {isExpanded && (
                                <tr className="journey-expanded-row">
                                  <td className="journey-expanded-cell" colSpan={10} style={{ padding: 0, borderBottom: "1px solid var(--line)" }}>
                                    <div
                                      className="journey-expanded-detail"
                                      style={{
                                        padding: 14,
                                        background: "var(--panel-2)",
                                        borderTop: "1px solid var(--line)",
                                        display: "grid",
                                        gap: 12,
                                      }}
                                    >
                                      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                                        <div>
                                          <div style={{ fontWeight: 900, fontSize: 15 }}>{route}</div>
                                          <div className="journey-expanded-summary-line" style={{ marginTop: 5 }}>
                                            <span>{tripDisplayName(trip)}</span>
                                            <span>{plate}</span>
                                            <span>{trip.driver_name || "Unassigned driver"}</span>
                                            <span>{stateLabel(trip.status)}</span>
                                          </div>
                                        </div>
                                        <div className="journey-expanded-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                          <a className="btn" href={`/detail?journey_id=${encodeURIComponent(tripId)}`}>
                                            <PanelRightOpen size={16} /> Detail
                                          </a>
                                          <a className="btn" href={`/map?journey_id=${encodeURIComponent(tripId)}&vehicle=${encodeURIComponent(String(plate))}`}>
                                            <Map size={16} /> Map
                                          </a>
                                        </div>
                                      </div>
                                      <div
                                        style={{
                                          display: "grid",
                                          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                                          gap: 10,
                                        }}
                                      >
                                        {[
                                          ["Departure", formatDateTime(trip.departure_date), ""],
                                          ["Arrival", formatDateTime(trip.arrival_date), ""],
                                          ["Revenue", money(revenue), "green"],
                                          ["Expense", money(expense), "red"],
                                          ["Profit", money(net), net >= 0 ? "green" : "red"],
                                        ].map(([label, value, tone]) => (
                                          <div key={label} className="card" style={{ padding: "9px 10px", background: "var(--panel)" }}>
                                            <div className="card-label">{label}</div>
                                            <div className={`card-value ${tone}`} style={{ fontSize: 15, overflowWrap: "anywhere" }}>{value}</div>
                                          </div>
                                        ))}
                                      </div>
                                      <div
                                        style={{
                                          display: "flex",
                                          gap: 10,
                                          flexWrap: "wrap",
                                          color: "var(--muted)",
                                          fontSize: 12,
                                        }}
                                      >
                                        <span>Route: <strong style={{ color: "var(--text)" }}>{route}</strong></span>
                                        <span>DB current: <strong style={{ color: "var(--text)" }}>{trip.current_location || trip.current_location_note || "N/A"}</strong></span>
                                        <span>Payment requests: <strong style={{ color: "var(--text)" }}>{trip.payment_request_count || 0}</strong></span>
                                        {revenue === 0 && expense === 0 && (
                                          <span>No finance recorded on this trip yet</span>
                                        )}
                                      </div>
                                      <div style={{ overflowX: "auto" }}>
                                        <table className="fleet-table raw-trip-leg-table" style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 8, overflow: "hidden" }}>
                                          <thead>
                                            <tr>
                                              {["No", "Item / Asked For", "Qty", "Asked Price", "Line Total", "Remark"].map((header) => (
                                                <th key={header}>{header}</th>
                                              ))}
                                            </tr>
                                          </thead>
                                          <tbody>
                                            {displayLines.length ? (
                                              displayLines.map((line, index) => {
                                                const quantity = Number(line.quantity || 1);
                                                const amount = Number(line.amount || 0);
                                                const total = Number(line.total ?? amount * quantity);
                                                return (
                                                  <tr key={`${tripId}-line-${index}`}>
                                                    <td>{index + 1}</td>
                                                    <td><strong>{tripLineLabel(line.item, line.description)}</strong></td>
                                                    <td>{quantity || 1}</td>
                                                    <td>{money(amount)}</td>
                                                    <td className={total >= 0 ? "green" : "red"}>{money(total)}</td>
                                                    <td>{line.request_state ? stateLabel(line.request_state) : "Trip expense"}</td>
                                                  </tr>
                                                );
                                              })
                                            ) : (
                                              <tr>
                                                <td colSpan={6} className="empty">No expense/request line items found for this trip.</td>
                                              </tr>
                                            )}
                                          </tbody>
                                        </table>
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                        {filteredRawTripRows.length === 0 && (
                          <tr>
                            <td colSpan={10} className="empty">No trips match this filter.</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="panel" id="trip-list">
                  <TripTable trips={scopedTrips} />
                </div>
              )}
            </div>
          )}

          {/* ── Payments ── */}
          {/* {view === "payments" && !loading && (
            <div style={{ display: "grid", gap: 16 }}>
              <div
                id="payment-grid"
                style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px,1fr))", gap: 12 }}
              >
                {(
                  [
                    ["All Receivables", money(filteredTrips.reduce((s, t) => s + Number(t.total_revenue || 0), 0)), "green"],
                    ["Customer Paid", money(data.payment_summary?.customer_paid_total ?? 0), "green"],
                    ["Customer Pending", money(data.payment_summary?.customer_pending_total ?? 0), "red"],
                    ["Vendor Paid", money(data.payment_summary?.vendor_paid_total ?? 0), "green"],
                    ["Vendor Pending", money(data.payment_summary?.vendor_pending_total ?? 0), "amber"],
                  ] as [string, string, string][]
                ).map(([label, value, tone]) => (
                  <div className="card" key={label}>
                    <div className="card-label">{label}</div>
                    <div className={`card-value ${tone}`}>{value}</div>
                  </div>
                ))}
              </div>
              <div className="panel">
                <div className="panel-header"><div className="panel-title">Payment Details</div></div>
                <div style={{ overflowX: "auto" }}>
                  <table className="fleet-table" id="payment-table">
                    <thead>
                      <tr>
                        {["Trip", "Customer", "Status", "Trips", "Receivable", "Paid", "Pending", "Vendor Pending", "Profit"].map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredTrips.map((t) => (
                        <tr key={t.id}>
                          <td>{t.vehicle_plate || String(t.id)}</td>
                          <td>{t.customer_name || t.driver_name || "Customer not set"}</td>
                          <td>{paymentLabel(t)}</td>
                          <td>{Number(t.trip_count || (Array.isArray(t.trips) ? t.trips.length : 0) || t.order_count || 1)}</td>
                          <td className="green">{money(t.total_revenue)}</td>
                          <td className="green">{money(t.paid_amount)}</td>
                          <td className="amber">{money(t.pending_payment)}</td>
                          <td className="amber">{money(t.pending_expense_payment)}</td>
                          <td className={Number(t.total_revenue || 0) - Number(t.total_expense || 0) >= 0 ? "green" : "red"}>
                            {money(Number(t.total_revenue || 0) - Number(t.total_expense || 0))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )} */}

          {/* ── Locations ── */}
          {view === "locations" && (
            <div className="panel">
              <div className="panel-header"><div className="panel-title">Current Locations</div></div>
              <div style={{ overflowX: "auto" }}>
                <table className="fleet-table" id="location-table">
                  <thead>
                    <tr>
                      {["Location", "Trips", "Active", "Vehicles"].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Object.values(
                      filteredTrips.reduce<Record<string, { location: string; count: number; vehicles: Set<string>; active: number }>>(
                        (acc, t) => {
                          const loc =
                            (t.destinations && t.destinations[0]) ||
                            t.current_location ||
                            "Pending";
                          if (!acc[loc]) acc[loc] = { location: loc, count: 0, vehicles: new Set(), active: 0 };
                          acc[loc].count++;
                          acc[loc].vehicles.add(t.vehicle_plate || "N/A");
                          if (["available", "assigned", "dispatched"].includes(normalizeState(t.status))) acc[loc].active++;
                          return acc;
                        }, {}
                      )
                    ).map((row) => (
                      <tr key={row.location}>
                        <td>{row.location}</td>
                        <td>{row.count}</td>
                        <td>{row.active}</td>
                        <td>{Array.from(row.vehicles).slice(0, 4).join(", ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
