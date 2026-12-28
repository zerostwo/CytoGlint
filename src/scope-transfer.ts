import { parseReportPlotOptions, type ReportPlotOptions } from "./report-plot-options.ts";
import { reportGateKey, reportPlotKey } from "./report-bindings.ts";
import { parseReportTemplate, type ReportItem, type ReportLayout } from "./report-layout.ts";
import { applyReport, copyReport, fileReport, type ReportClip } from "./report-transfer.ts";
import { archiveLayout, type ArchivedReports, type ReportBook } from "./report-library.ts";
import { spilloverSource, spilloverSources } from "./report-spillover.ts";
import type { Sample, Workspace } from "./types";

export type ScopeKind = "specimen" | "file";
export type ScopeTube = Readonly<{ id: string; name: string; index: number }>;
export type ScopeClip = Readonly<Omit<ReportClip, "links"> & {
  kind: ScopeKind;
  appearance?: ReportPlotOptions;
  tubes: readonly ScopeTube[];
}>;
type Owner = { id: string; name: string; index: number; links: NonNullable<ReportClip["links"]> };
const format = "flowforge-scope-report-v1";
type Transfer = {
  format: typeof format;
  appearance?: ReportPlotOptions;
  kind: ScopeKind;
  name: string;
  layout: ReportLayout;
  owners: Owner[];
};
type Mapping = { from: string; to: string; sourceId: string; targetId: string; index: number };
export type ArchivedScopeReports = Omit<ArchivedReports, "items"> & {
  items: (ArchivedReports["items"][number] & { kind: ScopeKind })[];
};

const missingPrefix = "@unavailable:";
const kindOf = (key: string): ScopeKind => (key === "@file" ? "file" : "specimen");
const label = (s: Sample) => s.display_name || s.name || s.id;
function valid(value: unknown): asserts value {
  if (!value) throw Error("Invalid report binding");
}
function nonempty(v: unknown): v is string {
  return typeof v === "string" && !!v.trim() && v.length <= 5000;
}
function tuple(key: string) {
  const parts = JSON.parse(key);
  valid(Array.isArray(parts) && JSON.stringify(parts) === key);
  return parts;
}

// Resolve by tree identity, never by specimen or tube name. A hole would shift
// every subsequent position in the template, so reject the whole destination.
export function scopeMembers(w: Workspace, key: string): Sample[] {
  const samples = new Map(w.samples.map((s) => [s.id, s]));
  if (
    samples.size !== w.samples.length ||
    w.samples.some((s) => !nonempty(s.id) || s.id.startsWith(missingPrefix))
  )
    return [];
  if (key === "@file") return w.samples.slice();
  const nodes = w.experiment_hierarchy?.nodes ?? [];
  const hits = nodes.filter((n) => n.id === key);
  if (!nonempty(key) || hits.length !== 1 || hits[0].kind !== "specimen") return [];
  const ids = hits[0].sample_ids;
  const unique = new Set(ids);
  if (
    unique.size !== ids.length ||
    ids.some((id) => !samples.has(id)) ||
    nodes.some((n) => n !== hits[0] && n.kind === "specimen" && n.sample_ids.some((id) => unique.has(id)))
  )
    return [];
  return ids.map((id) => samples.get(id)!);
}

function members(w: Workspace, key: string, zh: boolean) {
  const result = scopeMembers(w, key);
  if (!result.length)
    throw Error(zh ? "报告范围缺失或没有可用样本。" : "Missing report scope or no available samples.");
  return result;
}

function grouped(layout: ReportLayout) {
  const result = new Map<string, ReportItem[]>();
  for (const item of layout.pages.flat()) {
    if (!item.ownerId) continue;
    let items = result.get(item.ownerId);
    if (!items) result.set(item.ownerId, (items = []));
    items.push(item);
  }
  return result;
}

// An empty specimen may still own a document after its last sample moved.
export function hasReportScope(w: Workspace, key: string) {
  if (key === "@file") return true;
  const matches = w.experiment_hierarchy?.nodes.filter((n) => n.id === key);
  return !!(nonempty(key) && matches?.length === 1 && matches[0].kind === "specimen");
}

