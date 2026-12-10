"use client";

import { useState, useEffect } from "react";
import * as ExcelJS from "exceljs";
import { saveAs } from "file-saver";
import { fetchCachedJson } from "@/lib/api";
import { addisTodayKey } from "@/components/dashboard/AnalyticsStrip";
import { downloadOperationPdf, downloadOperationReport, operationReportCacheKey, operationReportHasSplit, type OperationReport } from "@/components/reports/SupervisorDailyReport";

type Bucket = { revenue: number; cost: number; profit: number };
type MatrixRow = { plate: string; driver: string; buckets: Bucket[]; revenue: number; cost: number; profit: number };
type Matrix = {
  period: "daily" | "monthly" | "yearly";
  anchor: string;
  from: string;
  to: string;
  supervisor_name: string;
  columns: { key: string; label: string }[];
  rows: MatrixRow[];
  totals: { revenue: number; cost: number; profit: number; vehicles: number };
  warning?: string;
};

const money = (amount: number) => amount.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const margin = (profit: number, revenue: number) => (revenue ? `${Math.round((profit / revenue) * 100)}%` : "—");

async function generateReportFile(matrix: Matrix) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Report");
  const periodColumns = matrix.period === "daily" ? [] : matrix.columns;
  const headers = ["No", "Driver", "Plate", ...(matrix.period === "daily" ? ["Revenue", "Cost", "Profit", "Margin"] : periodColumns.map((column) => column.label)), ...(matrix.period === "daily" ? [] : ["Revenue", "Cost", "Profit"])];
  sheet.addRow([`${matrix.supervisor_name} ${matrix.period} report`]);
  sheet.mergeCells(1, 1, 1, headers.length);
  sheet.getCell(1, 1).font = { name: "Calibri", size: 14, bold: true };
  sheet.addRow([matrix.from === matrix.to ? matrix.from : `${matrix.from} to ${matrix.to}`]);
  const header = sheet.addRow(headers);
  header.font = { name: "Calibri", bold: true };
  matrix.rows.forEach((row, index) => {
    const values: Array<string | number> = [index + 1, row.driver, row.plate];
    if (matrix.period === "daily") values.push(row.revenue, row.cost, row.profit, margin(row.profit, row.revenue));
    else {
      row.buckets.forEach((bucket) => values.push(bucket.revenue || bucket.cost ? bucket.profit : ""));
      values.push(row.revenue, row.cost, row.profit);
    }
    sheet.addRow(values);
  });
  const totals = matrix.totals;
  const totalRow: Array<string | number> = ["", "", "Total"];
  if (matrix.period === "daily") totalRow.push(totals.revenue, totals.cost, totals.profit, margin(totals.profit, totals.revenue));
  else {
    periodColumns.forEach(() => totalRow.push(""));
    totalRow.push(totals.revenue, totals.cost, totals.profit);
  }
  sheet.addRow(totalRow);
  sheet.columns.forEach((column) => { column.width = 16; });
  const buffer = await workbook.xlsx.writeBuffer();
  const safeName = (matrix.supervisor_name || "supervisor").replace(/[^\w.-]+/g, "_");
  saveAs(new Blob([buffer]), `${safeName}_${matrix.period}_${matrix.from}.xlsx`);
}

