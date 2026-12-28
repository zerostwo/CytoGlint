import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { Label } from "./batch-data";
import type { Sample, Workspace } from "./types";
import { rankLimit, requestOptions, type RequestOptions } from "./batch-extras";
import { populationStatistics } from "./bridge";
import { populations, readPopulations, statusLabel, type Results } from "./batch-statistics";

const blank: Results = new Map();
export interface StatisticsRequest {
  request: (key: string) => void;
  ready?: string;
}

// Only the visible tab requests statistics. Link a response to the exact,
// ordered percentile list before using any positional percentile value.
export function useStatisticsRequest(active: StatisticsRequest | undefined, metrics: string[]) {
  const key = metrics.length ? JSON.stringify(requestOptions(metrics)) : "";
  const run = active?.request;
  useLayoutEffect(() => run?.(key), [key, run]);
  return !!active && !!key && key !== active.ready;
}

export function useBatchStatistics(
  samples: Sample[],
  workspace: Workspace | undefined,
  enabled: boolean,
  l: Label,
) {
  const jobs = useMemo(() => populations(samples), [workspace, samples]);
  const [cache, setCache] = useState<{ jobs: typeof jobs; key: string; results: Results }>();
  const [wanted, setWanted] = useState("");
  const options: RequestOptions | undefined = useMemo(
    () => (wanted ? JSON.parse(wanted) : undefined),
    [wanted],
  );
  const overflow = (options?.percentiles.length ?? 0) > rankLimit;
  const [cancelled, setCancelled] = useState(false);
  const [done, setDone] = useState(0);
  const request = useCallback((key: string) => {
    setWanted(key);
    setCancelled(false);
  }, []);
  const ready = cache?.jobs === jobs && cache.key === wanted;
  const stale = cache && !ready;
  const results = ready ? cache.results : blank;
  const running = enabled && !!wanted && !overflow && !ready && !cancelled;
  useEffect(() => {
    if (!running || !options) return;
    let current = true;
    setDone(0);
    let last = performance.now();
    void readPopulations(
      jobs,
      populationStatistics,
      () => current,
      (count) => {
        const t = performance.now();
        if (t - last > 150) {
          last = t;
          setDone(count);
        }
      },
      options,
    ).then((values) => {
      if (current && values) setCache({ jobs, key: wanted, results: values });
    });
    return () => {
      current = false;
    };
  }, [jobs, running, wanted, options]);
  const errors = jobs.flatMap((j) => {
    const result = results.get(j.key);
    if (!result || result.status === "ready") return [];
    return [
      [
        j.sample.name,
        j.sample.id,
        j.gate?.name || l("All events", "全部事件"),
        statusLabel(result.status, l),
        result.detail,
      ]
        .filter(Boolean)
        .join(" · "),
    ];
  });
  const hasStale = [...results.values()].some((r) => r.status === "stale");
  const hasFailed = [...results.values()].some((r) => r.status === "failed");
  const reason = [
    hasStale && l("Stale result", "结果已过期"),
    hasFailed && l("Calculation failed", "计算失败"),
  ]
    .filter(Boolean)
    .join(" · ");
  const view = !wanted ? null : overflow ? (
    <small role="alert">
      {l(
        "Remove columns to keep at most 16 additional percentiles.",
        "请移除部分列，最多可用 16 个额外百分位。",
      )}
    </small>
  ) : (
    <>
      <div className="bt-tools bt-progress">
        <span role="status" data-complete={ready}>
          {ready
            ? l("Channel statistics", "通道统计")
            : cancelled
              ? l("Cancelled · no results", "已取消 · 无结果")
              : stale
                ? l("Data or metrics changed · refreshing", "数据或指标已变更 · 重新计算")
                : l("Computing all channels", "全量通道计算")}
          {" · "}
          {ready ? jobs.length - errors.length : cancelled ? 0 : done}/{jobs.length}{" "}
          {l("populations", "个群体")}
        </span>
        {running && (
          <>
            <progress max={Math.max(1, jobs.length)} value={done} />
            <button onClick={() => setCancelled(true)}>{l("Stop", "停止")}</button>
          </>
        )}
        {errors.length > 0 && (
          <details role="alert">
            <summary>
              {reason || l("Missing results", "未取得结果")} · {errors.length}
            </summary>
            <div>
              {errors.map((m, i) => (
                <div key={i}>{m}</div>
              ))}
            </div>
          </details>
        )}
        {(cancelled || errors.length > 0) && (
          <button
            onClick={() => {
              setCancelled(false);
              setCache(undefined);
            }}
          >
            {l("Retry", "重试")}
          </button>
        )}
        <span className="bt-gap" />
        <small>
          {l("All events · CV as ratio", "各群体全量事件 · CV 为比值")}
          {options?.hpcv &&
            l(
              " · HPCV % · 256 linear bins, unresolved peaks blank",
              " · HPCV % · 256 个等宽线性箱，峰宽不明留空",
            )}
        </small>
      </div>
    </>
  );
  return { results, view, controller: { ready: ready ? wanted : undefined, request }, cancelled };
}
