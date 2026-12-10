"use client";

import { useEffect, useMemo, useState } from "react";
import * as ExcelJS from "exceljs";
import { saveAs } from "file-saver";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { fetchCachedJson, readCachedJson } from "@/lib/api";
import { addisTodayKey } from "@/components/dashboard/AnalyticsStrip";
import { money, paymentRequestItemLines, repeatedGroupSpan } from "@/lib/formatters";
import { plateKey } from "@/lib/scope";
import type { PaymentRequest, PaymentRequestLine } from "@/types/trip";

const CACHE_KEY = "reports:payment-requests:odoo-db-v7-approve";
type Page = "confirmed" | "approved";

type SheetRow = {
  supervisor: string;
  vehicle: string;
  route: string;
  requestId: string | number;
  item: string;
  description: string;
  quantity: number;
  amount: number;
  lineTotal: number;
};

const HEADERS = ["No", "Supervisor", "Plate number", "Route", "Item / Asked For", "Qty", "Asked Price", "Line Total", "Requested total", "REMARK"];

function requestLines(pr: PaymentRequest): PaymentRequestLine[] {
  if (Array.isArray(pr.line_items) && pr.line_items.length) return pr.line_items;
  if (pr.request_text) {
    return pr.request_text.split("\n").filter(Boolean).map((line) => ({
      item: line,
      description: "",
      amount: 0,
      quantity: 1,
      total: 0,
    }));
  }
  return [{ item: pr.name || "Item", description: "", amount: pr.total_amount || 0, quantity: 1, total: pr.total_amount || 0 }];
}

function routeOf(pr: PaymentRequest) {
  const named = String(pr.route_name || "").trim();
  if (named) return named;
  const origin = String(pr.origin || "").trim();
  const destination = String(pr.destination || "").trim();
  if (origin && destination) return `${origin} to ${destination}`;
  return pr.trip_reference || "";
}

function dayOf(value?: string | null) {
  return String(value || "").slice(0, 10);
}

function isApproved(pr: PaymentRequest) {
  const state = String(pr.state || "").toLowerCase();
  return Boolean(pr.approved_on) || ["approved", "paid", "posted", "done"].includes(state);
}


const THIN = { style: "thin" as const, color: { argb: "FFD5DEEF" } };
const BOX = { top: THIN, left: THIN, bottom: THIN, right: THIN };

function driverNoAt(rows: SheetRow[], index: number) {
  return rows.slice(0, index + 1).filter((item, itemIndex) => itemIndex === 0 || item.supervisor !== rows[itemIndex - 1].supervisor).length;
}

