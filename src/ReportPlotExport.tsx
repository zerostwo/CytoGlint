import { useLayoutEffect } from "react";
import { Images } from "lucide-react";
import type { Workspace } from "./types";
import {
  currentReportPlots,
  rememberReportPlots,
  type ReportOrigin,
  type ReportPlot,
  type ReportPlotExport,
} from "./report-plot-list";

export default function ReportPlotExport({
  workspace,
  session,
  origin,
  ownerIds,
  items,
  onExportPlots,
  enabled,
  zh,
}: {
  workspace: Workspace;
  session?: object;
  origin?: ReportOrigin;
  ownerIds: string[];
  items: ReportPlot[];
  onExportPlots?: ReportPlotExport;
  enabled: boolean;
  zh: boolean;
}) {
  const current = enabled ? currentReportPlots(workspace, items) : [];
  // Document coordinates, text edits and unrelated UI state are not selection
  // changes. Register only a completed, active report and its actual captures.
  const key = JSON.stringify([ownerIds, current]);
  useLayoutEffect(() => {
    if (session && origin && enabled) rememberReportPlots(session, workspace, origin, ownerIds, current);
  }, [session, workspace, origin, enabled, key]);
  if (!onExportPlots) return null;
  const label = zh ? "导出图…" : "Export plots…";
  return (
    <button
      className="report-export-plots"
      disabled={!current.length}
      title={
        current.length
          ? label + " (" + current.length + ")"
          : zh
            ? "报告中没有可导出的图"
            : "No available plots in this report"
      }
      onClick={() => {
        if (current.length) onExportPlots(current);
      }}
    >
      <Images size={14} />
      {label}
    </button>
  );
}