export default function PerformanceMatrix({ supervisor }: { supervisor?: string }) {
  const [period, setPeriod] = useState<Matrix["period"]>("daily");
  const [anchor, setAnchor] = useState(addisTodayKey);
  const [matrix, setMatrix] = useState<Matrix | null>(null);
  const [note, setNote] = useState("Loading performance…");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const onSync = (event: Event) => {
      const detail = (event as CustomEvent<{ syncing?: boolean }>).detail;
      if (detail && detail.syncing === false) setReload((value) => value + 1);
    };
    window.addEventListener("fleet-sync-state", onSync);
    return () => window.removeEventListener("fleet-sync-state", onSync);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ period, anchor });
    if (supervisor) params.set("supervisor", supervisor);
    const key = `supervisor:performance:v2:${supervisor || "self"}:${period}:${anchor}`;
    setNote("Loading performance…");
    void fetchCachedJson<Matrix>(`/api/supervisor/performance?${params.toString()}`, undefined, {
      cacheKey: key, ttlMs: 60_000, forceRefresh: true, ignoreSaved: true, timeoutMs: 60_000,
    })
      .then((data) => {
        if (cancelled) return;
        setMatrix(data);
        setNote(`${data.warning ? `${data.warning} ` : ""}${data.supervisor_name} · ${data.from}${data.from === data.to ? "" : ` to ${data.to}`}`);
      })
      .catch(() => {
        if (cancelled) return;
        setMatrix(null);
        setNote("The live database did not answer.");
      });
    return () => { cancelled = true; };
  }, [anchor, period, supervisor, reload]);

  const totals = matrix?.totals;
  const profit = totals?.profit || 0;
  const columns = period === "daily" ? [] : (matrix?.columns || []);
  const generateReport = async () => {
    if (period === "daily") {
      const params = new URLSearchParams({ report_date: anchor.slice(0, 10) });
      if (supervisor) params.set("supervisor", supervisor);
      const report = await fetchCachedJson<OperationReport>(`/api/supervisor/operation-report?${params.toString()}`, undefined, {
        cacheKey: operationReportCacheKey(supervisor, anchor.slice(0, 10)),
        ttlMs: 60_000,
        forceRefresh: true,
        ignoreSaved: true,
        timeoutMs: 25_000,
      });
      if (report.saved_copy && !operationReportHasSplit(report)) {
        setNote("The live database did not answer, so this copy has totals only. Generate report again.");
        return;
      }
      await downloadOperationReport(report, anchor.slice(0, 10));
      return;
    }
    if (!matrix?.rows) return;
    await generateReportFile(matrix);
  };

  return <section aria-label="Performance matrix">
    <div className="report-tabs" style={{ padding: 0, marginBottom: 12 }}>
      {(["daily", "monthly", "yearly"] as const).map((item) => (
        <button key={item} className={`report-tab${period === item ? " active" : ""}`} onClick={() => setPeriod(item)}>
          {item === "daily" ? "Daily" : item === "monthly" ? "Monthly" : "Yearly"}
        </button>
      ))}
    </div>
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
      <label>{period === "yearly" ? "Year" : period === "monthly" ? "Month" : "Date"}{" "}
        <input type={period === "yearly" ? "number" : period === "monthly" ? "month" : "date"} value={period === "yearly" ? anchor.slice(0, 4) : period === "monthly" ? anchor.slice(0, 7) : anchor} onChange={(event) => {
          const value = event.target.value;
          if (period === "yearly") setAnchor(`${value}-01-01`);
          else if (period === "monthly") setAnchor(`${value}-01`);
          else setAnchor(value);
        }} />
      </label>
      <button className="btn" onClick={() => setAnchor(addisTodayKey())}>Today</button>
      <button className="btn primary" type="button" onClick={() => void generateReport()} disabled={!matrix}>Excel</button>
      {period === "daily" && <button className="btn" type="button" onClick={() => void (async () => {
        const params = new URLSearchParams({ report_date: anchor.slice(0, 10) });
        if (supervisor) params.set("supervisor", supervisor);
        try {
          const report = await fetchCachedJson<OperationReport>(`/api/supervisor/operation-report?${params.toString()}`, undefined, {
            cacheKey: operationReportCacheKey(supervisor, anchor.slice(0, 10)),
            ttlMs: 60_000,
            forceRefresh: true,
            ignoreSaved: true,
            timeoutMs: 25_000,
          });
          if (report.saved_copy && !operationReportHasSplit(report)) {
            setNote("The live database did not answer, so this copy has totals only. Generate report again.");
            return;
          }
          downloadOperationPdf(report, anchor.slice(0, 10));
        } catch {
          setNote("Allow the PDF window, then try again.");
        }
      })()} disabled={!matrix}>PDF</button>}
      <span className="muted">{note}</span>
    </div>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12, marginBottom: 12 }}>
      <div className="card"><div className="card-label">Revenue</div><div className="card-value green">{money(totals?.revenue || 0)}</div></div>
      <div className="card"><div className="card-label">Cost</div><div className="card-value">{money(totals?.cost || 0)}</div></div>
      <div className="card"><div className="card-label">Profit</div><div className={`card-value ${profit >= 0 ? "green" : "red"}`}>{money(profit)}</div></div>
      <div className="card"><div className="card-label">Margin</div><div className="card-value">{margin(profit, totals?.revenue || 0)}</div></div>
    </div>
    <div style={{ overflowX: "auto" }}>
      <table className="fleet-table pin-scroll">
        <thead>
          <tr>
            <th className="pin-col pin-narrow">No</th>
            <th className="pin-col-2">Driver</th>
            <th>Plate</th>
            {period === "daily" ? <><th>Revenue</th><th>Cost</th><th>Profit</th><th>Margin</th></> : columns.map((column) => <th key={column.key}>{column.label}</th>)}
            {period !== "daily" && <><th>Revenue</th><th>Cost</th><th>Profit</th></>}
          </tr>
        </thead>
        <tbody>
          {(matrix?.rows || []).length === 0 ? (
            <tr><td colSpan={period === "daily" ? 7 : 6 + columns.length} className="empty">No assigned vehicles for this supervisor.</td></tr>
          ) : (matrix?.rows || []).map((row, index) => (
            <tr key={row.plate}>
              <td className="pin-col pin-narrow">{index + 1}</td>
              <td className="pin-col-2">{row.driver}</td>
              <td><strong>{row.plate}</strong></td>
              {period === "daily" ? <>
                <td className="green">{money(row.revenue)}</td>
                <td>{money(row.cost)}</td>
                <td className={row.profit >= 0 ? "green" : "red"}>{money(row.profit)}</td>
                <td>{margin(row.profit, row.revenue)}</td>
              </> : row.buckets.map((bucket, bucketIndex) => (
                <td key={columns[bucketIndex]?.key || bucketIndex} className={bucket.profit > 0 ? "green" : bucket.profit < 0 ? "red" : "muted"} title={`Revenue ${money(bucket.revenue)} · Cost ${money(bucket.cost)}`}>
                  {bucket.revenue || bucket.cost ? money(bucket.profit) : "—"}
                </td>
              ))}
              {period !== "daily" && <>
                <td className="green">{money(row.revenue)}</td>
                <td>{money(row.cost)}</td>
                <td className={row.profit >= 0 ? "green" : "red"}>{money(row.profit)}</td>
              </>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </section>;
}
