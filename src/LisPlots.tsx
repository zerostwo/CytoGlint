import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { recentPlot } from "./bridge";
import { fitReportWorkspace, viewKey } from "./fit-views";
import { overlayChoices } from "./overlay-query";
import PlotImageStage, { type Job, type Rendering } from "./PlotImageStage";
import { eligibleWindow, validWindow } from "./recent-events";
import type { ArchivedReports } from "./report-library";
import type { ScopeArchive } from "./scope-book";
import {
  lisImageFiles,
  lisPlotPlan,
  type LisImageFormat,
  type LisPlotFile,
  type LisPlotStatus,
} from "./lis-plots";

export type { LisPlotStatus };
export type LisPlotApi = {
  render: (
    format: LisImageFormat,
    signal: AbortSignal,
    progress: (done: number, total: number) => void,
    zip?: boolean,
  ) => Promise<LisPlotFile[]>;
};
type Props = Rendering & {
  session: object;
  sampleIds: string[];
  zh: boolean;
  layouts?: ArchivedReports;
  options?: ScopeArchive;
  onStatus: (value: LisPlotStatus) => void;
  api: Ref<LisPlotApi>;
};

function prepare(props: Props): { rows: ReturnType<typeof lisPlotPlan>["rows"]; status: LisPlotStatus } {
  const { workspace, fitViews, zh, session, sampleIds, layouts, options } = props;
  const failed = (error: string) => ({
    rows: [],
    status: { count: 0, samples: 0, sources: 0, previews: 0, error },
  });
  try {
    const projected = fitViews ? fitReportWorkspace(workspace, fitViews, zh) : workspace;
    const plan = lisPlotPlan(projected, session, sampleIds, layouts, options);
    // Verify visible overlay donors against the same table filter as the base.
    // Do not silently discard a layer or include samples excluded by the table.
    const selected = new Set(sampleIds);
    for (const { entry: { sample, plot } } of plan.rows) {
      if (fitViews?.has(viewKey(sample.id, plot.id))) continue;
      const overlay = props.overlays(sample, plot);
      if (!overlay) continue;
      const visible = overlay.layers.filter(layer => layer.visible);
      const choices = overlayChoices(workspace, sample, plot);
      if (!visible.length || visible.some(layer => {
        const owner = choices.find(choice => choice.id === layer.id);
        return !owner || !selected.has(owner.sample.id);
      })) return failed(zh ? "叠加图来源缺失或不在表中" : "Overlay source missing or outside the table");
    }
    return plan;
  } catch {
    return failed(zh ? "报告选图已失效，请检查来源或还原图" : "Check the report sources or restore hidden plots");
  }
}

// Reuse the normal high-resolution plot renderer, one bound source at a time.
// No workspace activation or capture of whatever currently has focus.
export default function LisPlots(props: Props) {
  const { workspace, fitViews, sampleIds, layouts, options, zh, session, onStatus, api } = props;
  const selection = JSON.stringify(sampleIds);
  const plan = useMemo(
    () => prepare(props),
    [workspace, fitViews, selection, layouts, options, zh, session],
  );
  const [job, setJob] = useState<Job>();
  const operation = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => { onStatus(plan.status); }, [plan, onStatus]);
  useLayoutEffect(() => {
    setJob(undefined);
    return () => {
      operation.current?.abort();
      operation.current = undefined;
    };
  }, [plan]);

  useImperativeHandle(api, () => ({
    async render(format, external, progress, zip = true) {
      external.throwIfAborted();
      if (!plan.rows.length || operation.current) throw Error("Report plots unavailable");
      const control = new AbortController();
      operation.current = control;
      const { signal } = control;
      const cancel = () => control.abort();
      external.addEventListener("abort", cancel, { once: true });
      try {
        return await lisImageFiles(plan.rows.map(row => row.entry), format, signal, progress, async index => {
          const row = plan.rows[index], { sample, plot } = row.entry;
          let view = row.view;
          const limit = !fitViews?.has(viewKey(sample.id, plot.id)) && !props.overlays(sample, plot)
            ? props.recent(plot.id)
            : undefined;
          if (limit && eligibleWindow(plot.kind)) {
            const data = await recentPlot(sample.id, plot.id, limit);
            signal.throwIfAborted();
            if (!validWindow(view, limit, data)) throw Error("Invalid plot window");
            view = { ...view, data };
          }
          return await new Promise<Blob>((resolve, reject) => {
            const abort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, { once: true });
            setJob({
              entry: row.entry, view, format, width: 420, scale: 3,
              finish(blob) {
                signal.removeEventListener("abort", abort);
                if (blob) resolve(blob);
                else reject(Error("Could not draw report plot"));
              },
            });
          });
        }, zip);
      } finally {
        external.removeEventListener("abort", cancel);
        if (operation.current === control) {
          operation.current = undefined;
          setJob(undefined);
        }
      }
    },
  }));
  return job ? <PlotImageStage key={job.entry.key} job={job} settings={props} /> : null;
}
