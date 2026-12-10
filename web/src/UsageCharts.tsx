import { Select } from "./components/ui/Select";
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
    hourly ? bucket.at.slice(11, 16) : bucket.at.slice(5).replace("-", "/");
  const fullDate = (bucket: Bucket) => bucket.at.replace("T", " ");
  const ticks = buckets.length <= 7 ? buckets.length : 5;
  const tickIndices = Array.from({ length: ticks }, (_, i) => Math.round(i * (buckets.length - 1) / Math.max(1, ticks - 1)));
  // A missing total is a gap, not a zero. Bar tops and curve use the same domain.
  const runs: { x: number; y: number }[][] = [];
  let run: { x: number; y: number }[] = [];
  buckets.forEach((bucket, i) => {
    if (metric === "Total" && allTotalsMissing(bucket.Calls, bucket.Total)) {
      if (run.length) runs.push(run);
      run = []; return;
    }
    run.push({ x: (i + 0.5) / buckets.length * 1000, y: 100 - bucket[metric] / max * 100 });
  });
  if (run.length) runs.push(run);
  const curves = runs.map(points => {
    const first = points[0], last = points[points.length-1];
    const line = points.reduce((path, p, i) => {
      if (!i) return "M" + p.x + " " + p.y;
      const prev = points[i-1], mid = (prev.x + p.x) / 2;
      return path + " C" + mid + " " + prev.y + " " + mid + " " + p.y + " " + p.x + " " + p.y;
    }, "");
    return {line, area:line + " L" + last.x + " 100 L" + first.x + " 100 Z"};
  });

  return (
    <section
      className="panel trend-panel"
      data-metric={metric}
      aria-labelledby={heading}
    >
      <div className="panel-heading">
        <h2 id={heading}>用量趋势</h2>
        <div className="periods chart-mode" role="group" aria-label="趋势指标">
          {(
            [
              ["Total", "Token"],
              ["Calls", "记录"],
              ["Failed", "失败"],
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
                selectedTotalMissing ? "未上报总量" : number(selected[metric])
              }
            >
              {selectedTotalMissing ? "—" : format(selected[metric])}{" "}
              <small>{metric === "Total" ? "Token" : "条"}</small>
            </strong>
            <span>
              {index === peak && peakValue > 0 ? "峰值" : "当前"} · {fullDate(selected)}：<b>{selectedTotalMissing ? "—" : format(selected[metric])}</b>
            </span>
          </div>
          <div
            className="trend-chart"
            aria-label={hourly ? "每小时用量" : "每日用量"}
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
              <svg className="trend-overlay" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
                <defs><linearGradient id={heading+"-area"} x1="0" x2="0" y1="0" y2="1"><stop stopColor="currentColor" stopOpacity=".25"/><stop offset="1" stopColor="currentColor" stopOpacity=".015"/></linearGradient></defs>
                {curves.map(({line,area}, i)=><g key={i}><path d={area} fill={`url(#${heading}-area)`}/><path className="trend-line" d={line} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke"/></g>)}
              </svg>
              <div className="trend-columns" data-dense={buckets.length > 31}>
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
                    aria-label={`${fullDate(bucket)}，${allTotalsMissing(bucket.Calls, bucket.Total) ? "未上报总量" : number(bucket.Total) + " Token"}，${number(bucket.Calls)} 条记录，${number(bucket.Failed)} 条失败`}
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
                      data-known={metric !== "Total" || !allTotalsMissing(bucket.Calls,bucket.Total)} style={{ height: `${(bucket[metric] / max) * 100}%` }}
                    />
                  </button>
                ))}
              </div>
            </div>
            <div className="trend-dates" aria-hidden="true">
              {tickIndices.map((i) => (
                <span
                  key={i}
                  className={i === index ? "active-date" : undefined}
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
            <div className="chart-placeholder">暂无趋势数据</div>
          </div>
        </>
      )}
    </section>
  );
}

const ringColors = [
  "#388cf8",
  "#9678e9",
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
  const [measure,setMeasure]=useState<"total"|"calls">("total");
  const byTokens=measure==="total", sum=byTokens?total:groups.reduce((n,g)=>n+g.calls,0);
  const display=(n:number)=>byTokens?formatTokens(n,unit):number(n);
  let offset=0;
  const entries=[...groups].sort((a,b)=>b[measure]-a[measure]||a.id.localeCompare(b.id)).map((group,i)=>{
    const color=namedColors[group.id]??ringColors[(i+2)%ringColors.length], share=sum?group[measure]/sum*100:0;
    const start=offset; offset+=share; return {group,color,share,start};
  });
  return (
    <section className="panel provider-panel" aria-labelledby={heading}>
      <div className="panel-heading">
        <h2 id={heading}>提供商占比</h2>
        <Select ariaLabel="提供商占比指标" size="sm" fullWidth={false} value={measure} options={[{value:"total",label:"按总 Token"},{value:"calls",label:"按记录数"}]} onChange={v=>setMeasure(v==="calls"?"calls":"total")}/>
      </div>
      <div className="donut-stage">
        <div className="provider-donut">
          <svg viewBox="0 0 180 180" aria-hidden="true">
            <defs>{entries.map(({color},i)=><linearGradient id={heading+"-slice"+i} key={i} x1="0" x2="1" y1="1" y2="0"><stop stopColor={color}/><stop offset="1" stopColor={color==="#388cf8"?"#6166ec":color}/></linearGradient>)}</defs>
            <circle cx="90" cy="90" r="84" className="donut-orbit"/>
            <circle cx="90" cy="90" r="69" className="donut-track"/>
            {entries.map(({group,share,start},i)=> share>0 && <circle className="donut-arc" key={group.id} cx="90" cy="90" r="69" pathLength="100" transform="rotate(-90 90 90)" stroke={`url(#${heading}-slice${i})`} strokeDasharray={share+" 100"} strokeDashoffset={-start}/>)}
          </svg>
          <div className="donut-label"><strong title={loading||byTokens&&unknownTotal?"":number(sum)}>{loading||byTokens&&unknownTotal?"—":display(sum)}</strong><span>{byTokens?"总 Token":"总记录数"}</span></div>
        </div>
      </div>
      {loading ? (
        <div className="loading-skeleton share-skeleton" aria-hidden="true" />
      ) : entries.length ? (
        <div className="share-list">
          {entries.map(({ group, color }) => (
            <button
              aria-pressed={selected === group.id}
              className="share-entry"
              title={
                selected === group.id
                  ? "取消全页提供商筛选"
                  : "按此提供商筛选全页"
              }
              key={group.id}
              onClick={() => onSelect(selected === group.id ? "" : group.id)}
            >
              <i style={{ background: color }} />
              <span className="share-name" title={group.name}>
                {providerNames[group.id] ?? group.name}
              </span>
              <strong
                title={
                  byTokens && allTotalsMissing(group.calls, group.total)
                    ? "未上报总量"
                    : number(group[measure])
                }
              >
                {byTokens && allTotalsMissing(group.calls, group.total)
                  ? "—"
                  : display(group[measure])}
              </strong>
              <span className="share-percent">
                {byTokens && allTotalsMissing(group.calls, group.total)
                  ? "—"
                  : formatPercent(group[measure], sum)}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="share-empty">暂无提供商用量</p>
      )}
    </section>
  );
}
