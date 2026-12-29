import { useEffect, useRef, type DragEvent } from "react";
import type { Workspace } from "./types";
import type { ReportInsert } from "./report-insert";
import { reportDestinations, type ReportTarget } from "./report-drop";

const mime = "application/x-flow-report-object";
const rows = "[data-tree-report],[data-tree-scope]";

function origin(e: DragEvent<HTMLElement>): ReportInsert | undefined {
  const node = e.target as HTMLElement;
  // Only a draggable tube matrix can supply this object. Aggregate and
  // specimen controls have distinct semantics and no tube handle here.
  const matrix = node.closest<HTMLButtonElement>(".tree-matrix button[draggable=true]");
  if (matrix && !matrix.disabled && e.currentTarget.contains(matrix)) {
    const sampleId = matrix.closest(".tree-matrix")?.querySelector<HTMLElement>("[data-tree-compensation]")?.dataset.treeCompensation;
    if (sampleId) return { kind: "matrix", sampleId };
  }
  const source = node.closest<HTMLElement>(".experiment-plot,.experiment-gate") ??
    node.closest(".plot-focus[draggable=true]")?.closest<HTMLElement>(".plot-tile");
  if (!source || !e.currentTarget.contains(source)) return;
  const { sampleId, plotId, gateId } = source.dataset;
  if (!sampleId) return;
  if (gateId) return { kind: "gates", gateId, sampleId };
  if (plotId) return { kind: e.altKey ? "plotStats" : "plot", plotId, sampleId };
}

function destination(button: HTMLButtonElement, allowed: ReportTarget[]) {
  return allowed.find(t => !button.disabled &&
    t.id === (t.type === "sample" ? button.dataset.treeReport : button.dataset.treeScope));
}

type Drag = {
  workspace: Workspace;
  item: ReportInsert;
  allowed: ReportTarget[];
  targets: HTMLButtonElement[];
  session: object;
  token: string;
};

// Observe the existing title and tree gestures without changing their ordinary
// destinations. Only a report row can take this gesture over. The transferred
// value is an opaque per-drag marker; all source identities stay in memory.
export function useReportDrop(
  workspace: Workspace | null | undefined, session: object,
  open: (target: ReportTarget, item: ReportInsert) => void,
) {
  const active = useRef<Drag | undefined>(undefined);
  const serial = useRef(0);
  function finish() {
    for (const row of active.current?.targets ?? []) delete row.dataset.reportDrop;
    active.current = undefined;
  }
  useEffect(() => finish, [workspace, session]);

  function start(e: DragEvent<HTMLElement>) {
    finish();
    if (!workspace) return;
    const item = origin(e);
    if (!item) return;
    const allowed = reportDestinations(workspace, item);
    if (!allowed.length) return;
    const token = String(++serial.current);
    const targets = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(rows))
      .filter(row => destination(row, allowed));
    e.dataTransfer.setData(mime, token);
    active.current = { workspace, session, item, token, allowed, targets };
    for (const row of targets) row.dataset.reportDrop = "ready";
  }

  function handle(e: DragEvent<HTMLElement>, drop: boolean) {
    const drag = active.current;
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>(rows);
    if (!drag || !button || !e.dataTransfer.types.includes(mime)) return;
    // Even a rejected drop must never bubble to an ancestor's template action.
    e.stopPropagation();
    const current = workspace && drag.workspace === workspace && session === drag.session;
    const target = current && destination(button,
      drop ? reportDestinations(workspace, drag.item) : drag.allowed);
    if (!drop) {
      e.dataTransfer.dropEffect = target ? "copy" : "none";
      if (target) {
        e.preventDefault();
        button.dataset.reportDrop = "over";
      }
      return;
    }
    e.preventDefault();
    finish();
    if (!target || e.dataTransfer.getData(mime) !== drag.token) return;
    if (drag.item.kind === "matrix" &&
      e.dataTransfer.getData("application/x-flow-compensation") !== drag.item.sampleId) return;
    const item = e.altKey && drag.item.kind === "plot"
      ? { ...drag.item, kind: "plotStats" as const } : drag.item;
    open(target, item);
  }

  function leave(e: DragEvent<HTMLElement>) {
    const row = (e.target as HTMLElement).closest<HTMLButtonElement>(rows);
    if (row?.dataset.reportDrop === "over" &&
      (!(e.relatedTarget instanceof Node) || !row.contains(e.relatedTarget))) row.dataset.reportDrop = "ready";
  }
  return {
    onDragStartCapture: start,
    onDragOverCapture: (e: DragEvent<HTMLElement>) => handle(e, false),
    onDropCapture: (e: DragEvent<HTMLElement>) => handle(e, true),
    onDragLeaveCapture: leave,
    onDragEndCapture: finish,
  };
}
