"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreVertical } from "lucide-react";

export default function HeaderActions({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  return (
    <div ref={root} className="page-head-actions">
      <div className="page-head-actions-desktop">{children}</div>
      <div className="page-head-actions-mobile">
        <button
          type="button"
          className="btn"
          aria-label="Actions"
          aria-expanded={open}
          onClick={(event) => {
            event.stopPropagation();
            setOpen((value) => !value);
          }}
        >
          <MoreVertical size={18} />
        </button>
        {open && (
          <div className="page-head-actions-menu" onClick={() => setOpen(false)}>
            {children}
          </div>
        )}
      </div>
    </div>
  );
}
