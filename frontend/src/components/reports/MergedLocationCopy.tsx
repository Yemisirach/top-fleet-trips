"use client";

import { useMemo, useState } from "react";
import { useTheme } from "@/hooks/useTheme";
import { useFleetSync } from "@/components/layout/LastSync";

type LocationRow = {
  current_location_name?: string;
  current_location_note?: string;
};

function placeName(row: LocationRow) {
  const name = String(row.current_location_name || row.current_location_note || "").trim();
  return name || "Unknown";
}

export function mergedLocationText(rows: LocationRow[], assignedOnly: boolean) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const name = placeName(row);
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const lines = [...counts.entries()].sort((left, right) => {
    const unknownLeft = left[0].toLowerCase() === "unknown";
    const unknownRight = right[0].toLowerCase() === "unknown";
    if (unknownLeft !== unknownRight) return unknownLeft ? 1 : -1;
    if (right[1] !== left[1]) return right[1] - left[1];
    return left[0].localeCompare(right[0]);
  });
  const title = assignedOnly
    ? "Current Location Report for assigned vehicles"
    : "Current Location Report for all vehicles";
  return [title, "", "*Trailer Report*", ...lines.map(([name, count]) => `${count}    ${name}`)].join("\n");
}

export default function MergedLocationCopy({ rows, assignedOnly }: { rows: LocationRow[]; assignedOnly: boolean }) {
  const { theme } = useTheme();
  const { label: lastSyncLabel } = useFleetSync();
  const text = useMemo(() => mergedLocationText(rows, assignedOnly), [rows, assignedOnly]);
  const [copyLabel, setCopyLabel] = useState("Copy");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyLabel("Copied!");
    } catch {
      setCopyLabel("Failed");
    }
    setTimeout(() => setCopyLabel("Copy"), 1800);
  };

  const bubbleClass = theme === "dark"
    ? "bg-[#056162] text-[#e9edef] border-[#0a5c52]"
    : "bg-[#dcf8c6] text-[#111b21] border-[#c3e3a1]";

  return <section className="panel" aria-label="Merged current location">
    <div className="panel-header flex justify-between items-center gap-3 flex-wrap">
      <div>
        <div className="panel-title">Merged current location</div>
        <div className="muted text-xs">Last sync {lastSyncLabel}</div>
      </div>
      <button 
        className="btn primary text-sm px-4 py-1.5 whitespace-nowrap" 
        type="button" 
        onClick={() => void copy()} 
        disabled={!rows.length}
      >
        {copyLabel}
      </button>
    </div>
    <div className="panel-body p-5">
      <div 
        className={`p-4 rounded-2xl shadow-sm text-[15px] leading-[1.45] font-medium whitespace-pre-wrap break-words max-h-[260px] overflow-auto border ${bubbleClass}`}
        style={{ fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" }}
      >
        {rows.length ? text : "No current locations in the saved copy."}
      </div>
    </div>
  </section>;
}
