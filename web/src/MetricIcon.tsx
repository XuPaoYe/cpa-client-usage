import type { ReactNode } from "react";
type Glyph = "trend" | "ring" | "rank" | "pulse" | "rows" | "clock";
export function MetricIcon({ kind }: { kind: Glyph }) {
  const paths: Record<Glyph, ReactNode> = {
    trend: <><path d="M3 17.5 9.3 11l4.1 3.4L21 6"/><path d="M15.5 6H21v5.5"/></>,
    rows: <><path d="M4 17.5V12m5.4 5.5V7m5.3 10.5v-8M20 17.5V4.5"/></>,
    ring: <><path d="M11 3.5a8.6 8.6 0 1 0 9.5 9.5H11z"/><path d="M14 3.4V10h6.6A8.5 8.5 0 0 0 14 3.4Z"/></>,
    rank: <><path d="M4 18h3.5v-5H4zm6.3 0h3.5V6h-3.5zm6.2 0H20v-9h-3.5z"/></>,
    pulse: <><path d="M2.5 12h4.7l2-5.5 4.1 12 2.5-7H21"/></>,
    clock: <><circle cx="12" cy="12" r="8.5"/><path d="M12 6.8v5.4l3.4 2"/></>,
  };
  return <svg className="metric-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[kind]}</svg>;
}
