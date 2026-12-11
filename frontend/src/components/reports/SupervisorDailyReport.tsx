"use client";

import { useEffect, useState } from "react";
import * as ExcelJS from "exceljs";
import { saveAs } from "file-saver";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { fetchCachedJson, formatSyncTime } from "@/lib/api";
import { addisTodayKey } from "@/components/dashboard/AnalyticsStrip";
import { formatEthiopian, gregorianToEthiopian } from "@/lib/ethiopianDate";

export type OperationRow = {
  no?: number;
  plate_number?: string;
  vehicle_type?: string;
  payment_requested?: string;
  driver_name?: string;
  route?: string;
  fuel?: number;
  per_diem?: number;
  other?: number;
  total_expensive?: number;
  total_revenue?: number;
  remark?: string;
};
export type OperationReport = {
  report_date?: string;
  supervisor_name?: string;
  synced_at?: string;
  warning?: string;
  saved_copy?: boolean;
  revenue_note?: string;
  rows?: OperationRow[];
  totals?: { fuel?: number; per_diem?: number; other?: number; expensive?: number; revenue?: number };
};

const HEADERS = ["No.", "Plate No.", "Driver name", "Route / assignment", "Fuel expenses", "Per diem & overtime", "Other expenses", "Total expenses", "Total revenue", "Remark"];
const DOWNLOAD_HEADERS = HEADERS;
const DOWNLOAD_COLS = DOWNLOAD_HEADERS.length;
const money = (amount: number) => amount.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const LOGO = "/brand/top-logo.png";
const CONTACT = "/brand/top-contact.png";
const FOOTER = "/brand/top-footer.png";

export function operationReportCacheKey(supervisor: string | undefined, date: string) {
  return `supervisor:operation-report:v13:${supervisor || "self"}:${date}`;
}

export function operationReportHasSplit(report: OperationReport) {
  const rows = report.rows || [];
  const expensive = rows.reduce((sum, row) => sum + Number(row.total_expensive || 0), 0);
  if (!expensive) return true;
  return rows.some((row) => Number(row.fuel || 0) || Number(row.per_diem || 0) || Number(row.other || 0));
}

function dateLine(iso?: string) {
  const ethiopian = iso ? gregorianToEthiopian(iso) : null;
  const gregorian = iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "";
  return ethiopian ? `Report date: ${gregorian}  /  ${formatEthiopian(ethiopian)} (source date)` : `Report date: ${iso || ""}`;
}

function sheetTotals(report: OperationReport) {
  const rows = report.rows || [];
  const totals = report.totals || {};
  const fuel = rows.reduce((sum, row) => sum + Number(row.fuel || 0), 0);
  const perDiem = rows.reduce((sum, row) => sum + Number(row.per_diem || 0), 0);
  const other = rows.reduce((sum, row) => sum + Number(row.other || 0), 0);
  const revenue = rows.length ? rows.reduce((sum, row) => sum + Number(row.total_revenue || 0), 0) : Number(totals.revenue || 0);
  const expensive = rows.length ? rows.reduce((sum, row) => sum + Number(row.total_expensive || 0), 0) : Number(totals.expensive || 0);
  return { rows, fuel: rows.length ? fuel : Number(totals.fuel || 0), perDiem: rows.length ? perDiem : Number(totals.per_diem || 0), other: rows.length ? other : Number(totals.other || 0), revenue, expensive, profit: revenue - expensive };
}

function reportNotes(report: OperationReport) {
  const notes = [String(report.revenue_note || "").trim()].filter(Boolean);
  if (report.saved_copy || report.warning) notes.push(report.warning || "Data status: saved copy only. The live database did not respond.");
  return notes;
}

function downloadNotes(report: OperationReport) {
  if (report.saved_copy || report.warning) return [report.warning || "Data status: saved copy only. The live database did not respond."];
  return [];
}

