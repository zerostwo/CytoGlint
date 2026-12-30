import { startTransition, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { previewQuickWorkspace, usingServerWell } from "./bridge";
import {
  LatestPreviewQueue,
  quickPercent,
  type QuickPreviewInput as Input,
} from "./quick-compensation";
import type { Workspace } from "./types";

type Result = { base: Workspace | null; workspace: Workspace; percent: number; input: Input };

// A full solve can take longer than the interval between pointer events.
// Keep the last completed statistics labelled with their coefficient, but
// never substitute older point coordinates for a newer pointer projection.
export function useQuickPreview(
  accepted: Workspace | null,
  fail: (message: string) => void,
) {
  const [draft, setDraft] = useState<Result | null>(null);
  const [intermediate, setIntermediate] = useState<Result | null>(null);
  const [updating, setUpdating] = useState(false);
  const revision = useRef(accepted);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<Input | null>(null);
  const nextSolve = useRef(0);
  const queue = useMemo(
    () =>
      new LatestPreviewQueue<Input, Result>(
        async (input) => {
          const base = revision.current;
          const started = performance.now();
          const { workspace } = await previewQuickWorkspace(input).catch((error) => {
            // Older engines reject extra fields. Never retry a stale request,
            // failed solve or invalid gate against a different workspace.
            if (base !== revision.current || pending.current !== input ||
                !input.comparison_gate_ids || !String(error).includes("unknown field `comparison_gate_ids`"))
              throw error;
            const { comparison_gate_ids, ...legacy } = input;
            return previewQuickWorkspace(legacy);
          });
          // Leave time for queued pointer resolutions and the final commit
          // on this same worker. A pause can skip an expired cooldown.
          if (base === revision.current && pending.current && input.interaction) {
            const end = performance.now();
            nextSolve.current = end + Math.min(140, Math.max(40, (end - started) * .65));
          }
          const sample = workspace.samples.find(
            (s) => s.id === workspace.active_id,
          )!;
          return {
            base, workspace, input,
            percent: quickPercent(sample, input.source, input.target),
          };
        },
        // Allow the next pointer position to interrupt rendering a completed
        // preview. Resolution, cancellation and the final edit stay urgent.
        result => startTransition(() => {
          if (pending.current !== result.input) {
            if (result.input.interaction) setIntermediate(result);
            return;
          }
          setIntermediate(null);
          setDraft(result);
          setUpdating(false);
        }),
        (error, input) => {
          if (pending.current !== input) return;
          setUpdating(false);
          setIntermediate(null);
          setDraft(null);
          fail(String(error));
        },
        result => { if (result.input.interaction) setIntermediate(result); },
      ),
    [fail],
  );
  const freeze = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    pending.current = null;
    nextSolve.current = 0;
    queue.cancel();
  }, [queue]);
  const cancel = useCallback(() => {
    freeze();
    setUpdating(false);
    setDraft(null);
    setIntermediate(null);
  }, [freeze]);
  // A new accepted workspace can reuse the same sample and plot IDs. Never
  // carry a pending solve (or a plotted response) across that revision.
  useLayoutEffect(() => {
    revision.current = accepted;
    setDraft(null);
    setIntermediate(null);
    setUpdating(false);
    return freeze;
  }, [freeze, accepted]);
  // A new motion immediately invalidates the previous drawing as a final
  // result. The serial resolver may still be checking the new coefficient.
  const moving = useCallback(() => {
    pending.current = null;
    setUpdating(true);
  }, []);
  const request = useCallback(
    (input: Input, immediate = false) => {
      moving();
      if (!input.interaction) queue.cancel();
      pending.current = input;
      // Throttle while moving, including on large acquisitions. Never
      // restart the timer on every pointer event and starve the statistics.
      if (timer.current !== undefined) {
        if (!immediate) return;
        clearTimeout(timer.current);
      }
      const base = revision.current;
      const remote = usingServerWell();
      const large = remote && base?.samples.some(s=>s.id===base.active_id && s.events>=250000);
      const delay = remote ? (large ? 360 : 120)
        : Math.max(40, nextSolve.current - performance.now());
      timer.current = setTimeout(() => {
        timer.current = undefined;
        if (pending.current) queue.enqueue(pending.current);
      }, immediate ? 0 : delay);
    },
    [moving,queue],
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
  const last = intermediate?.base === accepted &&
    intermediate.workspace.active_id === accepted?.active_id &&
    intermediate.input.plot_id === accepted?.active_plot_id &&
    intermediate.workspace.active_plot_id === accepted?.active_plot_id ? intermediate : null;
  const readout = useMemo(() => {
    if (!last || !accepted) return projection;
    const base = projection ?? accepted;
    const samples = new Map(last.workspace.samples.map(s => [s.id, s]));
    const views = new Map(last.workspace.plot_views.map(v => [v.id, v]));
    return {
      ...base,
      samples: base.samples.map(s => samples.get(s.id) ?? s),
      gates: last.workspace.gates,
      statistics: last.workspace.statistics,
      plot_views: base.plot_views.map(v => {
        const update = views.get(v.id);
        return update?.sample_id === v.sample_id ? {...v, gates: update.gates} : v;
      }),
    };
  }, [accepted, projection, last]);
  const result = last ?? (projection ? draft : null);
  return { cancel, freeze, request, moving, updating, projection, readout,
    percent: result?.percent, channels: result?.input };
}
