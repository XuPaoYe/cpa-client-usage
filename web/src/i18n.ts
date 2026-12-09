import { messages } from "./messages";

type Locale = "zh-CN" | "en" | "ru";
const panelLanguageKey = "cli-proxy-language";
function supported(value: unknown): Locale | undefined {
  if (typeof value !== "string") return;
  const base = value.toLowerCase().split(/[-_]/)[0];
  if (base === "zh") return "zh-CN";
  if (base === "ru" || base === "en") return base;
}
function resolveLocale(): Locale {
  if (typeof window === "undefined") return "zh-CN";
  try {
    const raw = window.parent.localStorage.getItem(panelLanguageKey);
    if (raw) {
      const lang = supported(JSON.parse(raw)?.state?.language);
      if (lang) return lang;
    }
  } catch {
    /* Cross-origin embedding or storage disabled. */
  }
  return supported(navigator.language) ?? "zh-CN";
}
export const locale = resolveLocale();
export function t(source: keyof typeof messages, ...args: string[]): string {
  const text =
    locale === "zh-CN" ? source : messages[source][locale === "en" ? 0 : 1];
  return text.replace(/\{(\d+)\}/g, (_, i) => args[Number(i)] ?? "");
}
export function serverMessage(text: string): string {
  return Object.prototype.hasOwnProperty.call(messages, text)
    ? t(text as keyof typeof messages)
    : text;
}
// Calendar dates are already in the reporting time zone. Keep wire dates intact.
export function displayDay(day: string, short = false): string {
  if (locale === "zh-CN")
    return (short ? day.slice(5) : day).replaceAll("-", "/");
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    year: short ? undefined : "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(day + "T12:00:00Z"));
}
if (typeof document !== "undefined") {
  document.documentElement.lang = locale;
  document.title = t("用量统计") + " · CPAMC";
  // CPAMC changes its persisted language in the parent window. Reinitialize
  // the embedded UI, including module-level labels, when that setting changes.
  window.addEventListener("storage", (event) => {
    if (event.key === panelLanguageKey && resolveLocale() !== locale)
      window.location.reload();
  });
}
