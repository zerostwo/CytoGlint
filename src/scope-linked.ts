import { hasStaticText } from "./report-transfer.ts";
import { parseReportTemplate, type ReportLayout } from "./report-layout.ts";
import { choicesFor, type LinkSlot, type LinkTarget } from "./report-link.ts";
import { parseReportPlotOptions, type ReportPlotOptions } from "./report-plot-options.ts";
import {
  exportScopeObjects,
  isScopeObjects,
  objectPlan,
  resolveScopeObjects,
  type ObjectPlan,
} from "./scope-objects.ts";
import type { ScopeClip } from "./scope-transfer";
import type { Sample } from "./types";

// A complete template wraps the portable objects with page settings and
// preserves even blank first and last sheets. No local fit or view ID travels.
export const linkedTemplate = "flowforge-scope-report-v2";
export type LinkedClip = ScopeClip & {
  plan: ObjectPlan;
  frame: ReportLayout;
  before: number;
};
export type Catalog = ReadonlyMap<string, LinkTarget[]>;
export type ResultChoices = ReadonlyMap<string, ReadonlyMap<string, LinkTarget>>;
export type ScopeResults = {
  catalogs: ReadonlyMap<string, Catalog>;
  choices: ResultChoices;
  embed?: boolean;
};
export type ResultRow = {
  id: string;
  source: string;
  slot: LinkSlot;
  candidates: LinkTarget[];
  pick?: LinkTarget;
};
export const hasResults = (layout?: ReportLayout) =>
  layout?.pages.some((page) => page.some((item) => !!item.matrixRef || item.kind === "fit" || item.kind === "table"));
function valid(ok: unknown, zh: boolean): asserts ok {
  if (!ok)
    throw Error(zh ? "请检查模板页面和关联结果。" : "Check the template pages and linked results.");
}
const empty = (n: number) => Array.from({ length: n }, () => []);
export function readLinked(raw: string, zh: boolean): LinkedClip {
  valid(new TextEncoder().encode(raw).length <= 16_000_000, zh);
  const file = JSON.parse(raw);
  const { format, kind, name, objects, frame, before, after } = file;
  valid(
    format === linkedTemplate &&
      (kind === "specimen" || kind === "file") &&
      typeof name === "string" &&
      name.trim() &&
      name.length <= 5000 &&
      frame &&
      frame.pages === undefined &&
      [before, after].every((n) => Number.isSafeInteger(n) && n >= 0 && n < 200),
    zh,
  );
  const parsed = parseReportTemplate(JSON.stringify({ ...frame, pages: [[]] }), "scope");
  const appearance = parseReportPlotOptions(file.appearance);
  valid(file.appearance === undefined || appearance, zh);
  const data = JSON.stringify(objects);
  valid(data && isScopeObjects(data), zh);
  const plan = objectPlan(data, zh);
  valid(!plan.fileOnly || kind==="file",zh);
  const pages = before + plan.order.length + after;
  valid(
    pages <= 200 &&
      plan.parts.some((p) => p.slots.length) &&
      plan.parts.every((p) => JSON.parse(p.raw).landscape === parsed.landscape),
    zh,
  );
  const tubes = plan.parts.map(({ id, name, index }) => ({ id, name, index }));
  valid(
    objects.groups.every((g: { objects: ReportLayout }) =>
      g.objects.pages.every((page) => page.every((item) => typeof item.text === "string")),
    ),
    zh,
  );
  const content: ReportLayout = {
    ...parsed,
    pages: objects.groups.flatMap((g: { objects: ReportLayout }) => g.objects.pages),
  };
  const staticContent = hasStaticText(content, true);
  return { name, kind, raw, tubes, plan, pages, before, frame: parsed, appearance, staticContent };
}

