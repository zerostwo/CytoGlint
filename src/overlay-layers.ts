import { useEffect, useMemo, useState } from "react";
import type { PlotState, Sample, Workspace } from "./types";
import type { OverlayLayer, OverlaySource } from "./overlay-data";
import { checkedOverlay, type GateSummary, type OverlayGate, type ProjectionChoice } from "./overlay-query";
import { overlayQuery } from "./bridge";

export function useLayerData(
  workspace: Workspace,
  base: Sample,
  plot: PlotState,
  choices: ProjectionChoice[],
  layers: OverlayLayer[],
  gates: OverlayGate[],
  open: boolean,
) {
  const [retry, bump] = useState(0);
  const ids = JSON.stringify(layers.filter((l) => l.visible).map((l) => l.id));
  const geometry = JSON.stringify(gates.map((g) => g.shape));
  // The preview cache is private to this immutable workspace and projection.
  // Responses for a different parent, shape, or revision cannot reach the table.
  const drawings = useMemo(() => new Map<string, OverlaySource>(), [workspace, plot]);
  const query = useMemo(
    () => ({
      rows: open ? layers.filter((l) => l.visible).map((l) => choices.find((c) => c.id === l.id)) : [],
      shapes: gates.map((g) => g.shape),
    }),
    [choices, open, ids, geometry, retry],
  );
  const [done, setDone] = useState<{
    query: typeof query;
    errors: string[];
    results: Map<string, GateSummary[]>;
  }>();
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const run = async () => {
      const errors: string[] = [],
        results = new Map<string, GateSummary[]>();
      for (const [i, choice] of query.rows.entries()) {
        if (!alive) return;
        if (!choice) {
          errors.push("#" + (i + 1));
          continue;
        }
        const preview = !choice.rendered && !drawings.has(choice.id);
        if (!preview && !query.shapes.length) continue;
        const req = {
          base_sample_id: base.id,
          plot_id: plot.id,
          sample_id: choice.sample.id,
          gate_id: choice.gateId,
          preview,
          shapes: query.shapes,
          // The guide table exports all metrics irrespective of its visible column.
          ...(query.shapes.length ? { hpcv: true } : {}),
        };
        try {
          const raw = await overlayQuery(req);
          if (!alive) return;
          const reply = checkedOverlay(req, choice, raw);
          if (reply.preview) {
            const data = reply.preview;
            drawings.set(choice.id, {
              id: choice.id,
              plot: choice.plot,
              sample: choice.sample,
              gate: choice.gate,
              data,
              count: data.histogram?.included ?? data.shown,
              selected: false,
            });
          }
          results.set(choice.id, reply.results);
        } catch {
          errors.push("#" + (i + 1) + " " + choice.sample.name + (choice.gate ? " · " + choice.gate : ""));
        }
      }
      if (alive) {
        for (const key of drawings.keys()) if (!query.rows.some((c) => c?.id === key)) drawings.delete(key);
        setDone({ query, errors, results });
      }
    };
    void run();
    return () => {
      alive = false;
    };
  }, [query, drawings]);
  const loaded = done?.query === query ? done : undefined;
  const pending =
    open &&
    !loaded &&
    query.rows.some((c) => !c || query.shapes.length || (!c.rendered && !drawings.has(c.id)));
  return {
    source: (c: ProjectionChoice) => c.rendered ?? drawings.get(c.id),
    results: loaded?.results,
    errors: loaded?.errors ?? [],
    pending,
    retry: () => bump((n) => n + 1),
  };
}
