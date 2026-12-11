"use client";

import * as ExcelJS from "exceljs";
import { saveAs } from "file-saver";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { Pencil, RefreshCw } from "lucide-react";
import type { DailyProfitRow } from "@/types/trip";

const LOGO = "/brand/top-logo.png";
const CONTACT = "/brand/top-contact.png";
const HEADERS = ["No.", "Driver name", "Plate number", "Route / assignment", "Total daily revenue", "Cost", "Actual daily revenue", "Revenue remark"];

const amount = (value: number) => value.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = (value: number) => `${(value * 100).toLocaleString("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

function actualValue(row: DailyProfitRow) {
  if (row.actual === undefined || row.actual === null || String(row.actual).trim() === "") return "";
  const parsed = Number(String(row.actual).replace(/,/g, "").trim());
  return Number.isFinite(parsed) ? parsed : String(row.actual);
}

function parsedActual(row: DailyProfitRow) {
  const parsed = Number(String(row.actual ?? "").replace(/,/g, "").trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

export function managementTotals(rows: DailyProfitRow[]) {
  const reported = rows.reduce((sum, row) => sum + Number(row.rent_amount || 0), 0);
  const cost = rows.reduce((sum, row) => sum + Number(row.daily_total_cost || 0), 0);
  const actual = rows.reduce((sum, row) => sum + parsedActual(row), 0);
  const net = actual - cost;
  const actualProfit = actual - cost;
  return {
    reported,
    cost,
    actual,
    actualProfit,
    gap: reported - actual,
    net,
    realization: reported ? actual / reported : 0,
    costRatio: actual ? cost / actual : 0,
    margin: actual ? net / actual : 0,
  };
}

function rowKeyOf(row: DailyProfitRow) {
  return row.row_key || `${row.plate_number}:${row.trip_id || row.no}`;
}

function remarkValue(row: DailyProfitRow) {
  const remark = row.remark !== undefined && row.remark !== null && String(row.remark).trim() !== ""
    ? String(row.remark)
    : String(row.revenue_description || "");
  return remark;
}

function remarkLines(value: string) {
  return String(value || "").split(/\s*(?:·|\n)\s*/).map((part) => part.trim()).filter(Boolean);
}

function dateLine(date: string) {
  return `Report date: ${date || "Latest"} (source label: E.C.)`;
}

function text(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "\u0026amp;")
    .replace(/</g, "\u0026lt;")
    .replace(/>/g, "\u0026gt;")
    .replace(/"/g, "\u0026quot;");
}

async function brandImage(path: string) {
  const response = await fetch(path);
  if (!response.ok) return "";
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

export async function downloadManagementExcel(rows: DailyProfitRow[], reportDate: string) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Management Report");
  const totals = managementTotals(rows);
  const navy = "FF061D71";
  const line = { style: "thin" as const, color: { argb: "FFD5DEEF" } };
  const border = { top: line, left: line, bottom: line, right: line };
  [8, 26, 16, 28, 20, 14, 20, 16, 36].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
  [24, 24, 24, 16].forEach((height, index) => { sheet.getRow(index + 1).height = height; });
  sheet.pageSetup = {
    orientation: "landscape",
    fitToPage: false,
    horizontalCentered: true,
    margins: { left: 0.5, right: 0.5, top: 0.5, bottom: 0.45, header: 0.2, footer: 0.2 },
  };
  sheet.views = [{ showGridLines: false, zoomScale: 110 }];
  const [logo, contact] = await Promise.all([brandImage(LOGO), brandImage(CONTACT)]);
  if (logo) sheet.addImage(workbook.addImage({ base64: logo, extension: "png" }), { tl: { col: 0.15, row: 0.15 }, ext: { width: 96, height: 64 } });
  if (contact) sheet.addImage(workbook.addImage({ base64: contact, extension: "png" }), { tl: { col: 5.15, row: 0.15 }, ext: { width: 210, height: 64 } });

  sheet.mergeCells(6, 1, 6, 8);
  const title = sheet.getCell(6, 1);
  title.value = "Daily Cost & Profit Management Report";
  title.font = { name: "Arial", size: 16, bold: true, color: { argb: navy } };
  title.alignment = { horizontal: "center", vertical: "middle", wrapText: false };
  sheet.getRow(6).height = 28;

  sheet.mergeCells(7, 1, 7, 4);
  sheet.mergeCells(7, 5, 7, 8);
  sheet.getCell(7, 1).value = "TOP FLEET  /  EXECUTIVE FINANCIAL REVIEW";
  sheet.getCell(7, 1).font = { name: "Arial", size: 10, bold: true, color: { argb: navy } };
  sheet.getCell(7, 5).value = dateLine(reportDate);
  sheet.getCell(7, 5).font = { name: "Arial", size: 10, bold: true, color: { argb: "FF082BB8" } };
  sheet.getCell(7, 5).alignment = { horizontal: "right", vertical: "middle" };

  const header = sheet.getRow(9);
  HEADERS.forEach((heading, index) => {
    const cell = header.getCell(index + 1);
    cell.value = heading;
    cell.font = { name: "Arial", size: 9, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: navy } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: false };
    cell.border = border;
  });
  header.height = 36;

  rows.forEach((row, index) => {
    const excelRow = sheet.getRow(10 + index);
    const remark = remarkValue(row);
    const values: Array<string | number> = [
      row.no || index + 1,
      row.driver_name || "",
      row.plate_number || "",
      row.remarks || "",
      Number(row.rent_amount || 0),
      Number(row.daily_total_cost || 0),
      actualValue(row),
      remarkLines(remark).join("\n"),
    ];
    values.forEach((value, column) => {
      const cell = excelRow.getCell(column + 1);
      cell.value = value;
      cell.font = { name: "Arial", size: 10, color: { argb: "FF152440" } };
      cell.border = border;
      cell.alignment = {
        horizontal: column >= 4 && column <= 6 ? "right" : column === 0 || column === 2 ? "center" : "left",
        vertical: "middle",
        wrapText: column === 3 || column === 7,
        indent: column === 0 || (column >= 4 && column <= 6) ? 0 : 1,
      };
      if (column >= 4 && column <= 6 && typeof value === "number") cell.numFmt = "#,##0.00";
    });
    const lines = (text: string, chars: number) => {
      const words = String(text || "").split(/\s+/).filter(Boolean);
      if (!words.length) return 1;
      let count = 1;
      let used = 0;
      words.forEach((word) => {
        const need = word.length + (used ? 1 : 0);
        if (used && used + need > chars) { count += 1; used = word.length; }
        else used += need;
      });
      return count;
    };
    excelRow.height = 20 * Math.max(
      1,
      lines(String(row.remarks || ""), 30),
      lines(remark, 42),
    ) + 12;
  });

  const totalRowNumber = 10 + rows.length;
  const totalRow = sheet.getRow(totalRowNumber);
  sheet.mergeCells(totalRowNumber, 1, totalRowNumber, 4);
  [ "TOTAL (ETB)", "", "", "", totals.reported, totals.cost, totals.actual, "" ].forEach((value, column) => {
    const cell = totalRow.getCell(column + 1);
    cell.value = value;
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: navy } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF0FF" } };
    cell.border = border;
    cell.alignment = { horizontal: column >= 4 ? "right" : "left", vertical: "middle" };
    if (column >= 4 && column <= 6) cell.numFmt = "#,##0.00";
  });

  const cards: Array<[string, string | number, string, string | number]> = [
    ["Reported daily revenue", totals.reported, "Revenue realization", totals.realization],
    ["Actual daily revenue", totals.actual, "Reported vs actual gap", totals.gap],
    ["Total cost", totals.cost, "Cost / actual revenue", totals.costRatio],
    ["Actual profit", totals.actualProfit, "Net contribution", totals.net],
  ];
  cards.forEach(([topLabel, topValue, bottomLabel, bottomValue], index) => {
    const start = index * 2 + 1;
    const labelRow = totalRowNumber + 2;
    const valueRow = labelRow + 1;
    const secondLabel = labelRow + 2;
    const secondValue = labelRow + 3;
    sheet.mergeCells(labelRow, start, labelRow, start + 1);
    sheet.mergeCells(valueRow, start, valueRow, start + 1);
    sheet.mergeCells(secondLabel, start, secondLabel, start + 1);
    sheet.mergeCells(secondValue, start, secondValue, start + 1);
    const write = (rowNumber: number, value: string | number, bold: boolean, format?: string) => {
      const cell = sheet.getCell(rowNumber, start);
      cell.value = value;
      cell.font = { name: "Arial", size: bold ? 14 : 9, bold, color: { argb: bold ? navy : "FF60718A" } };
      cell.alignment = { horizontal: "center", vertical: "middle" };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF0FF" } };
      if (format) cell.numFmt = format;
    };
    write(labelRow, topLabel, false);
    write(valueRow, topValue, true, "#,##0.00");
    write(secondLabel, bottomLabel, false);
    write(secondValue, bottomValue, true, index === 0 || index === 2 ? "0.0%" : "#,##0.00");
  });

  const marginRow = totalRowNumber + 6;
  sheet.mergeCells(marginRow, 7, marginRow, 8);
  sheet.mergeCells(marginRow + 1, 7, marginRow + 1, 8);
  const marginLabel = sheet.getCell(marginRow, 7);
  marginLabel.value = "Contribution margin";
  marginLabel.font = { name: "Arial", size: 9, color: { argb: "FF60718A" } };
  marginLabel.alignment = { horizontal: "center", vertical: "middle" };
  marginLabel.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF0FF" } };
  const marginValue = sheet.getCell(marginRow + 1, 7);
  marginValue.value = totals.margin;
  marginValue.numFmt = "0.0%";
  marginValue.font = { name: "Arial", size: 14, bold: true, color: { argb: navy } };
  marginValue.alignment = { horizontal: "center", vertical: "middle" };
  marginValue.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF0FF" } };

  const buffer = await workbook.xlsx.writeBuffer();
  saveAs(new Blob([buffer]), `TOP_Fleet_Management_Cost_and_Profit_${reportDate || "latest"}.xlsx`);
}

export async function printManagementReport(rows: DailyProfitRow[], reportDate: string) {
  const totals = managementTotals(rows);
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a3" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const [logo, contact] = await Promise.all([brandImage(LOGO), brandImage(CONTACT)]);
  if (logo) doc.addImage(`data:image/png;base64,${logo}`, "PNG", 36, 18, 92, 64);
  if (contact) doc.addImage(`data:image/png;base64,${contact}`, "PNG", pageWidth - 230, 16, 190, 68);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.setTextColor(6, 29, 113);
  doc.text("Daily Cost & Profit Management Report", pageWidth / 2, 102, { align: "center" });
  doc.setFontSize(9);
  doc.text("TOP FLEET / EXECUTIVE FINANCIAL REVIEW", 36, 118);
  doc.setTextColor(8, 43, 184);
  doc.text(dateLine(reportDate), pageWidth - 36, 118, { align: "right" });
  autoTable(doc, {
    startY: 136,
    head: [HEADERS],
    body: rows.map((row, index) => {
      const actual = actualValue(row);
      return [
        String(row.no || index + 1),
        row.driver_name || "",
        row.plate_number || "",
        row.remarks || "",
        amount(Number(row.rent_amount || 0)),
        amount(Number(row.daily_total_cost || 0)),
        typeof actual === "number" ? amount(actual) : "",
        remarkLines(remarkValue(row)).join("\n"),
      ];
    }),
    foot: [[
      { content: "TOTAL (ETB)", colSpan: 4, styles: { halign: "left" } },
      { content: amount(totals.reported), styles: { halign: "right" } },
      { content: amount(totals.cost), styles: { halign: "right" } },
      { content: amount(totals.actual), styles: { halign: "right" } },
      "",
    ]],
    showFoot: "lastPage",
    styles: { fontSize: 10, cellPadding: { top: 8, right: 10, bottom: 8, left: 10 }, overflow: "linebreak", textColor: [21, 36, 64], valign: "middle", minCellHeight: 28 },
    headStyles: { fillColor: [6, 29, 113], textColor: 255, fontStyle: "bold", halign: "center", valign: "middle", fontSize: 9 },
    footStyles: { fillColor: [234, 240, 255], textColor: [6, 29, 113], fontStyle: "bold", minCellHeight: 30 },
    columnStyles: {
      0: { cellWidth: 42, halign: "center" },
      1: { cellWidth: 150 },
      2: { cellWidth: 100 },
      3: { cellWidth: 170 },
      4: { cellWidth: 105, halign: "right" },
      5: { cellWidth: 80, halign: "right" },
      6: { cellWidth: 115, halign: "right" },
      7: { cellWidth: 373 },
    },
    margin: { left: 28, right: 28 },
  });
  const afterTable = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 140;
  let y = afterTable + 16;
  if (y > 500) {
    doc.addPage();
    y = 36;
  }
  const cards = [
    ["Reported daily revenue", amount(totals.reported), "Revenue realization", percent(totals.realization)],
    ["Actual daily revenue", amount(totals.actual), "Reported vs actual gap", amount(totals.gap)],
    ["Total cost", amount(totals.cost), "Cost / actual revenue", percent(totals.costRatio)],
    ["Actual profit", amount(totals.actualProfit), "Net contribution", amount(totals.net)],
  ];
  const cardWidth = (pageWidth - 72 - 18) / 4;
  cards.forEach((card, index) => {
    const x = 36 + index * (cardWidth + 6);
    doc.setFillColor(234, 240, 255);
    doc.rect(x, y, cardWidth, 62, "F");
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(96, 113, 138);
    doc.text(card[0], x + cardWidth / 2, y + 14, { align: "center" });
    doc.text(card[2], x + cardWidth / 2, y + 40, { align: "center" });
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(6, 29, 113);
    doc.text(card[1], x + cardWidth / 2, y + 28, { align: "center" });
    doc.text(card[3], x + cardWidth / 2, y + 54, { align: "center" });
  });
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(6, 29, 113);
  doc.text(`Contribution margin: ${percent(totals.margin)}`, pageWidth / 2, y + 80, { align: "center" });
  doc.save(`TOP_Fleet_Management_Cost_and_Profit_${reportDate || "latest"}.pdf`);
}

export default function ManagementDailyReport({
  rows,
  reportDate,
  warning,
  editable,
  saveStatus,
  onSaveAll,
  onActualChange,
  onRemarkChange,
  onCommit,
  onEditingChange,
}: {
  rows: DailyProfitRow[];
  reportDate: string;
  warning?: string;
  editable?: boolean;
  saveStatus?: "idle" | "saving" | "saved" | "error";
  onSaveAll?: () => void;
  onActualChange: (rowKey: string, value: string) => void;
  onRemarkChange: (rowKey: string, value: string) => void;
  onCommit: (row: DailyProfitRow) => void;
  onEditingChange?: (editing: boolean) => void;
}) {
  const totals = managementTotals(rows);
  return (
    <div className="daily-supervisor-report-sheet operation-report-sheet fleet-template-sheet mgmt-report">
      {warning && <div className="login-error">{warning}</div>}
      <div className="fleet-template-brand">
        <img src={LOGO} alt="TOP" />
        <img src={CONTACT} alt="TOP Beverage Industries & Trading" />
      </div>
      <div className="daily-supervisor-report-title" style={{ fontStyle: "normal", color: "#061d71" }}>Daily Cost & Profit Management Report</div>
      <div className="fleet-template-meta">
        <span>TOP FLEET / EXECUTIVE FINANCIAL REVIEW</span>
        <span>{dateLine(reportDate)}</span>
      </div>
      {editable && (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginBottom: 8 }}>
          {saveStatus === "saving" && <span style={{ fontSize: 12, color: "var(--primary)" }}><RefreshCw size={13} className="spin" /> Saving...</span>}
          {saveStatus === "saved" && <span style={{ fontSize: 12, color: "#16a34a", fontWeight: 600 }}>Saved</span>}
          {saveStatus === "error" && <span style={{ fontSize: 12, color: "#dc2626", fontWeight: 600 }}>Save failed</span>}
          <button className="fleet-btn fleet-btn-secondary" style={{ padding: "4px 12px", fontSize: 12, minHeight: 30 }} onClick={onSaveAll} disabled={saveStatus === "saving"}>Save All Changes</button>
        </div>
      )}
      <div className="report-sheet-scroll">
        <table className="fleet-table daily-profit-table operation-report-table" style={{ borderCollapse: "collapse", fontSize: 13, fontFamily: "Arial, sans-serif" }}>
          <thead>
            <tr>
              {HEADERS.map((heading, index) => (
                <th key={heading} style={{ border: "1px solid #d5deef", padding: "8px 10px", textAlign: "center", background: "#061d71", color: "#fff", fontWeight: 700 }}>
                  {heading}
                  {editable && (index === 6 || index === 7) && <Pencil size={11} style={{ display: "inline", marginLeft: 4, opacity: 0.8 }} />}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={8} className="empty" style={{ padding: 16, textAlign: "center" }}>No revenue or expense rows found for this date.</td></tr>
            ) : rows.map((row) => {
              const key = rowKeyOf(row);
              const actual = actualValue(row);
              return (
                <tr key={key}>
                  <td style={{ border: "1px solid #d5deef", padding: "6px 8px", textAlign: "center" }}>{row.no}</td>
                  <td style={{ border: "1px solid #d5deef", padding: "6px 8px" }}>{row.driver_name}</td>
                  <td style={{ border: "1px solid #d5deef", padding: "6px 8px" }}>{row.plate_number}</td>
                  <td style={{ border: "1px solid #d5deef", padding: "6px 8px", whiteSpace: "normal" }}>{row.remarks}</td>
                  <td style={{ border: "1px solid #d5deef", padding: "6px 8px", textAlign: "right" }}>{amount(Number(row.rent_amount || 0))}</td>
                  <td style={{ border: "1px solid #d5deef", padding: "6px 8px", textAlign: "right" }}>{amount(Number(row.daily_total_cost || 0))}</td>
                  <td style={{ border: "1px solid #d5deef", padding: editable ? "4px 8px" : "6px 8px", textAlign: "right" }}>
                    {editable ? (
                      <input className="fleet-input" type="text" value={row.actual ?? ""} placeholder="" onFocus={() => onEditingChange?.(true)} onChange={(event) => onActualChange(key, event.target.value)} onBlur={(event) => onCommit({ ...row, actual: event.currentTarget.value })} onKeyDown={(event) => { if (event.key === "Enter") (event.target as HTMLInputElement).blur(); }} style={{ width: "100%", minWidth: 90, textAlign: "right", minHeight: 28, height: 28, padding: "4px 8px" }} />
                    ) : typeof actual === "number" ? amount(actual) : actual}
                  </td>
                  <td style={{ border: "1px solid #d5deef", padding: editable ? "4px 8px" : "6px 8px", whiteSpace: "normal", minWidth: 180 }}>
                    {editable ? (
                      <textarea className="fleet-input" value={remarkLines(remarkValue(row)).join("\n")} rows={Math.max(2, remarkLines(remarkValue(row)).length)} onFocus={() => onEditingChange?.(true)} onChange={(event) => onRemarkChange(key, event.target.value)} onBlur={(event) => onCommit({ ...row, remark: event.currentTarget.value })} style={{ width: "100%", minWidth: 220, minHeight: 56, height: "auto", lineHeight: 1.35, whiteSpace: "pre-wrap", resize: "vertical", padding: "4px 8px" }} />
                    ) : remarkLines(remarkValue(row)).map((line) => <div key={line}>{line}</div>)}
                  </td>
                </tr>
              );
            })}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr>
                <td colSpan={4} style={{ border: "1px solid #d5deef", padding: "8px 10px", fontWeight: 700, background: "#eaf0ff", color: "#061d71" }}>TOTAL (ETB)</td>
                <td style={{ border: "1px solid #d5deef", padding: "8px 10px", textAlign: "right", fontWeight: 700, background: "#eaf0ff", color: "#061d71" }}>{amount(totals.reported)}</td>
                <td style={{ border: "1px solid #d5deef", padding: "8px 10px", textAlign: "right", fontWeight: 700, background: "#eaf0ff", color: "#061d71" }}>{amount(totals.cost)}</td>
                <td style={{ border: "1px solid #d5deef", padding: "8px 10px", textAlign: "right", fontWeight: 700, background: "#eaf0ff", color: "#061d71" }}>{amount(totals.actual)}</td>
                <td style={{ border: "1px solid #d5deef", background: "#eaf0ff" }} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <div className="mgmt-summary">
        <div><small>Reported daily revenue</small><strong>{amount(totals.reported)}</strong><small>Revenue realization</small><strong>{percent(totals.realization)}</strong></div>
        <div><small>Actual daily revenue</small><strong>{amount(totals.actual)}</strong><small>Reported vs actual gap</small><strong>{amount(totals.gap)}</strong></div>
        <div><small>Total cost</small><strong>{amount(totals.cost)}</strong><small>Cost / actual revenue</small><strong>{percent(totals.costRatio)}</strong></div>
        <div><small>Actual profit</small><strong>{amount(totals.actualProfit)}</strong><small>Net contribution</small><strong>{amount(totals.net)}</strong><small>Contribution margin</small><strong>{percent(totals.margin)}</strong></div>
      </div>
    </div>
  );
}
