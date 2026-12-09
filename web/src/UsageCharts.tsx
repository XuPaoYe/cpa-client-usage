import { t, locale, displayDay } from "./i18n";
import { useId, useRef, useState } from "react";
import { number, type Bucket, type Group } from "./api";
import {
  allTotalsMissing,
  formatPercent,
  formatTokens,
  type TokenUnit,
} from "./format";

const providerNames: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  openai: "OpenAI",
  antigravity: "Antigravity",
};

export function UsageTrend({
  buckets,
  unit,
  loading,
}: {
  loading: boolean;
  buckets: Bucket[];
  unit: TokenUnit;
}) {
  const heading = useId();
  const chart = useRef<HTMLDivElement>(null);
  const [metric, setMetric] = useState<"Total" | "Calls" | "Failed">("Total");
  const [activeDate, setActiveDate] = useState<string | null>(null);
  const peak = buckets.reduce(
    (best, bucket, i) =>
      bucket[metric] >= (buckets[best]?.[metric] ?? 0) ? i : best,
    0,
  );
  const activeIndex = buckets.findIndex((bucket) => bucket.at === activeDate);
  const index = activeIndex >= 0 ? activeIndex : peak;
  const selected = buckets[index];
  const selectedTotalMissing =
    selected &&
    metric === "Total" &&
    allTotalsMissing(selected.Calls, selected.Total);
  const peakValue = buckets[peak]?.[metric] ?? 0;
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, peakValue / 4)));
  const step = Math.ceil(peakValue / (4 * magnitude)) * magnitude || 1;
  const max = step * 4;
  const hourly = Boolean(selected?.at.includes("T"));
  const format =
    metric === "Total" ? (value: number) => formatTokens(value, unit) : number;
  const shortDate = (bucket: Bucket) =>
    hourly ? bucket.at.slice(11, 16) : displayDay(bucket.at, true);
  const fullDate = (bucket: Bucket) =>
    locale === "zh-CN"
      ? bucket.at.replace("T", " ")
      : displayDay(bucket.at.slice(0, 10)) +
        (hourly ? " " + bucket.at.slice(11, 16) : "");
  const tickIndices = Array.from(
    new Set(
      Array.from({ length: Math.min(5, buckets.length) }, (_, i) =>
        Math.round(
          (i * (buckets.length - 1)) /
            Math.max(1, Math.min(4, buckets.length - 1)),
        ),
      ),
    ),
  );

  return (
    <section
      className="panel trend-panel"
      data-metric={metric}
      aria-labelledby={heading}
    >
      <div className="panel-heading">
        <h2 id={heading}>{t("用量趋势")}</h2>
        <div
          className="periods chart-mode"
          role="group"
          aria-label={t("趋势指标")}
        >
          {(
            [
              ["Total", t("Token")],
              ["Calls", t("记录")],
              ["Failed", t("失败")],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={metric === id}
              onClick={() => {
                setMetric(id);
                setActiveDate(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {loading ? (
        <>
          <div className="trend-readout" aria-hidden="true">
            <span className="loading-skeleton" />
          </div>
          <div className="trend-chart" aria-hidden="true">
            <span className="loading-skeleton" />
          </div>
        </>
      ) : selected ? (
        <>
          <div className="trend-readout">
            <strong
              title={
                selectedTotalMissing
                  ? t("未上报总量")
                  : number(selected[metric])
              }
            >
              {selectedTotalMissing ? "—" : format(selected[metric])}{" "}
              <small>{metric === "Total" ? t("Token") : t("条")}</small>
            </strong>
            <span>
              {activeIndex < 0 && peakValue > 0 ? t("峰值 · ") : ""}
              {fullDate(selected)}
            </span>
          </div>
          <div
            className="trend-chart"
            aria-label={hourly ? t("每小时用量") : t("每日用量")}
          >
            <div className="trend-axis" aria-hidden="true">
              {[4, 3, 2, 1, 0].map((tick) => {
                const label = format(step * tick);
                return (
                  <span key={tick} title={label}>
                    {label}
                  </span>
                );
              })}
            </div>
            <div
              className="trend-plot"
              ref={chart}
              onMouseLeave={() => setActiveDate(null)}
            >
              <div className="trend-grid" aria-hidden="true">
                {[4, 3, 2, 1, 0].map((tick) => (
                  <i key={tick} />
                ))}
              </div>
              <div className="trend-columns">
                {buckets.map((bucket, i) => (
                  <button
                    type="button"
                    className={
                      i === index && (activeIndex >= 0 || peakValue > 0)
                        ? "trend-cell selected"
                        : "trend-cell"
                    }
                    key={bucket.at}
                    tabIndex={i === index ? 0 : -1}
                    aria-label={t(
                      "{0}，{1}，{2} 条记录，{3} 条失败",
                      fullDate(bucket),
                      allTotalsMissing(bucket.Calls, bucket.Total)
                        ? t("未上报总量")
                        : number(bucket.Total) + t(" Token"),
                      number(bucket.Calls),
                      number(bucket.Failed),
                    )}
                    onMouseEnter={() => setActiveDate(bucket.at)}
                    onFocus={() => setActiveDate(bucket.at)}
                    onBlur={() => setActiveDate(null)}
                    onClick={() => setActiveDate(bucket.at)}
                    onKeyDown={(event) => {
                      if (
                        event.key !== "ArrowLeft" &&
                        event.key !== "ArrowRight"
                      )
                        return;
                      event.preventDefault();
                      const next = i + (event.key === "ArrowLeft" ? -1 : 1);
                      chart.current?.querySelectorAll("button")[next]?.focus();
                    }}
                  >
                    <span
                      style={{ height: `${(bucket[metric] / max) * 100}%` }}
                    />
                  </button>
                ))}
              </div>
            </div>
            <div className="trend-dates" aria-hidden="true">
              {tickIndices.map((i) => (
                <span
                  key={i}
                  style={{
                    left: `clamp(17px, ${((i + 0.5) / buckets.length) * 100}%, calc(100% - 17px))`,
                  }}
                >
                  {shortDate(buckets[i])}
                </span>
              ))}
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="trend-readout" aria-hidden="true" />
          <div className="trend-chart">
            <div className="chart-placeholder">{t("暂无趋势数据")}</div>
          </div>
        </>
      )}
    </section>
  );
}

const ringColors = [
  "#739ee2",
  "#a896de",
  "#58ad9b",
  "#d9a665",
  "#cd8ba3",
  "#7499a9",
];
const namedColors: Record<string, string> = {
  codex: ringColors[0],
  gemini: ringColors[1],
  claude: ringColors[3],
};

export function ProviderShare({
  groups,
  total,
  unknownTotal,
  unit,
  selected,
  onSelect,
  loading,
}: {
  loading: boolean;
  groups: Group[];
  total: number;
  unknownTotal: boolean;
  unit: TokenUnit;
  selected: string;
  onSelect: (id: string) => void;
}) {
  const heading = useId();
  let offset = 0;
  const entries = [...groups]
    .sort((a, b) => b.total - a.total || b.calls - a.calls)
    .map((group, i) => ({
      group,
      color: namedColors[group.id] ?? ringColors[(i + 2) % ringColors.length],
      share: total ? (group.total / total) * 100 : 0,
    }));
  const slices = entries
    .filter(({ share }) => share > 0)
    .map(({ color, share }) => {
      const start = offset;
      offset += share;
      return `${color} ${start}% ${Math.min(offset, 100)}%`;
    });

  return (
    <section className="panel provider-panel" aria-labelledby={heading}>
      <div className="panel-heading">
        <h2 id={heading}>{t("提供商占比")}</h2>
        <span className="chart-caption">{t("按总 Token")}</span>
      </div>
      <div
        className="share-ring"
        aria-hidden={loading || undefined}
        style={
          slices.length
            ? { background: `conic-gradient(${slices.join(",")})` }
            : undefined
        }
      >
        {loading ? (
          <div />
        ) : (
          <div>
            <strong title={unknownTotal ? t("未上报总量") : number(total)}>
              {unknownTotal ? "—" : formatTokens(total, unit)}
            </strong>
            <span>{t("总 Token")}</span>
          </div>
        )}
      </div>
      {loading ? (
        <div className="loading-skeleton share-skeleton" aria-hidden="true" />
      ) : entries.length ? (
        <div className="share-list">
          {entries.map(({ group, color }) => (
            <button
              aria-pressed={selected === group.id}
              className="share-entry"
              key={group.id}
              onClick={() => onSelect(selected === group.id ? "" : group.id)}
            >
              <i style={{ background: color }} />
              <span className="share-name" title={group.name}>
                {providerNames[group.id] ?? group.name}
              </span>
              <strong
                title={
                  allTotalsMissing(group.calls, group.total)
                    ? t("未上报总量")
                    : number(group.total)
                }
              >
                {allTotalsMissing(group.calls, group.total)
                  ? "—"
                  : formatTokens(group.total, unit)}
              </strong>
              <span className="share-percent">
                {allTotalsMissing(group.calls, group.total)
                  ? "—"
                  : formatPercent(group.total, total)}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="share-empty">{t("暂无提供商用量")}</p>
      )}
    </section>
  );
}