async function downloadPaymentSheet(rows: SheetRow[], driverTotals: Map<string, number>, total: number, title: string, date: string, kind: "xlsx" | "pdf") {
  const safe = title.replace(/[^A-Za-z0-9]+/g, "_");
  if (kind === "pdf") {
    const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
    doc.setFontSize(14);
    doc.text(title, 36, 36);
    doc.setFontSize(10);
    doc.text(`Date - ${date}`, 36, 54);
    autoTable(doc, {
      startY: 68,
      head: [HEADERS],
      body: rows.map((row, index) => {
        const driverEnd = index + 1 === rows.length || row.supervisor !== rows[index + 1].supervisor;
        const plateEnd = index + 1 === rows.length || row.supervisor !== rows[index + 1].supervisor || row.vehicle !== rows[index + 1].vehicle;
        const routeEnd = plateEnd || row.route !== rows[index + 1].route;
        return [
          driverEnd ? String(driverNoAt(rows, index)) : "",
          driverEnd ? row.supervisor : "",
          plateEnd ? (row.vehicle || "–") : "",
          routeEnd ? (row.route || "–") : "",
          paymentRequestItemLines(row.item, row.description).join("\n"),
          String(row.quantity),
          money(row.amount),
          money(row.lineTotal),
          driverEnd ? money(driverTotals.get(row.supervisor) || 0) : "",
          "",
        ];
      }),
      foot: [[{ content: "Total", colSpan: 8, styles: { halign: "right", fontStyle: "bold" } }, { content: money(total), styles: { halign: "right", fontStyle: "bold" } }, ""]],
      styles: { fontSize: 9, cellPadding: 6, overflow: "linebreak", valign: "middle", lineWidth: 0.3, lineColor: [213, 222, 239], minCellHeight: 28 },
      headStyles: { fillColor: [6, 29, 113], textColor: 255, halign: "center" },
      columnStyles: { 5: { halign: "center" }, 6: { halign: "right" }, 7: { halign: "right" }, 8: { halign: "right" } },
    });
    doc.save(`Payment_Requests_${safe}_${date}.pdf`);
    return;
  }
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Payment Requests");
  [8, 24, 16, 28, 42, 12, 14, 16, 18, 24].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
  sheet.mergeCells(1, 1, 1, 10);
  sheet.getCell(1, 1).value = title;
  sheet.getCell(1, 1).font = { name: "Arial", size: 14, bold: true };
  sheet.getCell(1, 1).alignment = { horizontal: "center", vertical: "middle" };
  sheet.mergeCells(2, 1, 2, 3);
  sheet.getCell(2, 1).value = `Date - ${date}`;
  sheet.getCell(2, 1).font = { name: "Arial", size: 11 };
  HEADERS.forEach((heading, index) => {
    const cell = sheet.getCell(3, index + 1);
    cell.value = heading;
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF061D71" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = BOX;
  });
  rows.forEach((row, index) => {
    const driverEnd = index + 1 === rows.length || row.supervisor !== rows[index + 1].supervisor;
    const plateEnd = index + 1 === rows.length || row.supervisor !== rows[index + 1].supervisor || row.vehicle !== rows[index + 1].vehicle;
    const routeEnd = plateEnd || row.route !== rows[index + 1].route;
    const values = [
      driverEnd ? driverNoAt(rows, index) : "",
      driverEnd ? row.supervisor : "",
      plateEnd ? (row.vehicle || "–") : "",
      routeEnd ? (row.route || "–") : "",
      paymentRequestItemLines(row.item, row.description).join("\n"),
      row.quantity,
      row.amount,
      row.lineTotal,
      driverEnd ? (driverTotals.get(row.supervisor) || 0) : "",
      "",
    ];
    values.forEach((value, column) => {
      const cell = sheet.getCell(4 + index, column + 1);
      cell.value = value;
      cell.font = { name: "Arial", size: 10 };
      cell.border = BOX;
      cell.alignment = {
        horizontal: [6, 7, 8].includes(column) ? "right" : column === 4 ? "left" : "center",
        vertical: "middle",
        wrapText: column !== 5,
      };
      if ([6, 7, 8].includes(column) && typeof value === "number") cell.numFmt = "#,##0.00";
    });
    const lineCount = (value: string | number, width: number) => String(value ?? "").split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / Math.max(8, width))), 0);
    const lines = Math.max(lineCount(values[1], 22), lineCount(values[2], 14), lineCount(values[3], 24), lineCount(values[4], 36), 1);
    sheet.getRow(4 + index).height = lines * 24;
  });
  const totalRow = 4 + rows.length;
  for (let column = 1; column <= 10; column += 1) {
    const cell = sheet.getCell(totalRow, column);
    cell.border = BOX;
    cell.font = { name: "Arial", size: 11, bold: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF92D050" } };
    cell.alignment = { horizontal: column === 9 ? "right" : "center", vertical: "middle" };
  }
  sheet.mergeCells(totalRow, 1, totalRow, 7);
  sheet.getCell(totalRow, 8).value = "Total";
  sheet.getCell(totalRow, 9).value = total;
  sheet.getCell(totalRow, 9).numFmt = "#,##0.00";
  const buffer = await workbook.xlsx.writeBuffer();
  saveAs(new Blob([buffer]), `Payment_Requests_${safe}_${date}.xlsx`);
}

