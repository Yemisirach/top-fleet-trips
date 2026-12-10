"use client";

import { useState } from "react";
import SupervisorDailyReport from "@/components/reports/SupervisorDailyReport";
import SupervisorPaymentToday from "@/components/reports/SupervisorPaymentToday";
import WeeklyReport from "@/components/reports/WeeklyReport";
import YearlyReport from "@/components/reports/YearlyReport";

type Period = "daily" | "weekly" | "monthly" | "yearly" | "payment-today";

const TABS: { id: Period; label: string }[] = [
  { id: "daily", label: "Daily" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
  { id: "yearly", label: "Yearly" },
  { id: "payment-today", label: "Payment Request Today" },
];

export default function SupervisorReports({ supervisor, plates }: { supervisor?: string; plates?: string[] }) {
  const [period, setPeriod] = useState<Period>("daily");

  return (
    <section className="supervisor-reports">
      <div className="report-tabs">
        {TABS.map((item) => (
          <button key={item.id} type="button" className={`report-tab${period === item.id ? " active" : ""}`} onClick={() => setPeriod(item.id)}>
            {item.label}
          </button>
        ))}
      </div>
      {period === "daily" && <SupervisorDailyReport supervisor={supervisor} />}
      {period === "weekly" && <WeeklyReport plates={plates} />}
      {period === "monthly" && <YearlyReport supervisor={supervisor} plates={plates} period="month" />}
      {period === "yearly" && <YearlyReport supervisor={supervisor} plates={plates} period="year" />}
      {period === "payment-today" && <SupervisorPaymentToday plates={plates} />}
    </section>
  );
}