async function brandImage(path: string) {
  const response = await fetch(path);
  if (!response.ok) return "";
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function expenseCell(amount?: number) {
  return amount ? money(amount) : "-";
}

function fileName(report: OperationReport, date: string, extension: string) {
  const safeName = (report.supervisor_name || "supervisor").replace(/[^\w.-]+/g, "_");
  return `TOP_Fleet_Daily_Report_${safeName}_${date}.${extension}`;
}

export async function downloadOperationReport(report: OperationReport, fallbackDate: string) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Daily Report");
  const date = report.report_date || fallbackDate;
  const { rows, fuel, perDiem, other, revenue, expensive, profit } = sheetTotals(report);
  const notes = reportNotes(report);
  const navy = "FF061D71";
  const line = { style: "thin" as const, color: { argb: "FF000000" } };
  const border = { top: line, left: line, bottom: line, right: line };
  const font = { name: "Arial", size: 10, color: { argb: "FF152440" } };
  [6, 16, 22, 18, 15, 16, 15, 16, 16, 28].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
  for (let row = 1; row <= 5; row += 1) sheet.getRow(row).height = row === 1 ? 8 : 18;
  const [logo, contact, footer] = await Promise.all([brandImage(LOGO), brandImage(CONTACT), brandImage(FOOTER)]);
  if (logo) sheet.addImage(workbook.addImage({ base64: logo, extension: "png" }), { tl: { col: 0.1, row: 1 }, ext: { width: 118, height: 84 } });
  if (contact) sheet.addImage(workbook.addImage({ base64: contact, extension: "png" }), { tl: { col: 6.2, row: 1 }, ext: { width: 250, height: 92 } });

  sheet.mergeCells(6, 1, 6, DOWNLOAD_COLS);
  const title = sheet.getCell(6, 1);
  title.value = "Daily Vehicle Operation & Financial Performance";
  title.font = { name: "Arial", size: 15, bold: true, color: { argb: navy } };
  title.alignment = { horizontal: "center", vertical: "middle" };
  sheet.getRow(6).height = 24;

  sheet.mergeCells(7, 1, 7, 4);
  sheet.mergeCells(7, 5, 7, DOWNLOAD_COLS);
  sheet.getCell(7, 1).value = "TOP FLEET  /  DAILY OPERATIONS";
  sheet.getCell(7, 1).font = { name: "Arial", size: 10, bold: true, color: { argb: navy } };
  sheet.getCell(7, 6).value = dateLine(date);
  sheet.getCell(7, 6).font = { name: "Arial", size: 10, bold: true, color: { argb: "FF082BB8" } };
  sheet.getCell(7, 6).alignment = { horizontal: "right", vertical: "middle" };

  const cards = [
    ["Vehicles listed", String(rows.length), 1, 2],
    ["Total revenue (ETB)", revenue, 3, 4],
    ["Total expenses (ETB)", expensive, 5, 7],
    ["Profit", profit, 8, DOWNLOAD_COLS],
  ] as const;
  cards.forEach(([label, value, start, end]) => {
    sheet.mergeCells(9, start, 9, end);
    sheet.mergeCells(10, start, 10, end);
    const labelCell = sheet.getCell(9, start);
    const valueCell = sheet.getCell(10, start);
    labelCell.value = label;
    valueCell.value = value;
    labelCell.font = { name: "Arial", size: 9, color: { argb: "FF60718A" } };
    valueCell.font = { name: "Arial", size: 14, bold: true, color: { argb: navy } };
    labelCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF0FF" } };
    valueCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF2F6FD" } };
    [labelCell, valueCell].forEach((cell) => {
      cell.alignment = { horizontal: "center", vertical: "middle" };
      cell.border = border;
    });
    if (typeof value === "number") valueCell.numFmt = "#,##0.00";
  });
  sheet.getRow(9).height = 16;
  sheet.getRow(10).height = 24;

  sheet.mergeCells(12, 1, 12, DOWNLOAD_COLS);
  sheet.getCell(12, 1).value = "VEHICLE REGISTER  /  Amounts in ETB";
  sheet.getCell(12, 1).font = { name: "Arial", size: 10, bold: true, color: { argb: navy } };
  const header = sheet.getRow(13);
  DOWNLOAD_HEADERS.forEach((label, index) => {
    const cell = header.getCell(index + 1);
    cell.value = label;
    cell.font = { name: "Arial", size: 9, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: navy } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = border;
  });
  header.height = 30;

  const listed: OperationRow[] = rows.length ? rows : [{ driver_name: "No assigned vehicles" }];
  listed.forEach((row, index) => {
    const excelRow = sheet.getRow(14 + index);
    const values: Array<string | number> = [
      row.no || index + 1,
      row.plate_number || "",
      row.driver_name || "Unassigned",
      row.route || "",
      row.fuel ? Number(row.fuel) : "-",
      row.per_diem ? Number(row.per_diem) : "-",
      row.other ? Number(row.other) : "-",
      row.total_expensive ? Number(row.total_expensive) : "-",
      Number(row.total_revenue || 0),
      String(row.remark || "").split(/\s*·\s*/).filter(Boolean).join("\n"),
    ];
    excelRow.height = Math.max(18, Math.ceil(String(row.remark || row.route || "").length / 28) * 16);
    values.forEach((value, column) => {
      const cell = excelRow.getCell(column + 1);
      cell.value = value;
      cell.font = font;
      cell.border = border;
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: index % 2 ? "FFF9FBFF" : "FFFFFFFF" } };
      cell.alignment = { horizontal: column >= 4 && column <= 8 ? "right" : column === 0 ? "center" : "left", vertical: "middle", wrapText: true };
      if (typeof value === "number") cell.numFmt = "#,##0.00";
    });
  });

  const totalRow = sheet.getRow(14 + listed.length);
  ["TOTAL (ETB)", "", "", "", fuel, perDiem, other, expensive, revenue, ""].forEach((value, column) => {
    const cell = totalRow.getCell(column + 1);
    cell.value = value;
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: navy } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF0FF" } };
    cell.border = border;
    cell.alignment = { horizontal: column >= 4 && column <= 8 ? "right" : "left", vertical: "middle" };
    if (typeof value === "number") cell.numFmt = "#,##0.00";
  });
  sheet.mergeCells(totalRow.number, 1, totalRow.number, 4);
  totalRow.height = 22;

  const noteStart = totalRow.number + 2;
  sheet.mergeCells(noteStart, 1, noteStart, DOWNLOAD_COLS);
  sheet.getCell(noteStart, 1).value = "REPORT NOTES";
  sheet.getCell(noteStart, 1).font = { name: "Arial", size: 10, bold: true, color: { argb: navy } };
  notes.forEach((text, index) => {
    const rowNumber = noteStart + 1 + index;
    sheet.mergeCells(rowNumber, 1, rowNumber, DOWNLOAD_COLS);
    const cell = sheet.getCell(rowNumber, 1);
    cell.value = text;
    cell.font = font;
    cell.alignment = { horizontal: "left", vertical: "middle", wrapText: true };
    sheet.getRow(rowNumber).height = Math.max(18, Math.ceil(text.length / 110) * 16);
  });
  if (footer) sheet.addImage(workbook.addImage({ base64: footer, extension: "png" }), { tl: { col: 0, row: noteStart + notes.length + 1 }, ext: { width: 520, height: 122 } });
  sheet.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
  sheet.pageSetup.printArea = `A1:J${noteStart + notes.length + 4}`;
  sheet.headerFooter = { oddFooter: "TOP Fleet  |  Daily operations" };
  const buffer = await workbook.xlsx.writeBuffer();
  saveAs(new Blob([buffer]), fileName(report, date, "xlsx"));
}

