import { extraRank, rankId, rankLimit, type RequestOptions } from "./batch-extras.ts";
import type { PopulationStatistics as PopulationResult } from "./bridge";
import type { Sample, Statistic } from "./types";
import type { BatchSource, ChannelMetric, Label, Measurement } from "./batch-data";

export const savedMetrics = ["median", "mean", "std", "cv", "geomean"] as const;
export const liveMetrics = [
  ...savedMetrics,
  "valid_count",
  "min",
  "max",
  "robust_sd",
  "robust_cv",
  "p05",
  "p25",
  "p75",
  "p95",
] as const;

export const needsChannel = (id: string) =>
  liveMetrics.some((m) => m === id) || id === "hpcv" || extraRank(id) !== undefined;
export function channelMetrics(saved: boolean, l: Label, ranks?: readonly number[]) {
  const labels: Record<ChannelMetric, string> = {
    median: l("Median", "中位数"),
    mean: l("Mean", "均值"),
    std: l("SD", "标准差"),
    cv: saved ? l("CV (saved)", "CV（文件值）") : l("CV (ratio)", "CV（比值）"),
    geomean: l("Geometric mean", "几何均值"),
    valid_count: l("Valid", "有效数"),
    min: l("Min", "最小值"),
    max: l("Max", "最大值"),
    robust_sd: l("Robust SD", "稳健标准差"),
    robust_cv: l("Robust CV (ratio)", "稳健 CV（比值）"),
    p05: "P05",
    p25: "P25",
    p75: "P75",
    p95: "P95",
    hpcv: "HPCV %",
  };
  const ids: ChannelMetric[] = saved
    ? [...savedMetrics]
    : [...liveMetrics, ...(ranks ? ["hpcv" as const, ...ranks.map(rankId)] : [])];
  return ids.map((id) => ({
    id,
    name: labels[id] ?? id.toUpperCase(),
    digits: id === "valid_count" ? 0 : id === "hpcv" ? 3 : id.endsWith("cv") ? 4 : 2,
  }));
}

export type Result =
  | { status: "ready"; statistics: Statistic[]; ranks?: number[] }
  | { status: "failed" | "stale" | "unavailable"; detail?: string };
export const populationKey = (sample: string, gate: string | null) => JSON.stringify([sample, gate]);
export type Results = ReadonlyMap<string, Result>;
export function populations(samples: Sample[]) {
  return samples.flatMap((s) =>
    [null, ...s.gates].flatMap((g) => {
      const n = g ? g.count : s.events;
      if (g?.available === false || n == null || !Number.isSafeInteger(n) || n < 0) return [];
      return [{ sample: s, gate: g, count: n, key: populationKey(s.id, g?.id ?? null) }];
    }),
  );
}
type Job = ReturnType<typeof populations>[number];

export function validatedResult(job: Job, result: PopulationResult, options?: RequestOptions): Result {
  const { sample, gate, count } = job;
  if (result.sample_id !== sample.id || result.gate_id !== (gate?.id ?? null)) return { status: "stale" };
  if (result.available === false)
    return { status: "unavailable", detail: result.unavailable_reason || undefined };
  if (
    result.available !== true ||
    result.count !== count ||
    !Array.isArray(result.statistics) ||
    result.statistics.length !== sample.channels.length ||
    result.statistics.some(
      (s, i) =>
        !s ||
        s.channel !== sample.channels[i].name ||
        (s.available !== false &&
          (s.count !== count ||
            s.valid_count == null ||
            !Number.isSafeInteger(s.valid_count) ||
            s.valid_count < 0 ||
            s.valid_count > count ||
            (options?.hpcv && s.hpcv !== null && !Number.isFinite(s.hpcv)) ||
            (!!options?.percentiles.length &&
              (!Array.isArray(s.percentiles) ||
                s.percentiles.length !== options.percentiles.length ||
                s.percentiles.some((v) => v !== null && !Number.isFinite(v)))))),
    )
  ) {
    return { status: "stale" };
  }
  return {
    status: "ready",
    statistics: result.statistics,
    ...(options?.percentiles.length ? { ranks: options.percentiles } : {}),
  };
}

// Reads one bound population at a time. Discard in-flight replies after a
// workspace change, cancellation or modal close. No active scope is mutated.
export async function readPopulations(
  jobs: Job[],
  read: (sample: string, gate: string | null, ranks?: number[], hpcv?: boolean) => Promise<PopulationResult>,
  current: () => boolean,
  progress: (done: number) => void,
  options?: RequestOptions,
) {
  if (options && options.percentiles.length > rankLimit) throw Error("Too many percentiles");
  const results = new Map<string, Result>();
  for (const job of jobs) {
    if (!current()) return;
    let value: Result;
    try {
      value = validatedResult(
        job,
        await read(
          job.sample.id,
          job.gate?.id ?? null,
          options?.percentiles.length ? options.percentiles : undefined,
          options?.hpcv || undefined,
        ),
        options,
      );
    } catch (e) {
      value = { status: "failed", detail: e instanceof Error ? e.message : String(e) };
    }
    if (!current()) return;
    results.set(job.key, value);
    progress(results.size);
  }
  return results;
}

