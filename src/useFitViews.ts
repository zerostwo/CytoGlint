import { useMemo, useState } from "react";
import type { Workspace } from "./types";
import type { StoredFit } from "./fit-record";
import { archiveFitViews, readFitViews, resolveFitViews, viewKey, type FitBinding } from "./fit-views";

export function useFitViews(workspace: Workspace | null | undefined, fits: StoredFit[], well?: string) {
  const [bindings, set] = useState<Map<string | undefined, FitBinding[]>>(new Map());
  const index = useMemo(() => resolveFitViews(bindings.get(well) ?? [], workspace, fits), [bindings, well, workspace, fits]);
  const change = (sample: string, plot: string, row?: FitBinding) => set(all => {
    const rows = (all.get(well) ?? []).filter(b => b.sample !== sample || b.plot !== plot);
    if (row) rows.push(row);
    return new Map(all).set(well, rows);
  });
  return {
    index,
    get: (sample: string, plot: string) => index.get(viewKey(sample, plot)),
    put: (row: FitBinding) => change(row.sample, row.plot, row),
    remove: (sample: string, plot: string) => change(sample, plot),
    archive: () => archiveFitViews(index),
    reset: () => set(new Map()),
    restore: (raw: unknown, w: Workspace, records: StoredFit[], targetWell?: string) => {
      const { rows, skipped } = readFitViews(raw, w, records);
      set(old => new Map(old).set(targetWell, rows));
      return skipped;
    },
  };
}