export async function downloadOperationPdf(report: OperationReport, fallbackDate: string) {
  const date = report.report_date || fallbackDate;
  const { rows, fuel, perDiem, other, revenue, expensive, profit } = sheetTotals(report);
  const notes = reportNotes(report);
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const [logo, contact, footer] = await Promise.all([brandImage(LOGO), brandImage(CONTACT), brandImage(FOOTER)]);
  if (logo) doc.addImage(`data:image/png;base64,${logo}`, "PNG", 28, 16, 78, 52);
  if (contact) doc.addImage(`data:image/png;base64,${contact}`, "PNG", pageWidth - 196, 14, 168, 56);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(6, 29, 113);
  doc.text("Daily Vehicle Operation & Financial Performance", pageWidth / 2, 86, { align: "center" });
  doc.setFontSize(8);
  doc.text("TOP FLEET / DAILY OPERATIONS", 28, 102);
  doc.setTextColor(8, 43, 184);
  doc.text(dateLine(date), pageWidth - 28, 102, { align: "right" });
  const cards = [
    ["Vehicles listed", String(rows.length)],
    ["Total revenue (ETB)", money(revenue)],
    ["Total expenses (ETB)", money(expensive)],
    ["Profit", money(profit)],
  ];
  const cardWidth = (pageWidth - 56 - 18) / 4;
  cards.forEach((card, index) => {
    const x = 28 + index * (cardWidth + 6);
    doc.setFillColor(234, 240, 255);
    doc.rect(x, 110, cardWidth, 32, "F");
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(96, 113, 138);
    doc.text(card[0], x + cardWidth / 2, 122, { align: "center" });
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(6, 29, 113);
    doc.text(card[1], x + cardWidth / 2, 136, { align: "center" });
  });
  autoTable(doc, {
    startY: 152,
    head: [DOWNLOAD_HEADERS],
    body: (rows.length ? rows : [{ driver_name: "No assigned vehicles" }]).map((row, index) => [
      String(row.no || index + 1),
      row.plate_number || "",
      row.driver_name || "Unassigned",
      row.route || "",
      row.fuel ? money(Number(row.fuel)) : "-",
      row.per_diem ? money(Number(row.per_diem)) : "-",
      row.other ? money(Number(row.other)) : "-",
      row.total_expensive ? money(Number(row.total_expensive)) : "-",
      money(Number(row.total_revenue || 0)),
      String(row.remark || "").split(/\s*·\s*/).filter(Boolean).join("\n"),
    ]),
    foot: [[{ content: "TOTAL (ETB)", colSpan: 4, styles: { halign: "left" } }, money(fuel), money(perDiem), money(other), money(expensive), money(revenue), ""]],
    styles: { fontSize: 8, cellPadding: { top: 6, right: 4, bottom: 6, left: 4 }, minCellHeight: 22, overflow: "linebreak", textColor: [21, 36, 64], lineColor: [0, 0, 0], lineWidth: 0.8 },
    headStyles: { fillColor: [6, 29, 113], textColor: 255, fontStyle: "bold", halign: "center" },
    footStyles: { fillColor: [234, 240, 255], textColor: [6, 29, 113], fontStyle: "bold" },
    columnStyles: Object.fromEntries([28, 68, 96, 88, 64, 72, 58, 78, 78, 136].map((weight, index) => {
      const width = (pageWidth - 56) * weight / 766;
      return [index, { cellWidth: width, halign: index === 0 || (index >= 4 && index <= 8) ? "center" : "left" }];
    })),
    margin: { left: 28, right: 28 },
    tableWidth: pageWidth - 56,
  });
  const afterTable = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 160;
  let y = afterTable + 16;
  if (y > 540) {
    doc.addPage();
    y = 36;
  }
  if (notes.length) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(6, 29, 113);
    doc.text("REPORT NOTES", 28, y);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(21, 36, 64);
    doc.text(doc.splitTextToSize(notes.join(" "), pageWidth - 56), 28, y + 14);
    y += 28;
  }
  const footerW = 460;
  const footerH = 107;
  if (footer) {
    let footerY = y + 10;
    if (footerY + footerH > 575) {
      doc.addPage();
      footerY = 28;
    }
    doc.addImage(`data:image/png;base64,${footer}`, "PNG", (pageWidth - footerW) / 2, footerY, footerW, footerH);
  }
  doc.save(fileName(report, date, "pdf"));
}