export function makeLinked(
  layout: ReportLayout,
  samples: Sample[],
  key: string,
  name: string,
  catalog: Catalog,
  zh: boolean,
  appearance?: ReportPlotOptions,
): LinkedClip {
  const { pages, ...frame } = parseReportTemplate(JSON.stringify(layout), "scope");
  const before = pages.findIndex((p) => p.length);
  valid(before >= 0, zh);
  let end = pages.length;
  while (!pages[end - 1].length) end--;
  const rows = pages.slice(before, end);
  const objects = JSON.parse(
    exportScopeObjects(
      { rows, first: rows[0][0].id, page: 0 },
      layout.landscape,
      samples,
      zh,
      (s) => catalog.get(s.id) ?? [], key==="@file",
    ),
  );
  const raw = JSON.stringify(
    {
      format: linkedTemplate,
      kind: key === "@file" ? "file" : "specimen",
      name,
      frame,
      appearance,
      objects,
      before,
      after: pages.length - end,
    },
    (k, v) => (k === "id" ? undefined : v),
  );
  return { ...readLinked(raw, zh), sourceId: key };
}

// A result is selected within one source tube in one destination report.
// Recheck identity against the live catalog, never an old numeric dropdown index.
export function resultRows(
  clip: LinkedClip,
  choices: ReadonlyMap<string, string>,
  catalog?: Catalog,
  selected?: ReadonlyMap<string, LinkTarget>,
): ResultRow[] {
  return clip.plan.parts.flatMap((part) => {
    const targets = catalog?.get(choices.get(part.id) ?? "") ?? [];
    return choicesFor(part.slots, targets).map((candidates, i) => {
      const id = part.id + "-" + i;
      const pick = selected?.get(id);
      return {
        id,
        source: part.id,
        slot: part.slots[i],
        candidates,
        pick: pick && candidates.includes(pick) ? pick : undefined,
      };
    });
  });
}
export function bindLinked(
  clip: LinkedClip,
  samples: Sample[],
  choices: ReadonlyMap<string, string>,
  results: ResultRow[],
  zh: boolean,
  embed=false,
): ReportLayout {
  const ids = clip.tubes.map((t) => choices.get(t.id));
  const allowed = new Set(samples.map((s) => s.id));
  if (ids.some((id) => !id || !allowed.has(id)))
    throw Error(zh ? "请补全对应样本。" : "Choose a target for every sample.");
  if (new Set(ids).size !== ids.length)
    throw Error(zh ? "目标管重复，请分别选择。" : "Target used twice. Choose different samples.");
  if (results.some(r=>r.slot.description.kind==="matrix" && !r.candidates.length))
    throw Error(zh ? "请检查自动补偿来源和通道顺序。" : "Check the auto compensation source and detector order.");
  if (results.some((r) => !r.candidates.length))
    throw Error(
      zh
        ? "没有匹配的拟合或链接表。请检查通道、门和列。"
        : "No matching fit or linked table. Check the channel, gate and columns.",
    );
  if (results.some((r) => !r.pick))
    throw Error(zh ? "请选择对应的结果。" : "Select the corresponding results.");
  const picks = clip.plan.parts.map((part, i) => ({
    id: ids[i]!,
    links: results.filter((r) => r.source === part.id).map((r) => r.pick!),
  }));
  const { rows } = resolveScopeObjects(clip.plan, samples, picks, true, zh, clip.kind==="file");
  // Linking stays explicit. Embedding stores only the chosen target view's
  // validated settings, bound to its roster, never its values or its view ID.
  if (embed) {
    const refs = new Map<string,LinkTarget>();
    for (const {pick} of results) {
      if (pick?.kind!=="table") continue;
      valid(pick.independent?.settings,zh);
      refs.set(pick.binding.uid!,pick);
    }
    for (const item of rows.flat()) {
      if (!item.table) continue;
      const target=refs.get(item.table.uid!);
      valid(target?.kind==="table" && target.binding.scope===item.table.scope && target.independent,zh);
      item.table=target.independent;
    }
  }
  const pages = [...empty(clip.before), ...rows, ...empty(clip.pages - clip.before - rows.length)];
  return parseReportTemplate(JSON.stringify({ ...clip.frame, pages }), "scope");
}
