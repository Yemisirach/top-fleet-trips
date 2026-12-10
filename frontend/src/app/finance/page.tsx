"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Menu, Moon, RefreshCw, Sun } from "lucide-react";
import { useTheme } from "@/hooks/useTheme";
import Sidebar, { type SidebarView } from "@/components/layout/Sidebar";
import BackButton from "@/components/navigation/BackButton";
import FinanceSummaryPanel from "@/components/reports/FinanceSummaryPanel";
import { sessionIsActive } from "@/lib/api";
import { SyncButton } from "@/components/layout/LastSync";
import HeaderActions from "@/components/layout/HeaderActions";

export default function FinancePage() {
  const { theme, toggle } = useTheme();
  const router = useRouter();
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    void sessionIsActive().then((active) => { if (!active) router.push("/login"); });
  }, [router]);

  return (
    <div className="app-shell">
      <div className={`overlay${mobileSidebarOpen ? " open" : ""}`} onClick={() => setMobileSidebarOpen(false)}></div>
      <Sidebar
        currentView={"finance" as SidebarView}
        onViewChange={(view) => {
          router.push(view === "overview" ? "/" : view === "reports" ? "/reports" : view === "payments" ? "/payments" : view === "finance" ? "/finance" : view === "map" ? "/map" : `/?view=${view}`);
        }}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
      />
      <div className="app-main" style={{ display: "flex", flexDirection: "column", height: "100vh", overflowY: "hidden" }}>
        <header className="fleet-topbar page-head">
          <button className="btn md-hidden" onClick={() => setMobileSidebarOpen(true)} aria-label="Open menu">
            <Menu size={18} />
          </button>
          <div className="page-head-title">
            <div style={{ fontWeight: 900, fontSize: 20 }}>Finance Summary</div>
            <div style={{ color: "var(--muted)", fontSize: 13 }}>Receivable is counted once, on the latest trip</div>
          </div>
          <HeaderActions>
            <BackButton />
            <SyncButton />
            <button className="btn" onClick={() => setRefreshKey((value) => value + 1)}><RefreshCw size={16} /> Refresh</button>
            <button className="btn" onClick={toggle}>
              {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
              {theme === "dark" ? "Light" : "Dark"}
            </button>
          </HeaderActions>
        </header>
        <div style={{ overflowY: "auto", padding: 24 }}>
          <FinanceSummaryPanel key={refreshKey} />
        </div>
      </div>
    </div>
  );
}