// Never rebind a missing object to the current active sample. On disk a
// reserved owner keeps its text, position and object keys editable. Even if a
// future project reuses an ID it cannot revive this orphan automatically.
function bindings(layout: ReportLayout, samples: Sample[], mode: "archive" | "read" | "count") {
  const lookup = new Map(samples.map((s) => [s.id, s]));
  let count = 0;
  for (const [id, items] of grouped(layout)) {
    const sample = lookup.get(id);
    const orphan = id.startsWith(missingPrefix);
    if (mode === "read" && !orphan) valid(sample);
    const plots = new Set(sample?.plots.map((p) => reportPlotKey(id, p.id)));
    const gates = new Set(sample?.gates.map((g) => reportGateKey(id, g.id, g.parent_id)));
    for (const item of items) {
      let missing = !sample;
      if (sample && (item.kind === "plot" || item.kind === "plotStats")) {
        if (mode === "read") {
          const parts = tuple(item.text);
          valid(parts.length === 2 && parts[0] === id && nonempty(parts[1]));
        }
        missing = !plots.has(item.text);
      } else if (sample && item.gateRows) {
        if (mode === "read")
          for (const key of item.gateRows) {
            const parts = tuple(key);
            valid(
              parts.length === 3 &&
                parts[0] === id &&
                nonempty(parts[1]) &&
                (parts[2] === null || nonempty(parts[2])),
            );
          }
        missing = item.gateRows.some((k) => !gates.has(k));
      } else if (sample && item.kind === "fit") {
        try {
          const parts = tuple(item.text);
          const [session, owner, fit, gate, channel, model] = parts;
          valid(
            parts.length === 6 &&
              owner === id &&
              [session, fit, model].every(nonempty) &&
              (gate === null || nonempty(gate)) &&
              Number.isInteger(channel),
          );
          missing = (gate !== null && !sample.gates.some((g) => g.id === gate)) || !sample.channels[channel];
        } catch {
          if (mode === "read") valid(false);
          missing = true;
        }
      }
      if (missing) {
        ++count;
        if (mode !== "count" && !orphan) item.ownerId = (missingPrefix + id).slice(0, 1024);
      }
    }
  }
  return count;
}

export function unavailableScopeItems(w: Workspace, key: string, layout: ReportLayout): number {
  const samples=scopeMembers(w,key);
  let missing=bindings(layout,samples,"count");
  if (layout.pages.some(page=>page.some(item=>item.matrixRef))) {
    // Count unresolvable references without permanently orphaning a sample
    // that can become eligible again after a pending calculation.
    const owners=new Set(samples.map(s=>s.id));
    const sources=key==="@file" ? spilloverSources(w,samples).sources : [];
    for (const page of layout.pages) for (const item of page) {
      if (item.matrixRef && item.ownerId && owners.has(item.ownerId) && !spilloverSource(sources,item)) missing++;
    }
  }
  return missing;
}

// Project pages can reuse a logo on every sheet. Validate and serialize
// references without expanding a shared image into a large temporary string.
function projectLayout(doc: ArchivedReports["items"][number]["layout"], picture: (value: string) => string) {
  valid(Array.isArray(doc.pages) && doc.pages.length <= 200);
  const pages = doc.pages.map((page) => {
    valid(Array.isArray(page) && page.length <= 120);
    return page.map((item) =>
      item.kind === "picture" ? { ...item, text: "data:image/png;base64,AA==" } : item,
    );
  });
  const result = parseReportTemplate(JSON.stringify({ ...doc, pages }), "scope");
  result.pages.forEach((page, i) =>
    page.forEach((item, j) => {
      if (item.kind === "picture") item.text = picture(doc.pages[i][j].text);
    }),
  );
  return result;
}
function validImage(src: string) {
  return (
    typeof src === "string" &&
    src.length <= 16_000_000 &&
    /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(src)
  );
}

