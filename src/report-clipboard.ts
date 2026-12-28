// The structured clipboard belongs to one open experiment. It is never part
// of the project, the Office clipboard, or a browser storage area.
import { applyReport, copyReport, type ReportClip } from "./report-transfer.ts";
import { reportFormat, type ReportLayout } from "./report-layout.ts";
import type { ReportSelection } from "./report-objects.ts";
import type { Sample } from "./types";

type Context = { session: object; scope?: string; snapshot?: { sha: string; library?: { sd: string } } };
type Clip = {
  key: string;
  name: string;
  count: number;
  landscape: boolean;
  selection: ReportSelection;
  sampleId?: string;
  linked?: ReportClip;
  portable?: string;
};
const clips = new WeakMap<object, Clip>();
const projectKey = (context: Context) =>
  JSON.stringify([context.scope, context.snapshot?.sha, context.snapshot?.library?.sd]);

export function reportClipboard(context: Context) {
  const clip = clips.get(context.session);
  return clip?.key === projectKey(context) ? clip : undefined;
}

const free = (kind: string) => ["picture", "box", "line", "vertical"].includes(kind);

export function copySelection(
  context: Context, selection: ReportSelection, landscape: boolean, name: string,
  source: Sample | undefined, zh: boolean, portable?: string,
) {
  const count = selection.rows.reduce((n, page) => n + page.length, 0);
  if (!count) return false;
  clips.delete(context.session);
  const clip: Clip = { key: projectKey(context), name, count, landscape, portable,
    selection: structuredClone(selection), sampleId: source?.id };
  if (source && selection.rows.some(page => page.some(r => !free(r.kind)))) {
    const layout: ReportLayout = {
      format: reportFormat, landscape, header: "", footer: "", pages: selection.rows,
    };
    // Check all sample references before a cut can remove even one item.
    clip.linked = copyReport(layout, source, zh);
  }
  clips.set(context.session, clip);
  return true;
}

export function resolveSelection(
  clip: Clip, target: Sample, scopeKey: string | undefined, owner: (id: string) => Sample | undefined,
  zh: boolean, confirmTarget: (source: string, target: Sample) => boolean,
): ReportSelection | undefined {
  const selection = structuredClone(clip.selection);
  const fail = () => {
    throw Error(zh ? "请在包含原样本的报告中粘贴。" : "Paste in a report containing the original sample.");
  };
  const bound = selection.rows.flat().filter(r => !free(r.kind));
  if (!bound.length) return selection;
  if (clip.linked) {
    const next = scopeKey ? owner(clip.sampleId!) : owner(target.id);
    if (!next) return fail();
    const mapped = applyReport(clip.linked, next, zh);
    if (next.id !== clip.sampleId && bound.some(r => r.kind !== "text" || r.text.includes("{")) &&
        !confirmTarget(clip.name, next)) return;
    // The layout parser allocates fresh IDs. Keep the anchor until pasteObjects
    // assigns the final IDs and positions the entire selection in one edit.
    selection.rows = mapped.pages.map((rows, i) => rows.map((item, j) => ({
      ...item, id: selection.rows[i][j].id, ...(scopeKey ? { ownerId: next.id } : {}),
    })));
    return selection;
  }
  // Scoped reports already carry explicit owner IDs. Never fall back to the
  // insertion selector. Preflight the whole group before changing the draft.
  const groups = new Map<Sample, typeof bound>();
  for (const item of bound) {
    if ((item.kind === "audit" || item.matrixRef) && scopeKey !== "@file") return fail();
    if (item.kind === "audit") continue;
    const source = item.ownerId && owner(item.ownerId);
    if (!source) return fail();
    if (!item.matrixRef) {
      const rows = groups.get(source) ?? [];
      const { ownerId: _, ...row } = item;
      rows.push(row);
      groups.set(source, rows);
    }
    if (!scopeKey) {
      if (item.ownerId !== target.id) return fail();
      delete item.ownerId;
    }
  }
  for (const [source, rows] of groups) {
    const pages = [];
    for (let i = 0; i < rows.length; i += 120) pages.push(rows.slice(i, i + 120));
    copyReport({ format: reportFormat, landscape: clip.landscape, header: "", footer: "", pages }, source, zh);
  }
  return selection;
}