export default function SupervisorDailyReport({ supervisor }: { supervisor?: string }) {
  const [date, setDate] = useState(addisTodayKey);
  const [report, setReport] = useState<OperationReport | null>(null);
  const [note, setNote] = useState("Loading daily report…");

  useEffect(() => {
    let cancelled = false;
    setNote("Loading daily report…");
    const params = new URLSearchParams({ report_date: date });
    if (supervisor) params.set("supervisor", supervisor);
    const key = operationReportCacheKey(supervisor, date);
    const apply = (data: OperationReport) => {
      if (cancelled) return;
      if (String(data.report_date || "").slice(0, 10) !== date) return;
      setReport(data);
      setNote(data.saved_copy || data.warning ? (data.warning || "Showing the saved copy. The live database did not answer.") : `${data.supervisor_name || supervisor || "Supervisor"} · ${dateLine(data.report_date || date)}`);
    };
    const load = () => fetchCachedJson<OperationReport>(`/api/supervisor/operation-report?${params.toString()}&refresh=true`, undefined, { cacheKey: key, ttlMs: 0, forceRefresh: true, timeoutMs: 25_000 })
      .then(apply)
      .catch(() => { if (!cancelled) setNote("The live database did not answer. The old amount stays off this sheet."); });
    const refreshNow = () => { if (document.visibilityState === "visible") void load(); };
    void load();
    const timer = window.setInterval(refreshNow, 10_000);
    window.addEventListener("fleet-live-synced", refreshNow);
    window.addEventListener("focus", refreshNow);
    document.addEventListener("visibilitychange", refreshNow);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("fleet-live-synced", refreshNow);
      window.removeEventListener("focus", refreshNow);
      document.removeEventListener("visibilitychange", refreshNow);
    };
  }, [date, supervisor]);

  const summary = sheetTotals(report || {});
  const rows = summary.rows;
  const shownRevenue = summary.revenue;
  const shownExpense = summary.expensive;
  const shownProfit = summary.profit;
  const notes = reportNotes(report || {});

  // Group assigned vehicles by current location (from route field)
  const locationGroups: Record<string, string[]> = {};
  rows.forEach((row) => {
    const location = row.route?.trim() || "Unknown";
    const plate = row.plate_number?.trim() || "-";
    if (!locationGroups[location]) locationGroups[location] = [];
    locationGroups[location].push(plate);
  });
  const sortedLocations = Object.entries(locationGroups).sort((a, b) => b[1].length - a[1].length);

  // State for clickable location tooltip
  const [hoveredLocation, setHoveredLocation] = useState<string | null>(null);
  const [clickedLocation, setClickedLocation] = useState<string | null>(null);

  return <section aria-label="Daily report">
    <div className="report-toolbar">
      <label>Report date <input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
      <button className="btn" onClick={() => setDate(addisTodayKey())}>Today</button>
      <button className="btn primary" type="button" onClick={async () => {
        const params = new URLSearchParams({ report_date: date });
        if (supervisor) params.set("supervisor", supervisor);
        try {
          const freshReport = await fetchCachedJson<OperationReport>(`/api/supervisor/operation-report?${params.toString()}`, undefined, {
            cacheKey: operationReportCacheKey(supervisor, date),
            ttlMs: 60_000,
            forceRefresh: true,
            ignoreSaved: true,
            timeoutMs: 25_000,
          });
          if (freshReport.saved_copy && !operationReportHasSplit(freshReport)) {
            setNote("The live database did not answer, so this copy has totals only. Generate report again.");
            return;
          }
          await downloadOperationReport(freshReport, date);
        } catch {
          setNote("Excel report did not get the live sheet. Try again.");
        }
      }} disabled={!report || !date}>Excel</button>
      <button className="btn" type="button" onClick={() => {
        if (!report) return;
        void downloadOperationPdf(report, date).catch(() => setNote("PDF did not download. Try again."));
      }} disabled={!report || !date}>PDF</button>
      <span className="muted" role="status">{note}</span>
    </div>
    <div className="daily-supervisor-report-sheet operation-report-sheet fleet-template-sheet">
      <div className="fleet-template-brand">
        <img src={LOGO} alt="TOP" />
        <img src={CONTACT} alt="TOP Beverage Industries & Trading" />
      </div>
      <div className="daily-supervisor-report-title" style={{ fontStyle: "normal", color: "#061d71" }}>Daily Vehicle Operation & Financial Performance</div>
      <div className="fleet-template-meta"><span>TOP FLEET / DAILY OPERATIONS</span><span>{dateLine(report?.report_date || date)}</span></div>
      <div className="fleet-template-cards">
        <div><small>Vehicles listed</small><strong>{rows.length}</strong></div>
        <div><small>Total revenue (ETB)</small><strong>{money(shownRevenue)}</strong></div>
        <div><small>Total expenses (ETB)</small><strong>{money(shownExpense)}</strong></div>
        <div><small>Profit</small><strong>{money(shownProfit)}</strong></div>
      </div>
      <div className="fleet-template-register">VEHICLE REGISTER / Amounts in ETB</div>
      <div className="report-sheet-scroll">
        <table className="fleet-table daily-profit-table operation-report-table" style={{ border: "1px solid #000", borderCollapse: "collapse", fontSize: 13, fontFamily: "Times New Roman, serif" }}>
          <thead>
            <tr>
              {HEADERS.map((heading, index) => (
                <th key={heading} style={{ border: "1px solid #000", padding: "8px 10px", textAlign: index === 0 ? "center" : index >= 4 && index <= 8 ? "center" : "left", fontStyle: "normal", fontWeight: 700 }}>{heading}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={10} className="empty" data-label="">{report ? "No assigned vehicles for this supervisor." : note}</td></tr>
            ) : rows.map((row) => (
              <tr key={`${row.plate_number}-${row.no}`}>
                <td data-label="No." style={{ border: "1px solid #000", padding: "6px 8px", textAlign: "center" }}>{row.no}</td>
                <td data-label="Plate No." style={{ border: "1px solid #000", padding: "6px 8px" }}>{row.plate_number || ""}</td>
                <td data-label="Driver" style={{ border: "1px solid #000", padding: "6px 8px" }}>{row.driver_name || "Unassigned"}</td>
                <td data-label="Route" style={{ border: "1px solid #000", padding: "6px 8px", cursor: row.route ? "pointer" : "default" }} onClick={() => row.route && setClickedLocation(row.route)}>{row.route || ""}</td>
                <td data-label="Fuel" style={{ border: "1px solid #000", padding: "6px 8px", textAlign: "center" }}>{expenseCell(row.fuel)}</td>
                <td data-label="Per Diem" style={{ border: "1px solid #000", padding: "6px 8px", textAlign: "center" }}>{expenseCell(row.per_diem)}</td>
                <td data-label="Other" style={{ border: "1px solid #000", padding: "6px 8px", textAlign: "center" }}>{expenseCell(row.other)}</td>
                <td data-label="Total Expensive" style={{ border: "1px solid #000", padding: "6px 8px", textAlign: "center" }}>{expenseCell(row.total_expensive)}</td>
                <td data-label="Total Revenue" style={{ border: "1px solid #000", padding: "6px 8px", textAlign: "center" }}>{money(Number(row.total_revenue || 0))}</td>
                <td data-label="Remark" style={{ border: "1px solid #000", padding: "6px 8px", whiteSpace: "normal", minWidth: 240 }}>{String(row.remark || "").split(/\s*·\s*/).filter(Boolean).map((line) => <div key={line}>{line}</div>)}</td>
              </tr>
            ))}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr>
                <td colSpan={4} data-label="" style={{ border: "1px solid #000", padding: "8px 10px", fontWeight: 700 }}>TOTAL (ETB)</td>
                <td data-label="Fuel expenses" style={{ border: "1px solid #000", padding: "8px 10px", textAlign: "center", fontWeight: 700 }}>{money(summary.fuel)}</td>
                <td data-label="Per diem & overtime" style={{ border: "1px solid #000", padding: "8px 10px", textAlign: "center", fontWeight: 700 }}>{money(summary.perDiem)}</td>
                <td data-label="Other expenses" style={{ border: "1px solid #000", padding: "8px 10px", textAlign: "center", fontWeight: 700 }}>{money(summary.other)}</td>
                <td data-label="Total Expensive" style={{ border: "1px solid #000", padding: "8px 10px", textAlign: "center", fontWeight: 700 }}>{money(shownExpense)}</td>
                <td data-label="Sum of revenue" style={{ border: "1px solid #000", padding: "8px 10px", textAlign: "center", fontWeight: 700 }}>{money(shownRevenue)}</td>
                <td data-label="Remark" style={{ border: "1px solid #000", padding: "8px 10px", fontWeight: 700 }}></td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <div className="operation-report-summary fleet-template-notes">
        <div>REPORT NOTES</div>
        {notes.map((text) => <div key={text} style={{ fontWeight: 400, marginTop: 6 }}>{text}</div>)}
      </div>
      <div className="operation-report-location">
        <div style={{ fontWeight: 700, marginBottom: 8, color: "#061d71" }}>CURRENT LOCATION</div>
        {sortedLocations.length === 0 ? (
          <div style={{ color: "#666", fontStyle: "italic" }}>No assigned vehicles with location data.</div>
        ) : (
          sortedLocations.map(([location, plates]) => (
            <div key={location} style={{ marginBottom: 6, fontSize: 12 }}>
              <span style={{ fontWeight: 600 }}>{plates.length} {location}</span>  [{plates.join(", ")}]
            </div>
          ))
        )}
      </div>

      {/* Click tooltip for location plates */}
      {clickedLocation && locationGroups[clickedLocation] && (
        <div
          style={{
            position: "fixed",
            top: "50%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            background: "#fff",
            border: "2px solid #061d71",
            borderRadius: 8,
            padding: 20,
            boxShadow: "0 10px 40px rgba(0,0,0,0.3)",
            zIndex: 9999,
            maxWidth: 400,
            textAlign: "center",
          }}
          onClick={() => setClickedLocation(null)}
        >
          <div style={{ fontWeight: 700, color: "#061d71", marginBottom: 12, fontSize: 16 }}>
            {clickedLocation} ({locationGroups[clickedLocation].length} vehicles)
          </div>
          <div style={{ fontSize: 13, lineHeight: 1.8 }}>
            {locationGroups[clickedLocation].map((plate, i) => (
              <div key={i} style={{ fontFamily: "monospace" }}>{plate}</div>
            ))}
          </div>
          <div style={{ marginTop: 16, fontSize: 11, color: "#666" }}>Click anywhere to close</div>
        </div>
      )}
      <img className="fleet-template-footer" src={FOOTER} alt="" />
    </div>
  </section>;
}