export default function SupervisorPaymentToday({ plates }: { plates?: string[] }) {
  const [page, setPage] = useState<Page>("confirmed");
  const [date, setDate] = useState(addisTodayKey);
  const [requests, setRequests] = useState<PaymentRequest[]>(() => readCachedJson<PaymentRequest[]>(CACHE_KEY) || []);
  const [note, setNote] = useState(requests.length ? "" : "Loading payment requests…");
  const [loaded, setLoaded] = useState(requests.length > 0);

  useEffect(() => {
    let cancelled = false;
    const saved = readCachedJson<PaymentRequest[]>(CACHE_KEY) || [];
    if (saved.length) setRequests(saved);
    const apply = (rows: PaymentRequest[], failed = false) => {
      if (cancelled) return;
      setRequests(rows);
      setLoaded(true);
      setNote(failed ? "Showing the saved copy. The live database did not answer." : "");
    };
    const load = () => fetchCachedJson<PaymentRequest[]>("/api/reports/payment-requests", undefined, {
      cacheKey: CACHE_KEY,
      ttlMs: 30_000,
      revalidate: true,
      timeoutMs: 12_000,
    }).then((rows) => apply(Array.isArray(rows) ? rows : [])).catch(() => apply(saved, true));
    void load();
    const timer = window.setInterval(() => { void load(); }, 30_000);
    const onUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ cacheKey?: string; data?: PaymentRequest[] }>).detail;
      if (detail?.cacheKey === CACHE_KEY && Array.isArray(detail.data)) apply(detail.data);
    };
    window.addEventListener("fleet-cache-updated", onUpdate);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("fleet-cache-updated", onUpdate);
    };
  }, []);

  const plateSet = useMemo(() => new Set((plates || []).map((plate) => plateKey(plate)).filter(Boolean)), [plates]);

  const rows = useMemo(() => {
    return requests
      .filter((pr) => plateSet.has(plateKey(pr.vehicle_plate)))
      .filter((pr) => {
        const state = String(pr.state || "").toLowerCase();
        const requestDay = dayOf(pr.date);
        const approvedDay = dayOf(pr.approved_on);
        if (state === "cancelled" || state === "canceled") return false;
        if (page === "approved") return isApproved(pr) && (requestDay === date || approvedDay === date);
        return requestDay === date || (isApproved(pr) && approvedDay === date);
      })
      .flatMap((pr) => requestLines(pr).map((line): SheetRow => ({
        supervisor: pr.driver_name || pr.supervisor_name || pr.requester_name || "Unassigned",
        vehicle: pr.vehicle_plate || "",
        route: routeOf(pr),
        requestId: pr.id,
        item: line.item || "",
        description: line.description || "",
        quantity: line.quantity || 1,
        amount: line.amount || 0,
        lineTotal: line.total ?? ((line.amount || 0) * (line.quantity || 1)),
      })))
      .sort((a, b) => a.supervisor.localeCompare(b.supervisor) || a.vehicle.localeCompare(b.vehicle) || a.route.localeCompare(b.route) || String(a.requestId).localeCompare(String(b.requestId)));
  }, [date, page, plateSet, requests]);

  const driverTotals = useMemo(() => {
    const totals = new Map<string, number>();
    rows.forEach((row) => totals.set(row.supervisor, (totals.get(row.supervisor) || 0) + Number(row.lineTotal || 0)));
    return totals;
  }, [rows]);
  const total = rows.reduce((sum, row) => sum + Number(row.lineTotal || 0), 0);
  const title = page === "confirmed" ? "Confirmed Payment Requests" : "Approved Payment Requests";

  return <section aria-label="Payment request today">
    <div className="report-tabs" role="tablist" aria-label="Payment request pages">
      <button type="button" className={`report-tab${page === "confirmed" ? " active" : ""}`} onClick={() => setPage("confirmed")}>Confirmed</button>
      <button type="button" className={`report-tab${page === "approved" ? " active" : ""}`} onClick={() => setPage("approved")}>Approved</button>
    </div>
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", margin: "12px 0" }}>
      <label>Date <input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
      <button className="btn" type="button" onClick={() => setDate(addisTodayKey())}>Today</button>
      <button className="btn" type="button" disabled={!rows.length} onClick={() => { void downloadPaymentSheet(rows, driverTotals, total, title, date, "xlsx"); }}>Excel</button>
      <button className="btn" type="button" disabled={!rows.length} onClick={() => { void downloadPaymentSheet(rows, driverTotals, total, title, date, "pdf"); }}>PDF</button>
      <span className="muted" role="status">{note || `${rows.length} lines · ${money(total)}`}</span>
    </div>
    <div className="daily-supervisor-report-sheet">
      <div className="daily-supervisor-report-title" style={{ fontStyle: "normal" }}>{title}</div>
      <div className="daily-supervisor-report-date" style={{ fontStyle: "normal" }}>Date - {date}</div>
      <div className="report-sheet-scroll">
        <table className="fleet-table daily-supervisor-preview-table daily-report-preview-table" style={{ fontStyle: "normal" }}>
          <thead>
            <tr>{HEADERS.map((heading) => <th key={heading}>{heading}</th>)}</tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={10} className="empty">{!loaded ? "Loading payment requests…" : plateSet.size ? "No payment requests for these vehicles on this date." : "No assigned vehicles."}</td></tr>
            ) : rows.map((row, index) => {
              const supervisorKey = (item: SheetRow) => item.supervisor || "Unassigned";
              const supervisorSpan = repeatedGroupSpan(rows, index, supervisorKey);
              const plateSpan = repeatedGroupSpan(rows, index, (item) => `${item.supervisor}|${item.vehicle}`);
              const routeSpan = repeatedGroupSpan(rows, index, (item) => `${item.supervisor}|${item.vehicle}|${item.route}`);
              const driverNo = rows.slice(0, index + 1).filter((item, itemIndex) => repeatedGroupSpan(rows, itemIndex, supervisorKey) > 0).length;
              const groupEnd = index + 1 === rows.length || supervisorKey(rows[index + 1]) !== supervisorKey(row);
              const plateKey = `${row.supervisor}|${row.vehicle}`;
              const routeKey = `${plateKey}|${row.route}`;
              const plateEnd = index + 1 === rows.length || `${rows[index + 1].supervisor}|${rows[index + 1].vehicle}` !== plateKey;
              const routeEnd = index + 1 === rows.length || `${rows[index + 1].supervisor}|${rows[index + 1].vehicle}|${rows[index + 1].route}` !== routeKey;
              return <tr key={`${row.requestId}-${index}`} className={groupEnd ? "driver-group-end" : undefined}>
                <td className="daily-report-no daily-report-number">{groupEnd ? driverNo : ""}</td>
                <td className="daily-report-span">{groupEnd ? row.supervisor : ""}</td>
                <td className="daily-report-span">{plateEnd ? (row.vehicle || "–") : ""}</td>
                <td className="daily-report-span">{routeEnd ? (row.route || "–") : ""}</td>
                <td className="daily-report-item">{paymentRequestItemLines(row.item, row.description).map((line, lineIndex) => <div key={lineIndex}>{line}</div>)}</td>
                <td className="daily-report-center daily-report-number">{row.quantity}</td>
                <td className="daily-report-money">{money(row.amount)}</td>
                <td className="daily-report-money green">{money(row.lineTotal)}</td>
                <td className="daily-report-span daily-report-money">{groupEnd ? money(driverTotals.get(row.supervisor) || 0) : ""}</td>
                <td></td>
              </tr>;
            })}
          </tbody>
          {rows.length > 0 && <tfoot>
            <tr>
              <td colSpan={7}></td>
              <td className="daily-report-total-label">Total</td>
              <td className="daily-report-total-value">{money(total)}</td>
              <td></td>
            </tr>
          </tfoot>}
        </table>
      </div>
    </div>
  </section>;
}
