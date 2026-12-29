import { useEffect, useMemo, useState } from "react";
import type { PlotData, PlotView, Workspace } from "./types";
import { gateDisplayMasks } from "./bridge";
import { gatePriority } from "./gate-manager";
import { gateColor, showsEventColor, type GateStyles } from "./GateStyle";
import type { PlotFormat } from "./plot-format";
import {
  drawingColors,
  fetchMasks,
  indexRows,
  rowColors,
  type EventLayer,
} from "./event-colors";

type Plan = { sample: string; plots: [string, EventLayer[]][] };
type RequestPlan = { sample: string; plots: string[]; gates: string[] };
type Rows = {
  masks: Record<string, string>;
  lookup: Map<string, Uint32Array>;
  count: number;
};
type Result = {
  workspace: Workspace;
  key: string;
  error?: boolean;
  rows: Map<string, Rows>;
};
export function useEventColors(
  workspace: Workspace | null | undefined,
  visible: PlotView[],
  getFormat: (id: string) => PlotFormat,
  styles: ReadonlyMap<string, GateStyles>,
  orders: ReadonlyMap<string, string[]>,
  projection?: Workspace | null,
) {
  const [result, setResult] = useState<Result>();
  // A lookup is scoped to a particular immutable workspace. Never apply a late
  // reply to a different well or a draft compensation preview.
  const plan: Plan[] = [];
  for (const sample of workspace?.samples ?? []) {
    const views = visible.filter(
      (v) =>
        v.sample_id === sample.id &&
        v.data.available !== false &&
        v.data.points,
    );
    if (!views.length) continue;
    if (
      !styles.get(sample.id)?.size &&
      !views.some((v) => getFormat(v.id).colorEvents)
    )
      continue;
    const spec: Plan = { sample: sample.id, plots: [] };
    const priority = gatePriority(sample.gates, orders.get(sample.id));
    const eligible = new Set(
      sample.gates.filter((g) => g.available !== false).map((g) => g.id),
    );
    for (const view of views) {
      const plot = sample.plots.find((p) => p.id === view.id);
      if (plot?.kind !== "scatter") continue;
      const f = getFormat(plot.id);
      const layers = priority.flatMap((id) => {
        const style = styles.get(sample.id)?.get(id);
        return eligible.has(id) && showsEventColor(f, style)
          ? [{ id, color: gateColor(id, f, style) }]
          : [];
      });
      if (layers.length) spec.plots.push([plot.id, layers]);
    }
    if (spec.plots.length) plan.push(spec);
  }
  const key = plan.length ? JSON.stringify(plan) : "";
  // Colors and their precedence are presentation-only. A palette change can
  // reuse the same membership lookup, including while a request is in flight.
  const normalized = useMemo(
    () => (key ? (JSON.parse(key) as Plan[]) : []),
    [key],
  );
  const requestKey = useMemo(
    () =>
      normalized.length
        ? JSON.stringify(
            normalized.map(({ sample, plots }) => ({
              sample,
              plots: plots.map(([id]) => id),
              gates: [
                ...new Set(
                  plots.flatMap(([, layers]) => layers.map((l) => l.id)),
                ),
              ].sort(),
            })),
          )
        : "",
    [normalized],
  );
  useEffect(() => {
    if (!workspace || !requestKey) {
      setResult(undefined);
      return;
    }
    let cancelled = false;
    const run = async () => {
      const rows = new Map<string, Rows>();
      for (const { sample, plots, gates } of JSON.parse(
        requestKey,
      ) as RequestPlan[]) {
        const { lookup, indices } = indexRows(
          plots.map((id) => {
            const data = workspace.plot_views.find(
              (v) => v.id === id && v.sample_id === sample,
            )!.data;
            return {
              id,
              indices: data.indices ?? [],
              count: data.points.length,
            };
          }),
        );
        const masks = await fetchMasks(
          sample,
          gates,
          indices,
          gateDisplayMasks,
          () => cancelled,
        );
        if (!masks || cancelled) return;
        rows.set(sample, { masks, lookup, count: indices.length });
      }
      if (!cancelled) setResult({ workspace, key: requestKey, rows });
    };
    const frame = window.requestAnimationFrame(() =>
      run().catch(() => {
        if (!cancelled)
          setResult({
            workspace,
            key: requestKey,
            error: true,
            rows: new Map(),
          });
      }),
    );
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [workspace, requestKey]);
  const match =
    workspace &&
    requestKey &&
    result?.workspace === workspace &&
    result.key === requestKey
      ? result
      : undefined;
  const colors = useMemo(() => {
    if (!match || match.error) return;
    const colors = new Map<string, (string | undefined)[]>();
    for (const { sample, plots } of normalized) {
      const { masks, lookup, count } = match.rows.get(sample)!;
      const palettes = new Map<string, ReturnType<typeof rowColors>>();
      for (const [plot, layers] of plots) {
        const palette = JSON.stringify(layers);
        let rows = palettes.get(palette);
        if (!rows) {
          rows = rowColors(masks, layers, count);
          palettes.set(palette, rows);
        }
        colors.set(
          plot,
          Array.from(lookup.get(plot)!, (i) => rows[i]),
        );
      }
    }
    return colors;
  }, [match, normalized]);
  // Drafts cannot query the committed worker for masks. Use only membership
  // from the actual drawing. This also bridges the brief wait after commit
  // without allowing an interim result into a report or export.
  const drawing = projection === undefined || match?.error
    ? null : projection ?? (!match ? workspace : null);
  const live = useMemo(() => {
    if (!drawing || !normalized.length) return;
    const byData = new Map<PlotData, (string | undefined)[]>();
    for (const { sample, plots } of normalized) {
      for (const [data, colors] of drawingColors(drawing, sample, plots))
        byData.set(data, colors);
    }
    return byData;
  }, [drawing, normalized]);
  return { colors, live, pending: !!key && !match, error: match?.error };
}
