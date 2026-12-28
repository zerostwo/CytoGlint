import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { previewQuickWorkspace } from "./bridge";
import {
  LatestPreviewQueue,
  quickPercent,
  type QuickPreviewInput as Input,
} from "./quick-compensation";
import type { Workspace } from "./types";

type Result = { base: Workspace | null; workspace: Workspace; percent: number; input: Input };

// Full previews follow a moving slider at most once per interval. Only replace
// the displayed bundle (points, populations and statistics) as a single unit.
export function useQuickPreview(
  accepted: Workspace | null,
  fail: (message: string) => void,
) {
  const [draft, setDraft] = useState<Result | null>(null);
  const revision = useRef(accepted);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<Input | null>(null);
  const queue = useMemo(
    () =>
      new LatestPreviewQueue<Input, Result>(
        async (input) => {
          const base = revision.current;
          const { workspace } = await previewQuickWorkspace(input).catch((error) => {
            // Older engines reject extra fields. Never retry a stale request,
            // failed solve or invalid gate against a different workspace.
            if (base !== revision.current || pending.current !== input ||
                !input.comparison_gate_ids || !String(error).includes("unknown field `comparison_gate_ids`"))
              throw error;
            const { comparison_gate_ids, ...legacy } = input;
            return previewQuickWorkspace(legacy);
          });
          const sample = workspace.samples.find(
            (s) => s.id === workspace.active_id,
          )!;
          return {
            base, workspace, input,
            percent: quickPercent(sample, input.source, input.target),
          };
        },
        setDraft,
        (error) => {
          setDraft(null);
          fail(String(error));
        },
      ),
    [fail],
  );
  const freeze = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    pending.current = null;
    queue.cancel();
  }, [queue]);
  const cancel = useCallback(() => {
    freeze();
    setDraft(null);
  }, [freeze]);
  // A new accepted workspace can reuse the same sample and plot IDs. Never
  // carry a pending solve (or a plotted response) across that revision.
  useLayoutEffect(() => {
    revision.current = accepted;
    setDraft(null);
    return freeze;
  }, [freeze, accepted]);
  const request = useCallback(
    (input: Input) => {
      // An older coefficient must never label the statistics for a newer drag.
      queue.cancel();
      setDraft(null);
      pending.current = input;
      // Large acquisitions keep the lightweight plot preview during motion.
      // Wait for a pause before putting a full-population solve on the worker.
      if (timer.current !== undefined) {
        const base = revision.current;
        if(!base?.samples.some(s=>s.id===base.active_id && s.events>=250000))return;
        clearTimeout(timer.current);
      }
      timer.current = setTimeout(() => {
        timer.current = undefined;
        if (pending.current) queue.enqueue(pending.current);
      }, 120);
    },
    [queue],
  );
  const projection = useMemo(() => {
    const preview = draft?.workspace;
    if (
      !accepted ||
      !preview ||
      draft.base !== accepted ||
      draft.input.plot_id !== preview.active_plot_id ||
      !preview.plot_views.some(v => v.sample_id === preview.active_id && v.id === preview.active_plot_id) ||
      accepted.active_id !== preview.active_id ||
      accepted.active_plot_id !== preview.active_plot_id
    )
      return null;
    // Independent samples return only the affected well. Keep the original
    // hierarchy, file identities, edit history and all other plots intact.
    const bySample = new Map(preview.samples.map((s) => [s.id, s]));
    const byPlot = new Map(preview.plot_views.map((p) => [p.id, p]));
    return {
      ...accepted,
      plot: preview.plot,
      plots: preview.plots,
      gates: preview.gates,
      selected_gate: preview.selected_gate,
      settings: preview.settings,
      statistics: preview.statistics,
      quick_comparison: preview.quick_comparison,
      samples: accepted.samples.map((s) => bySample.get(s.id) ?? s),
      plot_views: accepted.plot_views.map((p) => byPlot.get(p.id) ?? p),
    };
  }, [draft, accepted]);
  return { cancel, freeze, request, projection, percent: projection ? draft?.percent : undefined, channels: projection ? draft?.input : undefined };
}
