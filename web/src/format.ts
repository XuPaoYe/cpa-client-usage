import { rangeDays } from "./components/ui/calendar";

export type TokenUnit = "auto" | "million" | "yi" | "full";

export function formatTokens(n: number, unit: TokenUnit = "auto"): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (unit === "full")
    return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(
      n,
    );
  let scale = 1,
    suffix = "";
  if (unit === "million") {
    scale = 1e6;
    suffix = " M";
  } else if (unit === "yi") {
    scale = 1e8;
    suffix = " 亿";
  } else if (n >= 1e8) {
    scale = 1e8;
    suffix = " 亿";
  } else if (n >= 1e6) {
    scale = 1e6;
    suffix = " M";
  } else if (n >= 1e3) {
    scale = 1e3;
    suffix = " K";
  }
  const value = n / scale;
  // Explicit units must not round a small nonzero usage to zero.
  const options: Intl.NumberFormatOptions =
    value > 0 && value < 0.01
      ? { maximumSignificantDigits: 3 }
      : { maximumFractionDigits: 2 };
  return new Intl.NumberFormat("zh-CN", options).format(value) + suffix;
}

export function formatPercent(part: number, total: number): string {
  if (total === 0) return "—";
  const percent = (part / total) * 100;
  if (part > 0 && percent < 0.1) return "<0.1%";
  if (part < total && percent > 99.9) return ">99.9%";
  return percent.toFixed(1) + "%";
}

// CPA uses zero for a missing total. An empty group still has a known sum of zero.
export function allTotalsMissing(calls: number, total: number): boolean {
  return calls > 0 && total === 0;
}

export function usagePeriod(start: string | null, end: string | null, today: string): string {
  if (!start || !end) return "";
  if (end === today) {
    if (start === end) return "今日累计";
    const days = rangeDays(start, end);
    if (days === 7 || days === 30) return `近 ${days} 天累计`;
  }
  const [y, m, d] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const first = (y !== ey ? y + "年" : "") + m + "月" + d + "日";
  if (start === end) return first + "累计";
  const last = (y !== ey ? ey + "年" : "") + (m !== em || y !== ey ? em + "月" : "") + ed + "日";
  return first + "至" + last + "累计";
}
