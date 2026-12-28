import type { StoredFit } from "./fit-record";
import type { ViewIndex } from "./fit-views";
import type { Workspace } from "./types";
import { reportPlotKey, scopeEditTarget } from "./report-bindings.ts";

type Target =
  | { reason: "ready"; sampleId: string; plotId: string }
  | { reason: "missing" | "ambiguous" };

// A standalone result stores a reviewed record, not a plot ID. A duplicated
// tile can share that record. Never guess by plot title, channel or order.
export function reportFitSource(
  views: ViewIndex | undefined,
  record: StoredFit | undefined,
  workspace: Workspace | undefined,
  owner: string | undefined,
): Target {
  if (!record?.linkId || !workspace || !views || !owner ||
      record.input.sample_id !== owner || record.status !== "ok") return { reason: "missing" };
  const matches = Array.from(views.values()).filter(v =>
    v.sample === owner && v.link === record.linkId && v.record.id === record.id);
  if (matches.length > 1) return { reason: "ambiguous" };
  const view = matches[0];
  if (!view || view.record.status !== "ok" || view.record.linkId !== record.linkId ||
      view.record.input.sample_id !== owner || view.record.input.gate_id !== record.input.gate_id ||
      view.record.input.kind !== record.input.kind || view.record.input.channel !== record.input.channel ||
      view.record.source.signature !== record.source.signature ||
      views.get(reportPlotKey(owner, view.plot)) !== view ||
      !scopeEditTarget(workspace, new Set([owner]), owner, view.plot)) return { reason: "missing" };
  return { reason: "ready", sampleId: owner, plotId: view.plot };
}
