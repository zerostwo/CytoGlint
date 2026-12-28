import { useLayoutEffect, useRef, useState } from "react";
import { activatePlot, analyzePopulation } from "./bridge";
import { fitDiagnostic } from "./fit-panel";
import { fitPopulation, revisedFit } from "./fit-edits";
import { newFitLink } from "./fit-archive";
import type { FitInput, StoredFit } from "./fit-record";
import { hasFit, type FitView } from "./fit-views";
import type { FitStore } from "./useFits";
import type { useFitViews } from "./useFitViews";
import type { Workspace } from "./types";

type Step = { before: StoredFit; after: StoredFit };
type History = { workspace: Workspace; plot: string; past: Step[]; future: Step[] };
type Options = {
  workspace: Workspace | null;
  fits: FitStore;
  views: ReturnType<typeof useFitViews>;
  disabled: boolean;
  zh: boolean;
  run: (action: () => Promise<Workspace | void>) => Promise<boolean>;
};

// A fit is a presentation record. Scope the local edit stack to the
// current engine revision and tile, never replay an obsolete fit after
// changing a sample, gates, compensation, gain or a project.
export function useFitTileEdits({ workspace, views, fits, run, disabled, zh }: Options) {
  const [history, set] = useState<History>();
  const latest = useRef({ workspace, views });
  useLayoutEffect(() => { latest.current = { workspace, views }; });
  const current = workspace?.active_id && workspace.active_plot_id
    ? views.get(workspace.active_id, workspace.active_plot_id) : undefined;
  const matches = (entry?: StoredFit) => !!entry && !!current && current.record.linkId === entry.linkId &&
    current.record.input === entry.input && current.record.result === entry.result && hasFit(current);
  const stack = history && history.workspace === workspace && current?.plot === history.plot &&
    (matches(history.past.at(-1)?.after) || matches(history.future[0]?.before)) ? history : undefined;
  useLayoutEffect(() => {
    if (history && !stack) set(undefined);
  }, [history, stack]);

  const direction = (redo: boolean) => {
    if (!stack || !current || disabled) return;
    const step = redo ? stack.future[0] : stack.past.at(-1);
    if (!step || !matches(redo ? step.before : step.after)) return;
    const fork = step.before.linkId !== step.after.linkId;
    const next = redo ? step.after : step.before;
    if (fork && !redo && !fits.records.some(r => r.linkId === next.linkId && r.input === next.input)) return;
    return () => {
      if (fork && !redo) fits.remove(step.after.id);
      else fits.update({ ...next, name: fork ? next.name : current.record.name });
      if (fork) views.put({ sample: current.sample, plot: current.plot, display: current.display, link: next.linkId! });
      set({ ...stack,
        past: redo ? [...stack.past, step] : stack.past.slice(0, -1),
        future: redo ? stack.future.slice(1) : [step, ...stack.future],
      });
    };
  };
  const edit = (view: FitView, input: FitInput) => {
    const owner = workspace?.samples.find(s => s.id === view.sample);
    if (!workspace || disabled || !owner || workspace.active_id !== view.sample ||
        !hasFit(view) || views.get(view.sample, view.plot) !== view) return;
    const fork = input.gate_id !== view.record.input.gate_id || input.channel !== view.record.input.channel ||
      Array.from(views.index.values()).some(v => v.link === view.link && v.plot !== view.plot);
    void run(async () => {
      if (fork && fits.records.length >= 1024)
        throw Error(zh ? "拟合记录已达上限。" : "Fit record limit reached.");
      let cancelled = false;
      const cancel = (event: KeyboardEvent) => { if (event.key === "Escape") cancelled = true; };
      const valid = () => !cancelled && workspace === latest.current.workspace &&
        latest.current.views.get(view.sample, view.plot) === view;
      window.addEventListener("keydown", cancel, true);
      try {
        const result = await analyzePopulation(input);
        if (!valid()) return;
        const after = revisedFit(view, owner, input, result,
          fork ? { id: fits.nextId(), link: newFitLink() } : undefined);
        const activation = workspace.active_plot_id !== view.plot ? await activatePlot(view.plot) : undefined;
        if (!valid() || (activation && (activation.active_id !== view.sample || activation.active_plot_id !== view.plot)))
          return workspace === latest.current.workspace ? activation : undefined;
        fits.update(after);
        if (fork) views.put({ sample: view.sample, plot: view.plot, display: view.display, link: after.linkId! });
        const previous = activation ? [] : stack?.past.slice(-15) ?? [];
        set({ workspace: activation ?? workspace, plot: view.plot, past: [...previous, { before: view.record, after }], future: [] });
        return activation;
      } catch (e) {
        if (valid()) throw Error(fitDiagnostic(e instanceof Error ? e.message : String(e), zh));
      } finally {
        window.removeEventListener("keydown", cancel, true);
      }
    });
  };
  const gate = (view: FitView, id: string | null) => {
    const owner = workspace?.samples.find(s => s.id === view.sample);
    const input = owner && fitPopulation(view, owner, id);
    if (input) edit(view, input);
  };
  return { gate, edit, undo: direction(false), redo: direction(true) };
}
