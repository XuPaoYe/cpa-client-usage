import { useEffect, useState } from "react";
import { APIError, number, request } from "./api";
import { allTotalsMissing, formatTokens, type TokenUnit } from "./format";

export const failureLabels = {
  "429": "HTTP 429",
  "5xx": "HTTP 5xx",
  other_4xx: "其他 4xx",
  other_http: "其他 HTTP 状态",
  unknown: "未报告状态",
} as const;

export type FailureBucket = keyof typeof failureLabels;
const failureBuckets: FailureBucket[] = [
  "429",
  "5xx",
  "other_4xx",
  "other_http",
  "unknown",
];

type Quality = {
  failures: { bucket: FailureBucket; calls: number }[];
};
export type ModelUsage = {
  provider: string;
  model: string;
  calls: number;
  total: number;
};

export function formatLatency(ms: number) {
  if (ms >= 1000) return (ms / 1000).toFixed(2) + " s";
  return ms > 0 && ms < 1 ? "<1 ms" : number(ms) + " ms";
}

function useSection<T>(key: string, path: string, refresh: number) {
  const [result, setResult] = useState<{
    key: string;
    path: string;
    refresh: number;
    retry: number;
    value?: { path: string; data: T };
    error?: string;
  }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const attempt = { key, path, refresh, retry };
    request<T>(key, path, "GET", undefined, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setResult({ ...attempt, value: { path, data } });
      },
      (error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === "AbortError")
        )
          return;
        const unauthorized = error instanceof APIError && error.status === 401;
        setResult((previous) => ({
          ...attempt,
          value:
            !unauthorized && previous?.key === key
              ? previous.value
              : undefined,
          error: error instanceof Error ? error.message : "读取失败",
        }));
      },
    );
    return () => controller.abort();
  }, [key, path, refresh, retry]);

  const previous = result?.key === key ? result : undefined;
  const pending =
    previous?.path !== path ||
    previous.refresh !== refresh ||
    previous.retry !== retry;
  return {
    data: previous?.value?.data,
    stale: previous?.value?.path !== path,
    pending,
    error: pending ? undefined : previous?.error,
    retry: () => setRetry((value) => value + 1),
  };
}

function SectionMessage({
  error,
  retry,
}: {
  error?: string;
  retry: () => void;
}) {
  return (
    <p className="section-message" role={error ? "alert" : "status"}>
      {error || "正在读取…"}
      {error && (
        <button type="button" onClick={retry}>
          重试
        </button>
      )}
    </p>
  );
}

function QualityDetail({
  managementKey,
  search,
  refresh,
}: {
  managementKey: string;
  search: string;
  refresh: number;
}) {
  const { data: quality, pending, error, retry } = useSection<Quality>(
    managementKey,
    "report?" + search + "&section=quality",
    refresh,
  );
  if (!quality) return <SectionMessage error={error} retry={retry} />;

  const failed = new Map(
    quality.failures.map((entry) => [entry.bucket, entry.calls]),
  );
  const totalFailures = quality.failures.reduce(
    (total, group) => total + group.calls,
    0,
  );
  return (
    <div className="quality-content" aria-busy={pending}>
      <div>
        <h3>
          失败分布 <span>{number(totalFailures)} 条</span>
        </h3>
        {totalFailures ? (
          <div className="failure-distribution">
            {failureBuckets.map((bucket) => {
              const count = failed.get(bucket) ?? 0;
              return (
                <div className="insight-row" key={bucket}>
                  <span>{failureLabels[bucket]}</span>
                  <span className="insight-meter" aria-hidden="true">
                    <i style={{ width: `${(count / totalFailures) * 100}%` }} />
                  </span>
                  <strong>{number(count)}</strong>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="section-message">当前范围没有失败记录。</p>
        )}
        {error && (
          <SectionMessage error={error + "。当前显示上次结果。"} retry={retry} />
        )}
      </div>
    </div>
  );
}

export function UsageQuality(props: {
  managementKey: string;
  search: string;
  refresh: number;
  validDates: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="panel quality-panel"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <h2>质量诊断</h2>
        <span>按 HTTP 状态分类</span>
      </summary>
      {open &&
        (props.validDates ? (
          <QualityDetail {...props} />
        ) : (
          <p className="section-message">请选择有效的日期范围。</p>
        ))}
    </details>
  );
}

export function ClientModels({
  managementKey,
  search,
  refresh,
  total,
  unit,
}: {
  managementKey: string;
  search: string;
  refresh: number;
  total: number;
  unit: TokenUnit;
}) {
  const { data: models, pending, error, retry } =
    useSection<ModelUsage[]>(
      managementKey,
      "report?" + search + "&section=client_models",
      refresh,
    );
  return (
    <section
      className="client-models"
      aria-label="此 Key 的模型用量"
      aria-busy={pending}
    >
      <h3>
        模型用量 <span>按 Token 排序 · 最多 5 项</span>
      </h3>
      {models ? (
        models.length ? (
          <div className="client-model-list">
            {models.map((model) => (
              <div className="insight-row" key={JSON.stringify([model.provider, model.model])}>
                <span className="client-model-name">
                  <strong>{model.model}</strong>
                  <small>{model.provider}</small>
                </span>
                <span className="client-model-number">
                  <strong
                    title={
                      allTotalsMissing(model.calls, model.total)
                        ? "未上报总量"
                        : number(model.total) + " Token"
                    }
                  >
                    {allTotalsMissing(model.calls, model.total)
                      ? "—"
                      : formatTokens(model.total, unit)}
                  </strong>
                  <span className="insight-meter" aria-hidden="true">
                    <i
                      style={{
                        width: `${total ? Math.min((model.total / total) * 100, 100) : 0}%`,
                      }}
                    />
                  </span>
                </span>
                <span className="client-model-calls">
                  {number(model.calls)} 条
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="section-message">当前筛选下没有用量记录。</p>
        )
      ) : (
        <SectionMessage error={error} retry={retry} />
      )}
      {models && error && (
        <SectionMessage error={error + "。当前显示上次结果。"} retry={retry} />
      )}
    </section>
  );
}