export function channelValue(
  parameter: string,
  stat?: Statistic,
  status?: string,
  ranks?: number[],
): Measurement {
  const valid = stat && stat.available !== false ? stat.valid_count : null;
  const value = (v?: number | null) =>
    valid != null && valid > 0 && v != null && Number.isFinite(v) ? v : null;
  return {
    parameter,
    plot: "",
    axis: "",
    reason:
      status ??
      (stat?.available === false ? stat.unavailable_reason || "unavailable" : valid === 0 ? "empty" : null),
    median: value(stat?.median),
    mean: value(stat?.mean),
    std: value(stat?.sd),
    cv: value(stat?.cv),
    geomean: value(stat?.geometric_mean),
    valid_count: valid,
    min: value(stat?.min),
    max: value(stat?.max),
    robust_sd: value(stat?.robust_sd),
    robust_cv: value(stat?.robust_cv),
    p05: value(stat?.p05),
    p25: value(stat?.p25),
    p75: value(stat?.p75),
    p95: value(stat?.p95),
    hpcv: value(stat?.hpcv),
    ...(ranks
      ? Object.fromEntries(ranks.map((rank, i) => [rankId(rank), value(stat?.percentiles?.[i])]))
      : {}),
  };
}

export function statusLabel(reason: string | null | undefined, l: Label) {
  switch (reason) {
    case "expired":
    case "stale":
      return l("Stale result", "结果已过期");
    case "unavailable":
      return l("Unavailable", "不可用");
    case "cancelled":
      return l("Cancelled", "已取消");
    case "calculating":
      return l("Pending", "计算中");
    case "empty":
      return l("No finite values", "无有效数值");
    case "failed":
      return l("Failed", "计算失败");
    default:
      return reason ?? null;
  }
}

// Identifiers are independent of column order, language, and presentation labels.
export interface ChannelField {
  copy?: number;
  gate: string;
  parameter: string;
  otherGate?: string;
  metric: ChannelMetric | "stainIndex" | "absolute" | "count" | "total" | "parent" | "grandparent";
  /** Present only for a specimen column. An empty name means all samples. */
  sampleName?: string;
}
export function derivedMetrics(l: Label) {
  return [
    { id: "absolute", name: l("Abs. count /µL", "绝对计数 /µL"), digits: 2 },
    { id: "stainIndex", name: l("Stain Index", "染色指数"), digits: 3 },
  ] as const;
}
export function populationMetrics(l: Label) {
  return [
    { id: "count", name: l("Count", "事件数"), digits: 0 },
    { id: "parent", name: l("Parent %", "占父群 %"), digits: 2 },
    { id: "grandparent", name: l("Grandparent %", "占上两级 %"), digits: 2 },
    { id: "total", name: l("Total %", "占总群 %"), digits: 2 },
  ] as const;
}
const part = (s: string) => s.replaceAll("%", "%25").replaceAll(":", "%3A");
export const fieldId = (field: ChannelField) =>
  "stat:" +
  field.metric +
  (field.copy ? "#" + field.copy : "") +
  ":" +
  part(field.gate) +
  ":" +
  part(field.parameter) +
  (field.metric === "stainIndex" ? ":" + part(field.otherGate ?? "") : "") +
  (field.sampleName === undefined ? "" : ":" + part(field.sampleName));
// A stain pair is unordered when adding columns. Persist the actual order in
// fieldId so saved formulas, explicit duplicates and edited headers stay intact.
export function fieldAdditionKey(f: ChannelField) {
  return f.metric === "stainIndex" && f.otherGate && f.otherGate < f.gate
    ? fieldId({ ...f, gate: f.otherGate, otherGate: f.gate })
    : fieldId(f);
}
export const maxFields = 64;
export function fieldInputs(fields: ChannelField[], saved: boolean, l: Label) {
  const ranks = fields.flatMap((f) => extraRank(f.metric) ?? []);
  const metrics = [...channelMetrics(saved, l, ranks), ...populationMetrics(l), ...derivedMetrics(l)];
  return fields.map((f) => {
    const m = metrics.find((m) => m.id === f.metric)!;
    return {
      id: fieldId(f),
      ...(["parent", "grandparent", "total"].includes(f.metric) && { eventPercent: true }),
      name: [
        f.sampleName === undefined ? "" : f.sampleName || l("All · mean", "全部 · 平均"),
        f.gate || l("All events", "全部事件"),
        f.metric === "stainIndex" ? f.otherGate : "",
        f.parameter,
        m.name,
        f.copy ? "(" + f.copy + ")" : "",
      ]
        .filter(Boolean)
        .join(" · "),
      digits: f.sampleName === "" ? Math.max(2, m.digits) : m.digits,
    };
  });
}
export function parameterNames(source: BatchSource, gate?: string) {
  return [
    ...new Set(
      source.samples.flatMap((s) =>
        s.populations.flatMap((g) =>
          gate != null && gate !== g.name ? [] : g.measurements.map(parameterName),
        ),
      ),
    ),
  ];
}
export const parameterName = (m: Measurement) => [m.parameter, m.plot, m.axis].filter(Boolean).join(" · ");