export function archiveScopeReports(w: Workspace, docs: ReportBook): ArchivedScopeReports | undefined {
  const items: ArchivedScopeReports["items"] = [];
  const pics = new Map<string, number>();
  for (const [id, doc] of docs) {
    const samples = scopeMembers(w, id);
    if (!hasReportScope(w, id)) continue;
    const layout = projectLayout(doc, (src) => {
      if (!pics.has(src)) {
        valid(validImage(src));
        pics.set(src, pics.size);
      }
      return "@" + pics.get(src);
    });
    valid(id === "@file" || !layout.pages.some(page=>page.some(item=>item.kind==="audit" || item.matrixRef)));
    bindings(layout, samples, "archive");
    const pages = layout.pages.map((page) => page.map(({ id: _, ...item }) => item));
    items.push({ id, kind: kindOf(id), layout: archiveLayout(layout,pages) });
  }
  if (items.length) return { version: 1, items, ...(pics.size ? { pictures: [...pics.keys()] } : {}) };
}

export function readScopeReports(w: Workspace, raw: unknown) {
  const docs = new Map<string, ReportLayout>();
  if (raw === undefined) return { docs, skipped: 0 };
  const data = raw as ArchivedScopeReports;
  if (data?.version !== 1 || !Array.isArray(data.items)) return { docs, skipped: 1 };
  const counts = new Map<string, number>();
  for (const row of data.items) counts.set(row?.id, (counts.get(row?.id) ?? 0) + 1);
  const pictures = Array.isArray(data.pictures)
    ? data.pictures.map((src) => (validImage(src) ? src : undefined))
    : [];
  for (const row of data.items) {
    try {
      valid(nonempty(row?.id) && counts.get(row.id) === 1 && kindOf(row.id) === row.kind);
      valid(hasReportScope(w, row.id));
      const samples = scopeMembers(w, row.id);
      const layout = projectLayout(row.layout, (key) => {
        valid(typeof key === "string" && /^@(0|[1-9]\d*)$/.test(key));
        const text = pictures[Number(key.slice(1))];
        valid(text);
        return text;
      });
      valid(row.id === "@file" || !layout.pages.some(page=>page.some(item=>item.kind==="audit" || item.matrixRef)));
      bindings(layout, samples, "read");
      docs.set(row.id, layout);
    } catch {
      /* Keep valid sibling reports. */
    }
  }
  return { docs, skipped: data.items.length - docs.size };
}

// Reuse single-tube compatibility checks as a group, so two source plots
// cannot resolve to the same target plot. Original pages and z-order stay put.
function single(layout: ReportLayout, items: ReportItem[]) {
  const pages: ReportItem[][] = [];
  for (let i = 0; i < items.length; i += 120)
    pages.push(items.slice(i, i + 120).map(({ ownerId: _, ...r }) => r));
  return { ...layout, pages };
}

