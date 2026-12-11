import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  APIError,
  boot,
  dateInZone,
  daysBefore,
  downloadCSV,
  clearStatistics,
  fillMissingKeyNames,
  refreshKeyNames,
  initBridge,
  hasBridge,
  hasExitingPanelSession,
  isPanelExiting,
  panelSessionKey,
  number,
  query,
  request,
  type Dimension,
  type Filters,
  type Group,
  type Health,
  type Report,
} from "./api";
import "./theme.css";
import "./style.css";
import {
  NotificationContainer,
  type UsageNotification,
} from "./components/ui/NotificationContainer";
import { Select } from "./components/ui/Select";
import { DateRangePicker } from "./components/ui/DateRangePicker";
import {
  allTotalsMissing,
  usagePeriod,
  formatPercent,
  formatTokens,
  type TokenUnit,
} from "./format";
import { MetricCards } from "./MetricCards";
import { ProviderShare, UsageTrend } from "./UsageCharts";
import {
  ClientModels,
  UsageQuality,
  failureLabels,
  formatLatency,
} from "./UsageInsights";

const names: Record<Dimension, string> = {
  clients: "客户端 Key",
  providers: "提供商",
  models: "模型",
  accounts: "上游账号",
};

const usageTabs: { id: Dimension; label: string; short: string }[] = [
  { id: "clients", label: names.clients, short: "Key" },
  { id: "providers", label: names.providers, short: "提供商" },
  { id: "models", label: names.models, short: "模型" },
  { id: "accounts", label: names.accounts, short: "账号" },
];

function UsageTabs({
  view,
  onChange,
}: {
  view: Dimension;
  onChange: (view: Dimension) => void;
}) {
  const tabs = useRef<HTMLDivElement>(null);
  return (
    <div className="usage-tabs" role="tablist" aria-label="统计视图" ref={tabs}>
      {usageTabs.map(({ id, label, short }, index) => (
        <button
          type="button"
          key={id}
          role="tab"
          id={`usage-tab-${id}`}
          aria-label={label}
          aria-selected={view === id}
          aria-controls="usage-active-panel"
          tabIndex={view === id ? 0 : -1}
          onClick={() => onChange(id)}
          onKeyDown={(event) => {
            const last = usageTabs.length - 1;
            let next: number;
            switch (event.key) {
              case "ArrowLeft":
                next = index === 0 ? last : index - 1;
                break;
              case "ArrowRight":
                next = index === last ? 0 : index + 1;
                break;
              case "Home":
                next = 0;
                break;
              case "End":
                next = last;
                break;
              default:
                return;
            }
            event.preventDefault();
            onChange(usageTabs[next].id);
            tabs.current?.querySelectorAll("button")[next]?.focus();
          }}
        >
          <span className="usage-tab-short">{short}</span>
          <span className="usage-tab-long">{label}</span>
        </button>
      ))}
    </div>
  );
}

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    download: (
      <>
        <path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4" />
      </>
    ),
    key: (
      <>
        <circle cx="8" cy="8" r="4" />
        <path d="m11 11 9 9m-5-5 3-3m0 6 3-3" />
      </>
    ),
    account: (
      <>
        <circle cx="12" cy="8" r="3.5" />
        <path d="M5 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1" />
      </>
    ),
    chart: (
      <>
        <path d="M4 3v17h17M8 15v-4m5 4V7m5 8v-6" />
      </>
    ),
    records: <path d="M5 6h14M5 12h14M5 18h10" />,
    success: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="m8 12 3 3 5-6" />
      </>
    ),
    clock: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 7v5l3 2" />
      </>
    ),
    arrow: <path d="m9 5 7 7-7 7" />,
    trash: <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7" />,
    close: <path d="m6 6 12 12M6 18 18 6" />,
    edit: (
      <>
        <path d="m15 4 5 5L9 20H4v-5ZM13 6l5 5" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] || paths.chart}
    </svg>
  );
}
function Empty({
  title = "暂无用量记录",
  text = "安装启用插件后，通过 CPA 发起模型调用，记录会出现在这里。",
}: {
  title?: string;
  text?: string;
}) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon name="chart" size={26} />
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}
function keyLabel(name: string, masked: string | undefined) {
  return name === "未命名 Key" && masked ? masked : name;
}

