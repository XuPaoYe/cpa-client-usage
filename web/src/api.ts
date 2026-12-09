import { t, locale, serverMessage } from "./i18n";
import { readSavedPanelLogin } from "./panelSession";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export type Totals = {
  calls: number;
  failures: number;
  input: number;
  output: number;
  reasoning: number;
  cache_read: number;
  cache_write: number;
  total: number;
  missing_usage: number;
  incomplete_usage: number;
  uncertain_cache_read: number;
  avg_latency_ms: number | null;
  avg_ttft_ms: number | null;
};
export type Group = Totals & {
  id: string;
  name: string;
  masked?: string;
  native: boolean;
  configured: boolean;
  last_used?: string;
};
export type Dimension = "clients" | "providers" | "models" | "accounts";
export type Bucket = {
  at: string;
  Calls: number;
  Failed: number;
  Input: number;
  Output: number;
  Reasoning: number;
  CacheRead: number;
  CacheWrite: number;
  Total: number;
};
export type Report = {
  totals: Totals;
  trend: Bucket[];
  clients: Group[];
  providers: Group[];
  models: Group[];
  accounts: Group[];
  options: Record<Dimension, Group[]>;
  health: Health;
  timezone: string;
};
export type Health = {
  version: string;
  ingest_errors_since_start: number;
  committed_since_start: number;
  duplicates_since_start: number;
  opened_at: string;
  timezone?: string;
  retention_days?: number;
  retention_errors_since_start?: number;
};
export type UsageEvent = Totals & {
  day: string;
  client: string;
  masked: string;
  provider: string;
  model: string;
  account: string;
};
export type EventPage = {
  items: UsageEvent[];
  total: number;
  offset: number;
  limit: number;
};
export type Filters = {
  start: string;
  end: string;
  timezone: string;
  client: string;
  provider: string;
  model: string;
  account: string;
  status: string;
  failure_bucket: string;
  kind: string;
};
export type Boot = { api: string; timezone: string; version: string };
declare global {
  interface Window {
    __CPA_USAGE__: Boot;
  }
}
export const boot = window.__CPA_USAGE__;
export function isPanelExiting(): boolean {
  return !!window.frameElement?.closest(".page-transition__layer--exit[inert]");
}

// Require the usage route for requests. The exit check only compares the saved login.
function panelSession(requireUsageRoute = true) {
  try {
    if (
      window.parent === window ||
      window.parent.location.origin !== location.origin
    )
      return null;
    if (
      requireUsageRoute &&
      !/^#\/plugin-pages\/client-usage\/\d+(?:[?]|$)/.test(
        window.parent.location.hash,
      )
    )
      return null;
    const api = new URL(boot.api, location.href);
    if (api.origin !== location.origin) return null;
    const base =
      api.origin +
      api.pathname.replace(/\/v0\/management\/plugins\/client-usage$/, "");
    return readSavedPanelLogin(
      window.parent.localStorage,
      window.parent.location.host,
      base,
    );
  } catch {
    return null;
  }
}
export function panelSessionKey(): string | null {
  return panelSession()?.key ?? null;
}

export function hasExitingPanelSession(key: string): boolean {
  return isPanelExiting() && panelSession(false)?.key === key;
}

function requirePanelSession(key: string) {
  const session = panelSession();
  if (!key || !session || session.key !== key) {
    // The host changes routes while the outgoing iframe is still visible.
    if (key && hasExitingPanelSession(key))
      throw new DOMException(t("已离开用量统计页面"), "AbortError");
    throw new APIError(
      t("请返回 CPA 登录；同源自动连接需要在 CPA 登录时勾选记住密码"),
      401,
    );
  }
  return session;
}
export class APIError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

type BridgeReply = {
  channel: "cpa-client-usage";
  version: 1;
  id: string;
  ok: boolean;
  body?: unknown;
  status?: number;
  error?: string;
};
let bridge = false;
let serial = 0;
const waiting = new Map<
  string,
  {
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
    cleanup: () => void;
  }
>();
const parentOrigin = (() => {
  try {
    return new URL(document.referrer).origin;
  } catch {
    return location.origin;
  }
})();
export function resetBridge() {
  bridge = false;
  for (const p of waiting.values()) {
    p.cleanup();
    p.reject(new Error(t("面板连接已改变")));
  }
  waiting.clear();
}
export function initBridge(
  onContext: (v: { theme?: string; language?: string }) => void,
  onLogout: () => void,
  onRefresh: () => void,
) {
  const listener = (e: MessageEvent) => {
    if (
      window.parent === window ||
      e.source !== window.parent ||
      e.origin !== parentOrigin
    )
      return;
    const v = e.data;
    if (!v || v.channel !== "cpa-client-usage" || v.version !== 1) return;
    if (v.type === "context") {
      bridge = true;
      onContext(v);
      return;
    }
    if (v.type === "refresh" && bridge) {
      onRefresh();
      return;
    }
    if (v.type === "disconnect") {
      resetBridge();
      onLogout();
      return;
    }
    const msg = v as BridgeReply,
      p = waiting.get(msg.id);
    if (!p) return;
    waiting.delete(msg.id);
    p.cleanup();
    if (msg.ok) p.resolve(msg.body);
    else
      p.reject(
        new APIError(
          serverMessage(msg.error || t("面板请求失败")),
          msg.status || 500,
        ),
      );
  };
  window.addEventListener("message", listener);
  if (window.parent !== window)
    window.parent.postMessage(
      { channel: "cpa-client-usage", version: 1, type: "hello" },
      parentOrigin,
    );
  return () => {
    window.removeEventListener("message", listener);
    resetBridge();
  };
}
export function hasBridge() {
  return bridge;
}
export function bridgeRequest<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const id = String(++serial);
  return new Promise((resolve, reject) => {
    const cancel = () => {
      waiting.delete(id);
      cleanup();
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      waiting.delete(id);
      cleanup();
      reject(new Error(t("面板请求超时，请刷新页面")));
    }, 15000);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    waiting.set(id, { resolve: (v) => resolve(v as T), reject, cleanup });
    window.parent.postMessage(
      {
        channel: "cpa-client-usage",
        version: 1,
        type: "request",
        id,
        path,
        method,
        body,
      },
      parentOrigin,
    );
  });
}
export async function request<T>(
  key: string,
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  // The old optional panel adapter has no permission for the new reset route.
  if (bridge && path !== "data/clear")
    return bridgeRequest<T>(path, method, body, signal);
  return directRequest<T>(key, path, method, body, signal);
}