function portable(layout: ReportLayout, zh: boolean) {
  if (layout.pages.some(page=>page.some(item=>item.kind==="audit")))
    throw Error(zh ? "审计表的行范围只适用于原文件，请先移除审计表。" : "Audit row ranges are specific to this file. Remove the audit table before transfer.");
  if (layout.pages.some(page => page.some(item => item.matrixRef)))
    throw Error(zh ? "手动插入的自动补偿矩阵仅在当前项目有效。请用自动排版选项转移。"
      : "Manually inserted auto compensation belongs to this project. Transfer the auto layout option instead.");
  if (layout.pages.some((page) => page.some((item) => item.kind === "table" || item.kind === "fit")))
    throw Error(
      zh
        ? "请先移除依赖原项目的统计表或拟合，再复制或导出。"
        : "Remove project-specific tables and fits before copying or exporting.",
    );
}
function invalid(zh: boolean): never {
  throw Error(
    zh
      ? "请检查标本或文件报告模板、样本绑定及大小（最多 16 MB）。"
      : "Check the specimen or file report template, sample bindings and size (16 MB maximum).",
  );
}
function build(doc: ReportLayout, w: Workspace, key: string, zh: boolean): Transfer {
  const samples = members(w, key, zh);
  let layout: ReportLayout;
  try {
    layout = parseReportTemplate(JSON.stringify(doc), "scope");
  } catch {
    invalid(zh);
  }
  portable(layout, zh);
  const groups = grouped(layout);
  const owners: Owner[] = [];
  samples.forEach((sample, index) => {
    const items = groups.get(sample.id);
    if (!items) return;
    try {
      const { links } = copyReport(single(layout, items), sample, zh);
      owners.push({ id: sample.id, name: label(sample), index, links: links! });
    } catch (e) {
      throw Error("#" + (index + 1) + " · " + label(sample) + " · " + (e as Error).message);
    }
  });
  if (owners.length !== groups.size)
    throw Error(zh ? "报告引用了范围外的样本。" : "The report refers to a sample outside its scope.");
  const tree = w.experiment_hierarchy;
  const name =
    key === "@file"
      ? tree?.name || (zh ? "实验文件" : "Experiment file")
      : tree!.nodes.find((n) => n.id === key)!.name;
  return { format, kind: kindOf(key), name, layout, owners };
}

function verify(owner: Owner, items: ReportItem[]) {
  valid(nonempty(owner.id) && nonempty(owner.name) && Number.isSafeInteger(owner.index) && owner.index >= 0);
  const { plots, gates } = owner.links;
  valid(Array.isArray(plots) && Array.isArray(gates));
  const gateKeys = new Set<string>(),
    gateIds = new Set<string>(),
    plotKeys = new Set<string>();
  for (const g of gates) {
    valid(
      nonempty(g.id) &&
        !gateIds.has(g.id) &&
        typeof g.name === "string" &&
        (g.parent_id === null || nonempty(g.parent_id)) &&
        (g.available === undefined || typeof g.available === "boolean"),
    );
    gateKeys.add(reportGateKey(owner.id, g.id, g.parent_id));
    gateIds.add(g.id);
  }
  for (const p of plots) {
    const parts = tuple(p.key),
      axes = tuple(p.axes);
    valid(
      parts.length === 2 &&
        parts[0] === owner.id &&
        nonempty(parts[1]) &&
        !plotKeys.has(p.key) &&
        typeof p.name === "string" &&
        typeof p.available === "boolean" &&
        (p.gate === null || nonempty(p.gate)) &&
        axes.length === 3 &&
        typeof axes[0] === "string",
    );
    plotKeys.add(p.key);
  }
  for (const item of items) {
    if (item.kind === "plot" || item.kind === "plotStats") valid(plotKeys.has(item.text));
    if (item.gateRows) valid(item.gateRows.every((k) => gateKeys.has(k)));
  }
}

function parse(raw: string, zh: boolean): Transfer {
  let t: Transfer;
  try {
    valid(typeof raw === "string" && raw.length <= 16_000_000);
    t = JSON.parse(raw);
    valid(
      t.format === format &&
        (t.kind === "file" || t.kind === "specimen") &&
        nonempty(t.name) &&
        Array.isArray(t.owners),
    );
    if (t.appearance !== undefined) {
      const appearance = parseReportPlotOptions(t.appearance);
      valid(appearance);
      t.appearance = appearance;
    }
    t.layout = parseReportTemplate(JSON.stringify(t.layout), "scope");
    const groups = grouped(t.layout);
    valid(groups.size === t.owners.length);
    let last = -1;
    for (const owner of t.owners) {
      const items = groups.get(owner.id);
      valid(items && owner.index > last);
      verify(owner, items);
      groups.delete(owner.id);
      last = owner.index;
    }
  } catch {
    invalid(zh);
  }
  portable(t.layout, zh);
  return t;
}