function formatLocalTime(value: string, timeZone: string) {
  return new Date(value).toLocaleString("zh-CN", { timeZone, hour12: false });
}

const dimensionFilters = [
  ["client", "clients"],
  ["provider", "providers"],
  ["model", "models"],
  ["account", "accounts"],
] as const;

function DetailMetrics({
  title,
  items,
}: {
  title: string;
  items: [string, string][];
}) {
  return (
    <section>
      <h3>{title}</h3>
      <dl>
        {items.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function DimensionFilter({
  dimension,
  value,
  groups,
  onChange,
}: {
  dimension: Dimension;
  value: string;
  groups?: Group[];
  onChange: (value: string) => void;
}) {
  const options = (groups ?? []).map((group) => ({
    value: group.id,
    label:
      dimension === "clients" &&
      group.masked &&
      keyLabel(group.name, group.masked) !== group.masked
        ? group.name + " · " + group.masked
        : dimension === "clients"
          ? keyLabel(group.name, group.masked)
          : group.name,
  }));
  const label = options.find((option) => option.value === value)?.label;
  const [lastSelection, setLastSelection] = useState<{
    value: string;
    label: string;
  }>();
  // Date and kind filters can remove the selected item from the available choices.
  useEffect(() => {
    if (label !== undefined) setLastSelection({ value, label });
    else if (!value) setLastSelection(undefined);
  }, [value, label]);
  if (value && label === undefined) {
    options.unshift({
      value,
      label: lastSelection?.value === value ? lastSelection.label : value,
    });
  }
  return (
    <div className="filter-field">
      <span>{names[dimension]}</span>
      <Select
        ariaLabel={names[dimension]}
        value={value}
        onChange={onChange}
        options={[{ value: "", label: "全部" + names[dimension] }, ...options]}
      />
    </div>
  );
}

function App() {
  document.body.dataset.embedded = window.parent !== window ? "true" : "false";
  const timezone = boot.timezone || "Asia/Shanghai",
    today = dateInZone(new Date(), timezone);
  const [filters, setFilters] = useState<Filters>({
    start: daysBefore(today, 6),
    end: today,
    timezone,
    client: "",
    provider: "",
    model: "",
    account: "",
    status: "",
    failure_bucket: "",
    kind: "generate",
  });
  const [key, setKey] = useState(""),
    [connected, setConnected] = useState(false),
    [sessionMessage, setSessionMessage] = useState(""),
    [canRetrySession, setCanRetrySession] = useState(false),
    [sessionAttempt, setSessionAttempt] = useState(0);
  const [report, setReport] = useState<Report | null>(null),
    [reportQuery, setReportQuery] = useState(""),
    [health, setHealth] = useState<Health | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const [unit, setUnit] = useState<TokenUnit>("auto");
  const tokens = (n: number) => formatTokens(n, unit);
  const [view, setView] = useState<Dimension>("clients");
  const [search, setSearch] = useState(""),
    [refresh, setRefresh] = useState(0),
    [busy, setBusy] = useState(false);
  const [notifications, setNotifications] = useState<UsageNotification[]>([]);
  const nextNotice = useRef(0);
  const removeNotification = useCallback((id: string) => {
    setNotifications((current) => current.filter((notice) => notice.id !== id));
  }, []);
  function showSuccess(message: string) {
    const notice = { id: String(++nextNotice.current), message };
    setNotifications((current) => [...current, notice]);
  }
  const [expanded, setExpanded] = useState<string | null>(null);
  const [clearOpen, setClearOpen] = useState(false),
    [clearError, setClearError] = useState("");
  const clearDialog = useRef<HTMLDialogElement>(null);
  const dataRevision = useRef(0);
  const filterQuery = query(filters);
  const validDates = Boolean(
    filters.start && filters.end && filters.start <= filters.end,
  );
  const staleReport = Boolean(report && reportQuery !== filterQuery);
  const initialLoading = !report && (!connected || loading || !error);
  const logout = () => {
    dataRevision.current++;

    setCanRetrySession(false);
    setClearOpen(false);
    setSearch("");
    setFilters((current) => ({
      ...current,
      client: "",
      provider: "",
      model: "",
      account: "",
    }));

    setKey("");
    setConnected(false);
    setReport(null);
    setReportQuery("");
    setLoading(false);

    setHealth(null);
    setSessionMessage("请返回 CPA 登录后，从插件菜单重新打开用量统计");
    setExpanded(null);
    setNotifications([]);
    setError("");
  };
  useEffect(
    () =>
      initBridge(
        (ctx) => {
          if (ctx.theme) {
            document.documentElement.dataset.theme = ctx.theme;
          }
          setConnected(true);
        },
        logout,
        () => setRefresh((v) => v + 1),
      ),
    [],
  );
  useEffect(() => {
    let previous: string | null | undefined;
    let pending: AbortController | undefined;
    let retryTimer: ReturnType<typeof setTimeout>;
    const sync = () => {
      if (hasBridge()) return;
      const next = panelSessionKey();
      if (next === previous) return;
      if (!next && previous && hasExitingPanelSession(previous)) return;
      previous = next;
      clearTimeout(retryTimer);
      pending?.abort();
      logout();
      if (!next) {
        setSessionMessage(
          "当前 CPA 登录未保存或不可读取。请使用同源管理面板，并在 CPA 登录时勾选记住密码。",
        );
        return;
      }
      const controller = new AbortController();
      pending = controller;
      setSessionMessage("");
      async function verify(savedKey: string, attempt: number) {
        if (
          controller.signal.aborted ||
          hasBridge() ||
          panelSessionKey() !== savedKey
        )
          return;
        try {
          const value = await request<Health>(
            savedKey,
            "health",
            "GET",
            undefined,
            controller.signal,
          );
          if (controller.signal.aborted || hasBridge()) return;
          setKey(savedKey);
          setHealth(value);
          setConnected(true);
          setCanRetrySession(false);
          setSessionMessage("");
        } catch (error) {
          if (
            controller.signal.aborted ||
            hasBridge() ||
            panelSessionKey() !== savedKey
          )
            return;
          const transient =
            !(error instanceof APIError) ||
            error.status >= 500 ||
            error.status === 408;
          setCanRetrySession(
            transient || (error instanceof APIError && error.status === 429),
          );
          setSessionMessage(
            error instanceof Error ? error.message : "无法连接 CPA",
          );
          if (transient && attempt < 3) {
            retryTimer = setTimeout(
              () => void verify(savedKey, attempt + 1),
              2000 * 2 ** attempt,
            );
          }
        }
      }
      void verify(next, 0);
    };
    sync();
    window.addEventListener("storage", sync);
    const timer = setInterval(sync, 1000);
    return () => {
      pending?.abort();
      clearInterval(timer);
      clearTimeout(retryTimer);
      window.removeEventListener("storage", sync);
    };
  }, [sessionAttempt]);
  useEffect(() => {
    if (!connected) return;
    const savedKey = panelSessionKey();
    if (!savedKey) return;
    const controller = new AbortController();
    fillMissingKeyNames(savedKey, controller.signal).then(
      (changed) => {
        if (changed && !controller.signal.aborted)
          setRefresh((value) => value + 1);
      },
      () => {
        // Remarks are optional. The dashboard can still show its stored names
        // and masked keys, even if the optional import fails.
      },
    );
    return () => controller.abort();
  }, [connected, key]);
  useLayoutEffect(() => {
    try {
      if (window.parent !== window) {
        const root = window.parent.document.documentElement;
        const sync = () => {
          const value = root.getAttribute("data-theme") || "light";
          document.documentElement.dataset.theme = value;
          // The iframe is narrower than the host, so use the host viewport for shell spacing.
          const width = window.parent.innerWidth;
          document.documentElement.style.setProperty(
            "--shell-page-top",
            width <= 768
              ? `calc(${window.parent.getComputedStyle(root).getPropertyValue("--header-height").trim() || "74px"} + 16px)`
              : "70px",
          );
          document.documentElement.style.setProperty(
            "--shell-page-gutter",
            `${width <= 768 ? 16 : Math.min(48, Math.max(20, width * 0.03))}px`,
          );
        };
        sync();
        window.parent.addEventListener("resize", sync);
        const observer = new MutationObserver(sync);
        observer.observe(root, {
          attributes: true,
          attributeFilter: ["data-theme", "style"],
        });
        return () => {
          observer.disconnect();
          window.parent.removeEventListener("resize", sync);
        };
      }
    } catch {}
    const preference = matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      document.documentElement.dataset.theme = preference.matches ? "dark" : "white";
    };
    sync();
    preference.addEventListener("change", sync);
    return () => preference.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    if (clearOpen) clearDialog.current?.showModal();
    else clearDialog.current?.close();
  }, [clearOpen]);
  useEffect(() => {
    if (!connected) return;
    if (!validDates) {
      setError("请选择有效的日期范围");
      setLoading(false);
      return;
    }
    let active = true;
    const revision = dataRevision.current;
    const current = () => active && revision === dataRevision.current;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    request<Report>(
      key,
      "report?" + filterQuery,
      "GET",
      undefined,
      controller.signal,
    )
      .then((value) => {
        if (current()) {
          setReport(value);
          setReportQuery(filterQuery);
          setHealth(value.health);
        }
      })
      .catch((e) => {
        if (!current() || e.name === "AbortError") return;
        setError(e.message);
        if (e instanceof APIError && e.status === 401) logout();
      })
      .finally(() => {
        if (current()) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [connected, key, filterQuery, refresh, validDates]);
  function changeFilters(change: Partial<Filters>) {
    setFilters((current) => ({ ...current, ...change }));

  }
  function update(field: keyof Filters, value: string) {
    changeFilters({ [field]: value });
    setSearch("");
  }
  async function clearHistory() {
    setBusy(true);
    setClearError("");
    try {
      const result = await clearStatistics();
      dataRevision.current++;
      setReport(null);
      setReportQuery("");

      setExpanded(null);

      setClearOpen(false);
      showSuccess(`已清空 ${number(result.deleted_records)} 条用量记录`);
    } catch (error) {
      setClearError(
        error instanceof Error ? error.message : "清空失败，请稍后重试",
      );
      if (error instanceof APIError && error.status === 401) logout();
    } finally {
      setBusy(false);
      setRefresh((v) => v + 1);
    }
  }
  async function action(
    fn: () => Promise<unknown>,
    message: string,
    reload = true,
  ) {
    setBusy(true);
    setError("");
    try {
      await fn();
      showSuccess(message);
      if (reload) setRefresh((v) => v + 1);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError((e as Error).message);
      if (e instanceof APIError && e.status === 401) logout();
    } finally {
      setBusy(false);
    }
  }
  function preset(days: number) {
    const end = dateInZone(new Date(), filters.timezone);
    changeFilters({ start: daysBefore(end, days - 1), end });
  }
  const shownRange = new URLSearchParams(reportQuery);
  const totals = report?.totals,
    options = report?.options;
  const totalMissing = !!totals && allTotalsMissing(totals.calls, totals.total);
  const groups =
    [...(report?.[view] || [])]
          .filter((group) => view !== "clients" || group.calls > 0)
          .sort(
            (a, b) =>
              b.total - a.total ||
              b.calls - a.calls ||
              a.name.localeCompare(b.name),
          )
          .map((group, index) => ({ group, rank: index + 1 }))
          .filter(({ group }) =>
            (group.name + " " + (group.masked || ""))
              .toLowerCase()
              .includes(search.toLowerCase()),
          );
  function selectDimension(next: Dimension) {
    setView(next);
    setExpanded(null);
    setSearch("");
  }
  const narrowed = Boolean(
    filters.client ||
      filters.provider ||
      filters.model ||
      filters.account ||
      filters.status ||
      filters.failure_bucket ||
      filters.kind !== "generate",
  );
  const scope = dimensionFilters.flatMap(([field, dim]) => {
    if (!filters[field]) return [];
    const group = options?.[dim]?.find((item) => item.id === filters[field]);
    return [
      names[dim] + "：" + (group ? keyLabel(group.name, group.masked) : "已选"),
    ];
  });
  if (filters.status)
    scope.push(
      filters.failure_bucket
        ? failureLabels[filters.failure_bucket as keyof typeof failureLabels]
        : filters.status === "failed"
          ? "失败"
          : "成功",
    );
  // If the session is lost during navigation, skip the login card on the outgoing iframe.
  if (!connected && sessionMessage && !isPanelExiting())
    return (
      <main className="login-shell">
        <div className="login-card">
          <div className="brand-mark">
            <Icon name="chart" size={28} />
          </div>
          <h1>用量统计</h1>
          <p role="status">{sessionMessage}</p>
          {canRetrySession && (
            <button
              type="button"
              className="primary"
              onClick={() => setSessionAttempt((n) => n + 1)}
            >
              重新连接
            </button>
          )}
          <p className="fineprint">
            使用 CPA 官方登录，无需设置或输入插件密码。
          </p>
        </div>
      </main>
    );
  return (
    <main className="page">
      <header className="page-header">
        <h1>用量统计</h1>
        {narrowed && (
          <button
            type="button"
            className="clear"
            onClick={() =>
              changeFilters({
                client: "",
                provider: "",
                model: "",
                account: "",
                status: "",
                failure_bucket: "",
                kind: "generate",
              })
            }
          >
            清除筛选
          </button>
        )}
      </header>
      <section className="filters-panel" aria-label="统计筛选">
        <div className="date-row">
          <div className="periods" role="group" aria-label="快捷日期范围">
            {(
              [
                [1, "今天"],
                [7, "近 7 天"],
                [30, "近 30 天"],
              ] as const
            ).map(([days, label]) => (
              <button
                key={days}
                type="button"
                onClick={() => preset(days)}
                aria-pressed={
                  filters.end === today &&
                  filters.start === daysBefore(today, days - 1)
                }
              >
                {label}
              </button>
            ))}
          </div>
          <DateRangePicker
            value={{ start: filters.start, end: filters.end }}
            today={today}
            onChange={(range) => {
              changeFilters(range);
              setSearch("");
            }}
          />
        </div>
        <div className="dimension-filters">
          {dimensionFilters.map(([field, dim]) => (
            <DimensionFilter
              key={field}
              dimension={dim}
              value={filters[field]}
              groups={options?.[dim]}
              onChange={(value) => update(field, value)}
            />
          ))}
          <div className="filter-field">
            <span>记录结果</span>
            <Select
              ariaLabel="记录结果"
              value={filters.failure_bucket || filters.status}
              onChange={(value) => {
                const isFailureBucket = Object.hasOwn(failureLabels, value);
                changeFilters({
                  status: isFailureBucket ? "failed" : value,
                  failure_bucket: isFailureBucket ? value : "",
                });
                setSearch("");
              }}
              options={[
                { value: "", label: "全部结果" },
                { value: "success", label: "成功" },
                { value: "failed", label: "失败" },
                ...Object.entries(failureLabels).map(([value, label]) => ({
                  value,
                  label: "失败 · " + label,
                })),
              ]}
            />
          </div>
          <div className="filter-field">
            <span>记录类型</span>
            <Select
              ariaLabel="记录类型"
              value={filters.kind}
              onChange={(value) => update("kind", value)}
              options={[
                { value: "generate", label: "生成记录" },
                { value: "count", label: "非生成记录" },
                { value: "all", label: "全部类型" },
              ]}
            />
          </div>
        </div>
      </section>
      {error && (
        <div className="error-banner" role="alert">
          {error}
          {report ? "。当前显示上次统计结果。" : ""}
          <button onClick={() => setRefresh((v) => v + 1)}>重试</button>
        </div>
      )}
      {health && health.ingest_errors_since_start > 0 && (
        <div className="error-banner" role="alert">
          本次运行有 {health.ingest_errors_since_start}{" "}
          条记录未成功提交，当前统计可能不完整。请检查数据目录、磁盘空间与 CPA
          日志。
        </div>
      )}
      {health && (health.retention_errors_since_start ?? 0) > 0 && (
        <div className="error-banner" role="alert">
          历史清理未能完成，请检查数据目录、磁盘空间与 CPA 日志。
        </div>
      )}
      <div className="data-area">
        <div className="overview-heading">
          <div>
            <h2>用量概览</h2>
            <p className="section-caption">
              {filters.start} — {filters.end} ·{" "}
              {filters.kind === "generate"
                ? "生成记录"
                : filters.kind === "count"
                  ? "非生成记录"
                  : "全部类型"}
              {scope.length ? " · " + scope.join(" / ") : " · 全部对象"}
              {staleReport ? " · 显示上次结果" : ""}
            </p>
          </div>
          <div className="token-unit">
            <span id="token-unit-label">Token 单位</span>
            <Select
              ariaLabel="Token 显示单位"
              ariaLabelledBy="token-unit-label"
              value={unit}
              onChange={(value) => setUnit(value as TokenUnit)}
              options={[
                { value: "auto", label: "自动（M / 亿）" },
                { value: "million", label: "M（百万）" },
                { value: "yi", label: "亿（1 亿）" },
                { value: "full", label: "完整数值" },
              ]}
            />
          </div>
        </div>
        <MetricCards periodLabel={usagePeriod(shownRange.get("start"), shownRange.get("end"), today)} totals={totals} buckets={report?.trend ?? []} unit={unit} loading={initialLoading} busy={initialLoading || loading} />
        <div className="chart-row">
          <UsageTrend
            buckets={report?.trend ?? []}
            unit={unit}
            loading={initialLoading}
          />
          <ProviderShare
            groups={report?.providers ?? []}
            loading={initialLoading}
            total={totals?.total ?? 0}
            unknownTotal={totalMissing}
            unit={unit}
            selected={filters.provider}
            onSelect={(id) => update("provider", id)}
          />
        </div>
        <section className="panel details">
          <div className="rank-toolbar">
            <h2>用量排行 <span className="rank-count" aria-label={groups.length + " 项"}>{number(groups.length)}</span></h2>
            <UsageTabs view={view} onChange={selectDimension} />
            <div className="rank-mobile-view">
              <Select size="sm" ariaLabel="排行分类" value={view} options={usageTabs.map(t => ({value:t.id,label:t.label}))}
                onChange={(next) => selectDimension(next as Dimension)} />
            </div>
            <input className="rank-search" type="search" aria-label="在排行中查找" placeholder="搜索排行…" value={search} onChange={e=>setSearch(e.target.value)} />
          </div>
          <div
            className="details-body"
            id="usage-active-panel"
            role="tabpanel" aria-labelledby={`usage-tab-${view}`}
            aria-busy={initialLoading || loading}
          >
            {initialLoading ? (
              <div
                className="rank-skeletons"
                role="status"
                aria-label="正在加载统计"
              >
                {[0, 1, 2].map((row) => (
                  <div
                    key={row}
                    className="loading-skeleton"
                    aria-hidden="true"
                  />
                ))}
              </div>
            ) : (
              <>
                {groups.length ? (
                  <div
                    className="rank-list"
                    tabIndex={0}
                    aria-label={names[view] + "排行"}
                  >
                    <div className="rank-head">
                      <span>#</span>
                      <span>{names[view]}</span>
                      <span title="按已上报 Token 从高到低排列">总 Token ↓</span>
                      <span>记录数</span>
                      <span />
                    </div>
                    {groups.map(({ group: g, rank }) => {
                      const share = totals?.total
                        ? (g.total / totals.total) * 100
                        : 0;
                      const open = expanded === g.id;
                      const detailID = "usage-detail-" + rank;
                      const label =
                        view === "clients"
                          ? keyLabel(g.name, g.masked)
                          : g.name;
                      return (
                        <div className="rank-entry" key={g.id}>
                          <button
                            className="rank-row"
                            aria-expanded={open}
                            aria-controls={detailID}
                            onClick={() => setExpanded(open ? null : g.id)}
                          >
                            <span className="rank-index">
                              {String(rank).padStart(2, "0")}
                            </span>
                            <span className="rank-name">
                              <strong title={label}>{label}</strong>
                              {view === "clients" && label !== g.masked && (
                                <small className="mono">{g.masked}</small>
                              )}
                            </span>
                            <span className="rank-usage">
                              <strong
                                title={
                                  allTotalsMissing(g.calls, g.total)
                                    ? "未上报总量"
                                    : number(g.total) + " Token"
                                }
                              >
                                {allTotalsMissing(g.calls, g.total)
                                  ? "—"
                                  : tokens(g.total)}
                              </strong>
                              <small>
                                {allTotalsMissing(g.calls, g.total)
                                  ? "—"
                                  : formatPercent(g.total, totals?.total ?? 0)}
                              </small>
                              <span className="rank-bar" aria-hidden="true">
                                <i style={{ width: share + "%" }} />
                              </span>
                            </span>
                            <span className="rank-calls">
                              {number(g.calls)} 条
                            </span>
                            <span className="rank-chevron">
                              <Icon name="arrow" size={15} />
                            </span>
                          </button>
                          <div
                            className="rank-detail"
                            id={detailID}
                            hidden={!open}
                          >
                            <div className="detail-metrics">
                              <DetailMetrics
                                title="Token 明细"
                                items={[
                                  ["输入", tokens(g.input)],
                                  ["输出", tokens(g.output)],
                                  ["推理", tokens(g.reasoning)],
                                  [
                                    "缓存读取",
                                    g.uncertain_cache_read > 0
                                      ? "待核对"
                                      : tokens(g.cache_read),
                                  ],
                                  ["缓存创建", tokens(g.cache_write)],
                                ]}
                              />
                              <DetailMetrics
                                title="调用情况"
                                items={[
                                  ["失败记录", number(g.failures) + " 条"],
                                  [
                                    "平均耗时",
                                    g.avg_latency_ms != null
                                      ? formatLatency(g.avg_latency_ms)
                                      : "—",
                                  ],
                                  [
                                    "流式平均首字延迟",
                                    g.avg_ttft_ms == null
                                      ? "—"
                                      : formatLatency(g.avg_ttft_ms),
                                  ],
                                  [
                                    "最近记录",
                                    g.last_used
                                      ? formatLocalTime(
                                          g.last_used,
                                          filters.timezone,
                                        )
                                      : "—",
                                  ],
                                ]}
                              />
                            </div>
                            {view === "clients" && open && validDates && (
                              <ClientModels
                                managementKey={key}
                                search={query({ ...filters, client: g.id })}
                                refresh={refresh}
                                total={g.total}
                                unit={unit}
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <Empty
                    title={search ? "没有匹配的条目" : "当前筛选下暂无用量"}
                    text={
                      view === "clients"
                        ? "所选范围内没有匹配的用量记录，可调整日期或筛选条件。"
                        : "调整筛选条件或等待新的用量记录。"
                    }
                  />
                )}
              </>
            )}
          </div>
        </section>
        <UsageQuality
          key={dataRevision.current}
          managementKey={key}
          search={filterQuery}
          refresh={refresh}
          validDates={connected && validDates}
        />
        <details className="panel management">
          <summary>数据管理</summary>
          <div className="manage-actions">
            <button type="button" disabled={busy || loading || !report || staleReport || !validDates}
              title="按当前日期和筛选条件导出用量汇总" onClick={()=>action(()=>downloadCSV(key, filters),"统计已导出",false)}>
              <Icon name="download" size={15} />导出 CSV</button>
            <button type="button" disabled={busy || !connected} title="从 CPA 刷新客户端 Key 的备注"
              onClick={() => action(() => refreshKeyNames(key), "Key 备注已刷新")}>刷新 Key 备注</button>
            <button type="button" disabled={busy || !connected} title="从 CPA 刷新上游账号名称与对应关系"
              onClick={() => action(() => request(key, "accounts/sync", "POST"), "账号名称已刷新")}>刷新账号名称</button>
            <button
              type="button"
              className="clear-history"
              disabled={busy || loading || !connected}
              onClick={() => {
                setClearError("");
                setClearOpen(true);
              }}
            >
              <Icon name="trash" size={15} />
              <span>清空全部历史</span>
            </button>
          </div>
        </details>
      </div>
      <section className="reading-note" aria-labelledby="reading-note-title">
        <strong id="reading-note-title">统计口径</strong>
        <p>
          按用量记录统计，包含重试、账号切换与附加模型用量，不等同于客户端请求数。
          总 Token 以 CPA
          上报值为准，缓存和推理可能已计入输入或输出，请勿重复相加。
          按日期、客户端
          Key、提供商、模型及账号保存汇总。仅统计本插件启用后在当前 CPA
          成功入库的用量，不代表账号全部消耗或剩余额度。
        </p>
        {filters.kind !== "generate" && (
          <p>
            非生成记录按 CPA 上报收录，可能包含计数或凭证异常。CPA
            未上报的操作不会出现在这里。
          </p>
        )}
        {(health?.retention_days ?? 0) > 0 && (
          <p>
            保留今天和此前 {health?.retention_days}{" "}
            天的汇总，定期清理更早的统计。
          </p>
        )}
      </section>
      <NotificationContainer
        notifications={notifications}
        removeNotification={removeNotification}
      />
      <dialog
        ref={clearDialog}
        className="name-dialog"
        aria-labelledby="clear-history-title"
        onCancel={(e) => {
          if (busy) e.preventDefault();
          else setClearOpen(false);
        }}
      >
        <div className="panel-heading">
          <h2 id="clear-history-title">清空统计数据</h2>
          <button
            type="button"
            aria-label="关闭清空确认"
            disabled={busy}
            onClick={() => setClearOpen(false)}
          >
            <Icon name="close" />
          </button>
        </div>
        <p>
          将清空所有日期的用量汇总，包括当前筛选范围之外的数据。Key
          备注和配置会保留。
        </p>
        <p className="fineprint">此操作无法撤销，清空后从新的用量开始统计。</p>
        {clearError && (
          <p className="error-text" role="alert">
            {clearError}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => setClearOpen(false)}
          >
            取消
          </button>
          <button
            type="button"
            className="danger-button"
            disabled={busy}
            onClick={() => void clearHistory()}
          >
            {busy ? "正在清空…" : "清空全部统计"}
          </button>
        </div>
      </dialog>

    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