async function directRequest<T>(
  key: string,
  path: string,
  method: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  requirePanelSession(key);
  const response = await fetch(boot.api + "/" + path, {
    method,
    signal,
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "omit",
    cache: "no-store",
  });
  if (!response.ok) {
    let error = t("查询失败，请稍后重试");
    try {
      error = serverMessage((await response.json()).error || error);
    } catch {}
    if (response.status === 401) error = t("管理密钥无效或登录已失效");
    throw new APIError(error, response.status);
  }
  const value = (await response.json()) as T;
  requirePanelSession(key);
  return value;
}
export function query(f: Filters) {
  return new URLSearchParams(
    Object.entries(f).filter(([, v]) => v !== ""),
  ).toString();
}
export function number(n: number) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n);
}
export function compact(n: number) {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return number(n);
}
export function dateInZone(date: Date, timezone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
export function daysBefore(day: string, n: number) {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

// CPAMC stores the remarks for each API connection in its browser storage.
function decodePanelNames(raw: string): unknown {
  if (!raw.startsWith("enc::v2::")) {
    if (raw.startsWith("enc::")) return {};
    return JSON.parse(raw);
  }
  const salt = new TextEncoder().encode(
      "cli-proxy-api-webui::secure-storage|" + location.host,
    ),
    bytes = Uint8Array.from(atob(raw.slice(9)), (c) => c.charCodeAt(0));
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= salt[i % salt.length];
  return JSON.parse(new TextDecoder().decode(bytes));
}
export async function syncKeys(key: string) {
  if (bridge) return bridgeRequest("keys/sync", "POST", { from_panel: true });
  return syncPanelKeys(key, false);
}

export async function fillMissingKeyNames(key: string, signal: AbortSignal) {
  return syncPanelKeys(key, true, signal);
}

async function syncPanelKeys(
  key: string,
  fillOnly: boolean,
  signal?: AbortSignal,
) {
  // CPAMC fingerprints the exact connection spelling used at login.
  const { apiBase } = requirePanelSession(key);
  let names: Record<string, string> = {};
  try {
    const saved = window.parent.localStorage.getItem(
      "api-key-names:v1:" + apiBase,
    );
    if (saved) {
      const value = decodePanelNames(saved);
      if (value && typeof value === "object" && !Array.isArray(value))
        names = value as Record<string, string>;
    }
  } catch {}
  if (fillOnly && !Object.keys(names).length) return false;
  const response = await fetch(
    apiBase + "/v8/management/config/access/api-keys",
    {
      headers: { Authorization: "Bearer " + key },
      cache: "no-store",
      credentials: "omit",
      signal,
    },
  );
  if (!response.ok)
    throw new APIError(
      t("无法读取 v8 客户端 Key 配置，请核对 CPA 版本"),
      response.status,
    );
  const raw: unknown = await response.json();
  if (!Array.isArray(raw) || !raw.every((v) => typeof v === "string"))
    throw new Error(t("客户端 Key 配置格式不受支持"));
  const keys = raw.map((value) => {
    const hash = bytesToHex(
      sha256(
        new TextEncoder().encode(
          JSON.stringify(["api-key-name", apiBase, value]),
        ),
      ),
    );
    return {
      key: value,
      name: typeof names[hash] === "string" ? names[hash] : "",
    };
  });
  const selected = fillOnly ? keys.filter((entry) => entry.name.trim()) : keys;
  if (fillOnly && !selected.length) return false;
  const result = await directRequest<{ changed?: boolean }>(
    key,
    fillOnly ? "keys/names/fill" : "keys/sync",
    "POST",
    { keys: selected },
    signal,
  );
  return result.changed === true;
}

export async function downloadCSV(key: string, filters: Filters) {
  let blob: Blob;
  if (bridge) {
    const csv = await bridgeRequest<string>("export?" + query(filters));
    blob = new Blob(["\uFEFF", csv.replace(/^\uFEFF/, "")], {
      type: "text/csv;charset=utf-8",
    });
  } else {
    requirePanelSession(key);
    const res = await fetch(boot.api + "/export?" + query(filters), {
      headers: { Authorization: "Bearer " + key },
      cache: "no-store",
      credentials: "omit",
    });
    if (!res.ok) {
      let message = t("导出失败");
      try {
        message = serverMessage((await res.json()).error || message);
      } catch {}
      throw new APIError(message, res.status);
    }
    blob = await res.blob();
    requirePanelSession(key);
  }
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = "client-usage-" + filters.start + "_" + filters.end + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Keep the destructive action on the documented, authenticated same-origin path.
// Older optional panel bridges did not allow this newly added operation.
export async function clearStatistics(): Promise<{ deleted_records: number }> {
  const key = panelSessionKey();
  if (!key)
    throw new APIError(t("清空统计需要官方同源面板中可读取的已保存登录"), 403);
  return request(key, "data/clear", "POST", { confirm: "clear-history" });
}