function snapshot(t: Transfer, raw: string, zh: boolean, sourceId?: string): ScopeClip {
  if (raw.length > 16_000_000) invalid(zh);
  const dynamic = (s: string) => s.replace(/\{(?:reportTitle|experiment|sampleCount)\}/g, "");
  const layout = t.layout;
  const pages = layout.pages.map((page) =>
    page.map(({ ownerId: _, ...item }) =>
      item.kind === "text" ? { ...item, text: dynamic(item.text) } : item,
    ),
  );
  const { staticContent } = fileReport(
    JSON.stringify({ ...layout, header: dynamic(layout.header), footer: dynamic(layout.footer), pages }),
    zh,
  );
  const tubes = t.owners.map(({ id, name, index }) => ({ id, name, index }));
  return { ...(t.appearance ? { appearance: t.appearance } : {}), kind: t.kind, name: t.name, pages: layout.pages.length,
    staticContent, sourceId, raw, tubes };
}
export function copyScopeReport(layout: ReportLayout, w: Workspace, key: string, zh: boolean, appearance?: ReportPlotOptions): ScopeClip {
  const t = build(layout, w, key, zh);
  if (appearance) t.appearance = appearance;
  return snapshot(t, JSON.stringify(t), zh, key);
}
export function exportScopeReport(layout: ReportLayout, w: Workspace, key: string, zh: boolean): string {
  return copyScopeReport(layout, w, key, zh).raw;
}
export function fileScopeReport(raw: string, zh: boolean): ScopeClip {
  return snapshot(parse(raw, zh), raw, zh);
}

export function previewScopeReport(clip: ScopeClip, w: Workspace, key: string, zh: boolean,
  targetBySource?: ReadonlyMap<string,string>) {
  const t = parse(clip.raw, zh);
  if (t.kind !== clip.kind || t.kind !== kindOf(key))
    throw Error(
      zh ? "标本报告和文件报告不能互换。" : "Specimen and file report templates cannot be interchanged.",
    );
  const samples = members(w, key, zh);
  const groups = grouped(t.layout);
  const rows: Mapping[] = [];
  const destinations = new Map(samples.map(s => [s.id, s]));
  const used = new Set<string>();
  for (const owner of t.owners) {
    const target = targetBySource
      ? destinations.get(targetBySource.get(owner.id) ?? "")
      : samples[owner.index];
    const prefix = "#" + (owner.index + 1) + " · " + owner.name;
    if (!target)
      throw Error(prefix + " · " + (zh ? "目标缺少对应样本。" : "No corresponding target sample."));
    // Distinct report owners must not collapse onto a single destination.
    if (used.has(target.id))
      throw Error(prefix + " · " + (zh ? "目标管重复，请为每个来源选择不同样本。" : "Target used twice. Choose a different sample."));
    used.add(target.id);
    const items = groups.get(owner.id)!;
    // IDs can be reused by unrelated projects. Force semantic matching even
    // when an imported sample happens to have the same local ID.
    const to = target.id === owner.id ? { ...target, id: "@target:" + target.id } : target;
    try {
      const raw = JSON.stringify(single(t.layout, items));
      const result = applyReport({ ...clip, raw, sourceId: owner.id, links: owner.links }, to, zh);
      result.pages.flat().forEach((item, i) => {
        if (to !== target) {
          if (item.kind === "plot" || item.kind === "plotStats")
            item.text = reportPlotKey(target.id, tuple(item.text)[1]);
          if (item.gateRows)
            item.gateRows = item.gateRows.map((k) => {
              const [, gate, parent] = tuple(k);
              return reportGateKey(target.id, gate, parent);
            });
        }
        Object.assign(items[i], item, { ownerId: target.id });
      });
    } catch (e) {
      throw Error(prefix + " → " + label(target) + " · " + (e as Error).message);
    }
    rows.push({
      from: owner.name,
      to: label(target),
      sourceId: owner.id,
      targetId: target.id,
      index: owner.index,
    });
  }
  return { layout: t.layout, rows, extra: samples.length - rows.length };
}

export function applyScopeReport(clip: ScopeClip, w: Workspace, key: string, zh: boolean): ReportLayout {
  return previewScopeReport(clip, w, key, zh).layout;
}
