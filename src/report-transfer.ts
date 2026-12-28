import { bindLinks, encodeLink, inspectLinks, linkFormat, fileLinkFormat, type LinkTarget } from "./report-link.ts";
// Whole sample reports have their own in-session clipboard. It holds the
// layout and reference identities only, never captures or sample results.
import { scopeLayout, type ScopeOptions } from "./scope-layout.ts";
import { selectedAutomaticLayout } from "./report-selection.ts";
import { reportView } from "./report-batch.ts";
import { populations, type Source } from "./PlotStatisticsData.ts";
import { bindReport, reportGateKey, reportPlotKey } from "./report-bindings.ts";
import { parseReportTemplate, reportFormat, type ReportLayout } from "./report-layout.ts";
import { originalFields } from "./report-fields.ts";
import { annotationColumn } from "./annotation-fields.ts";
import type { Gate, Sample, Workspace } from "./types";

type Node = Pick<Gate, "id" | "name" | "parent_id" | "available">;
type Plot = { key: string; name: string; axes: string; gate: string | null; available: boolean };
type Links = { gates: Node[]; plots: Plot[] };
type Gates = ReturnType<typeof gateIndex>;
type Indexed = { gates: Gates; plots: Plot[] };
export type ReportClip = Readonly<{
  name: string;
  sourceId?: string;
  pages: number;
  staticContent: boolean;
  raw: string;
  links?: Links;
}>;

function fail(zh: boolean, en: string, cn: string): never {
  throw Error(zh ? cn : en);
}

function parse(raw: string, zh: boolean) {
  try {
    return parseReportTemplate(raw);
  } catch {
    fail(
      zh,
      "Choose a valid CytoGlint report template under 16 MB.",
      "请选择有效的 CytoGlint 报告模板，大小不超过 16 MB。",
    );
  }
}

const fields = new Set([
  "sample",
  "events",
  "location",
  "page",
  "pages",
  "sampleId",
  "source",
  "plate",
  "well",
  "software",
  ...originalFields.map(([id]) => id),
]);
function literal(text: string) {
  const rest = text.replace(/\{([^{}]+)\}/g, (match, id) =>
    fields.has(id) || annotationColumn(id) ? "" : match,
  );
  return /[\p{L}\p{N}]/u.test(rest);
}

export function hasStaticText(layout: ReportLayout, scoped=false) {
  const fixed = (text:string) => literal(scoped ? text.replace(/\{(?:reportTitle|experiment|sampleCount|specimen)\}/g,"") : text);
  return (
    fixed(layout.header) ||
    (!["FlowForge   ·   {page} / {pages}", "CytoGlint   ·   {page} / {pages}"].includes(layout.footer) && fixed(layout.footer)) ||
    Object.values(layout.bands ?? {}).some(items => items.some(item =>
      item.kind === "picture" || (item.kind === "text" && fixed(item.text)))) ||
    layout.pages.some((page) =>
      page.some((r) => r.kind === "picture" || (r.kind === "text" && fixed(r.text))),
    )
  );
}

function snapshot(layout: ReportLayout, name: string, links?: Links, sourceId?: string): ReportClip {
  const staticContent = hasStaticText(layout);
  return { name, pages: layout.pages.length, staticContent, sourceId, links, raw: JSON.stringify(layout) };
}

function references(sample: Sample): Links {
  const gates = sample.gates.map(({ id, name, parent_id, available }) => ({
    id,
    name,
    parent_id,
    available,
  }));
  const axis = (i: number) => {
    const c = sample.channels[i];
    return c && c.name ? [c.name, c.label ?? null] : null;
  };
  const plots = sample.plots.map((p) => {
    const x = axis(p.settings.x);
    const y = p.kind === "histogram" ? null : axis(p.settings.y);
    return {
      key: reportPlotKey(sample.id, p.id),
      name: p.name,
      axes: JSON.stringify([p.kind, x, y]),
      gate: p.population_gate_id ?? null,
      available:
        p.visible &&
        p.kind !== "spectrum" &&
        !!x &&
        sample.unavailable_channels?.[p.settings.x] === undefined &&
        (p.kind === "histogram" || (!!y && sample.unavailable_channels?.[p.settings.y] === undefined)),
    };
  });
  return { gates, plots };
}

// Never use ordinal position to resolve names. Each step, including the root,
// must be unique even if a duplicate branch is currently hidden or unavailable.
function gateIndex(rows: Node[]) {
  const ids = new Map<string, Node | undefined>();
  const children = new Map<string, Node | undefined>();
  for (const node of rows) {
    const key = JSON.stringify([node.parent_id, node.name]);
    ids.set(node.id, ids.has(node.id) ? undefined : node);
    children.set(key, children.has(key) ? undefined : node);
  }
  return { rows, ids, children };
}

function indexed({ gates, plots }: Links): Indexed {
  return { gates: gateIndex(gates), plots };
}

function ancestry(gates: Gates, id: string | null): string[] | undefined {
  const seen = new Set<string>(),
    path = [];
  while (id !== null) {
    if (seen.has(id)) return;
    seen.add(id);
    const g = gates.ids.get(id);
    if (!g || g.available === false || !g.name) return;
    path.push(g.name);
    id = g.parent_id;
  }
  return path.reverse();
}

function badGate(zh: boolean): never {
  fail(
    zh,
    "Check missing, unavailable or duplicate gates and their parents.",
    "请核对门及其父级是否缺失、不可用或重名。",
  );
}

function follow(gates: Gates, path: string[], zh: boolean): string | null {
  let parent: string | null = null;
  for (const name of path) {
    const child = gates.children.get(JSON.stringify([parent, name]));
    if (!child || child.available === false || gates.ids.get(child.id) !== child) badGate(zh);
    parent = child.id;
  }
  return parent;
}

function mapGate(from: Gates, to: Gates, id: string | null, zh: boolean) {
  const path = ancestry(from, id);
  if (!path || follow(from, path, zh) !== id) badGate(zh);
  return follow(to, path, zh);
}

function badPlot(zh: boolean): never {
  fail(
    zh,
    "Check plot visibility, channels and population in the report.",
    "请检查报告引用图的可见性、通道和群体。",
  );
}

function ambiguous(zh: boolean): never {
  fail(
    zh,
    "Several plots match. Give them unique names and copy again.",
    "多个图符合条件，请为图设置唯一名称后重新复制。",
  );
}

function valid(links: Indexed, plot: Plot) {
  return plot.available && !!ancestry(links.gates, plot.gate);
}

// A tree command has no canvas for an inactive sample. Build precisely the
// editor's page geometry from the same bound plot views, without rendering
// temporary tiles or changing the active tube.
export function sampleReportLayout(
  workspace: Workspace,
  sample: Sample,
  rules: ScopeOptions,
  plots: { key: string; source: Source }[],
  fits?: string[],
  withStats = true,
): ReportLayout {
  const ordinary = selectedAutomaticLayout(sample, rules.selection,
    rules.plots ? plots.map(p => p.key) : [],
    rules.gates ? sample.gates.length : 0,
    rules.perRow,
    rules.landscape,
    {
      runInfo: rules.runInfo,
      plots: rules.stats && withStats
        ? new Map(plots.map(p => [p.key, populations([p.source]).length]))
        : undefined,
      fits,
    },
  );
  if (rules.matrix || rules.gains || rules.acquisition || rules.signatureInfo || rules.templateInfo || rules.plateInfo) {
    const { doc } = scopeLayout(workspace, [sample], false, rules);
    // Single-tube items already inherit the document owner.
    const pages = doc.pages.map(page => page.map(({ ownerId: _, ...item }) => item));
    if (fits?.length)
      pages.push(...ordinary.pages.map(page => page.filter(r => r.kind === "fit")).filter(page => page.length));
    return { ...doc, pages };
  }
  if (rules.flatGates)
    for (const page of ordinary.pages) for (const item of page)
      if (item.kind === "gates") item.flatGates = true;
  return { ...ordinary, header: rules.header, footer: rules.footer };
}

export function automaticReport(sample: Sample, workspace: Workspace, rules: ScopeOptions): ReportLayout {
  const refs = indexed(references(sample));
  const keys = new Set(refs.plots.filter(p => valid(refs, p)).map(p => p.key));
  const byId = new Map(sample.plots.map(p => [p.id, p]));
  const plots = workspace.plot_views.flatMap(view => {
    if (view.sample_id !== sample.id) return [];
    const plot = byId.get(view.id), key = reportPlotKey(sample.id, view.id);
    return plot && keys.has(key) && reportView(workspace, sample, plot) === view
      ? [{ key, source: { sample, plot, view } }] : [];
  });
  return sampleReportLayout(workspace, sample, rules, plots);
}

export function sampleTemplate(layout: ReportLayout, options: ScopeOptions): ReportLayout {
  return layout.appearance === undefined && options.appearance
    ? { ...layout, appearance: options.appearance } : layout;
}

export function saveSampleTemplate(
  layout: ReportLayout, sample: Sample, zh: boolean, notify: (message: string) => void,
) {
  const raw = JSON.stringify(bindReport(layout, sample, "export"));
  parse(raw, zh);
  const all = layout.pages.flat();
  const notes = [
    all.some(item => item.kind === "fit") &&
      (zh ? "拟合引用需要原项目重算成功。" : "Fit links require a successful refit in the original project."),
    all.some(item => item.kind === "table") &&
      (zh ? "统计表需匹配原实验。临时实验仅限本次会话。"
        : "Tables require the original experiment. Temporary workspaces last for this session."),
  ].filter(Boolean);
  if (notes.length) notify(notes.join(" "));
  const a = document.createElement("a");
  a.download = "CytoGlint-report.json";
  a.href = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

export function copyReport(layout: ReportLayout, sample: Sample, zh: boolean): ReportClip {
  const checked = parse(JSON.stringify(layout), zh);
  const clip = snapshot(
    checked,
    sample.display_name || sample.name || sample.id,
    references(sample),
    sample.id,
  );
  applyReport(clip, sample, zh);
  return clip;
}

export function fileReport(raw: string, zh: boolean): ReportClip {
  return snapshot(parse(raw, zh), zh ? "报告模板文件" : "Report template file");
}

function tuple(text: string): unknown[] {
  try {
    const value = JSON.parse(text);
    if (Array.isArray(value) && JSON.stringify(value) === text) return value;
  } catch {
    /* Not a canonical reference. */
  }
  return [];
}

// v1 exported gate filters contain [id, name, parent_id]. Reconstruct the
// source path only when all referenced ancestors are actually present.
function fileGates(layout: ReportLayout, zh: boolean): Node[] {
  const gates = new Map<string, Node>();
  for (const item of layout.pages.flat()) {
    for (const ref of item.gateRows ?? []) {
      const parts = tuple(ref);
      const [id, name, parent_id] = parts;
      if (
        parts.length !== 3 ||
        typeof id !== "string" ||
        !id ||
        typeof name !== "string" ||
        !name ||
        !(parent_id === null || typeof parent_id === "string")
      )
        badGate(zh);
      const old = gates.get(id);
      if (old && (old.name !== name || old.parent_id !== parent_id)) badGate(zh);
      gates.set(id, { id, name, parent_id });
    }
  }
  return [...gates.values()];
}

function filePlot(key: string, from: Gates, to: Gates, zh: boolean) {
  // A #plot=id disambiguator is local to its original project. Portable v1
  // templates do not carry the project ID needed to authenticate that match.
  if (!key.endsWith("#0")) {
    if (key.includes("#plot=")) ambiguous(zh);
    badPlot(zh);
  }
  const parts = tuple(key.slice(0, -2));
  const [kind, name, x, y, population] = parts;
  if (
    parts.length !== 5 ||
    typeof name !== "string" ||
    !(population === null || typeof population === "string")
  )
    badPlot(zh);
  let gate: string | null = null;
  if (population !== null) {
    // A plot in a v1 file only records the gate's leaf name. A gate table in
    // the same file need not include that particular population.
    const hits = to.rows.filter((g) => g.name === population);
    if (hits.length !== 1 || !ancestry(to, hits[0].id)) badGate(zh);
    gate = hits[0].id;
    const possible = from.rows.filter((g) => g.name === population);
    if (possible.length > 1 || (possible.length && mapGate(from, to, possible[0].id, zh) !== gate))
      badGate(zh);
  }
  return { name, axes: JSON.stringify([kind, x, y]), gate };
}

function resolvePlot(
  origin: Indexed | undefined,
  key: string,
  to: Indexed,
  same: boolean,
  from: Gates,
  zh: boolean,
) {
  const exact = (links: Indexed) => {
    const hits = links.plots.filter((p) => p.key === key);
    if (hits.length !== 1 || !valid(links, hits[0])) badPlot(zh);
    return hits[0];
  };
  if (same) return exact(to).key;
  const source = origin ? exact(origin) : filePlot(key, from, to.gates, zh);
  const gate = origin ? mapGate(from, to.gates, source.gate, zh) : source.gate;
  const peers = origin?.plots.filter((p) => p.axes === source.axes && p.gate === source.gate);
  if (peers && peers.filter((p) => p.name === source.name).length > 1) ambiguous(zh);
  const candidates = to.plots.filter((p) => p.axes === source.axes && p.gate === gate);
  const named = candidates.filter((p) => p.name === source.name);
  if (!candidates.length) badPlot(zh);
  // Only infer a renamed plot when its channel pair, kind and full population
  // identify it uniquely on both sides. Hidden duplicates still count.
  if (named.length > 1 || (!named.length && (candidates.length > 1 || (peers && peers.length > 1))))
    ambiguous(zh);
  const match = named[0] ?? candidates[0];
  if (!valid(to, match)) badPlot(zh);
  return match.key;
}

// reportFits builds this opaque key from the reviewed result. Its sample,
// population and channel can be checked here without access to the result.
function availableFit(key: string, target: Sample, gates: Gates) {
  const parts = tuple(key);
  const [owner, sample, id, gate, channel, model] = parts;
  return (
    parts.length === 6 &&
    sample === target.id &&
    [owner, id, model].every((part) => typeof part === "string" && part.length > 0) &&
    (gate === null || (typeof gate === "string" && !!ancestry(gates, gate))) &&
    typeof channel === "number" &&
    Number.isInteger(channel) &&
    !!target.channels[channel] &&
    target.unavailable_channels?.[channel] == null
  );
}

export function applyReport(clip: ReportClip, target: Sample, zh: boolean): ReportLayout {
  const layout = parse(clip.raw, zh);
  const same = !!clip.links && clip.sourceId === target.id;
  const to = indexed(references(target));
  const origin = clip.links ? (same ? to : indexed(clip.links)) : undefined;
  const from = origin?.gates ?? gateIndex(fileGates(layout, zh));
  const used = new Map<string, string>();
  const mapped = new Map<string, string>();
  const gateRows = new Map<string, string>();
  function gateRow(key: string) {
    const cached = gateRows.get(key);
    if (cached) return cached;
    const parts = tuple(key);
    const id = parts[origin ? 1 : 0];
    const row = typeof id === "string" && from.ids.get(id);
    if (
      !row ||
      (origin
        ? reportGateKey(clip.sourceId!, row.id, row.parent_id)
        : JSON.stringify([row.id, row.name, row.parent_id])) !== key
    )
      badGate(zh);
    const next = same ? row.id : mapGate(from, to.gates, row.id, zh);
    const gate = next && to.gates.ids.get(next);
    if (!gate || !ancestry(to.gates, gate.id)) badGate(zh);
    const result = reportGateKey(target.id, gate.id, gate.parent_id);
    gateRows.set(key, result);
    return result;
  }
  for (const item of layout.pages.flat()) {
    if (item.kind === "plot" || item.kind === "plotStats") {
      const next = mapped.get(item.text) ?? resolvePlot(origin, item.text, to, same, from, zh);
      mapped.set(item.text, next);
      if (used.has(next) && used.get(next) !== item.text) ambiguous(zh);
      used.set(next, item.text);
      item.text = next;
    } else if (item.kind === "gates") {
      if (item.gateRows) item.gateRows = item.gateRows.map(gateRow);
      if ((item.gateRows?.length ?? to.gates.rows.length) <= item.start) badGate(zh);
    } else if (item.kind === "fit" || item.kind === "table") {
      // The editor verifies fit identities and table scopes at render time.
      // Reusing these opaque references on a different owner is not safe.
      if (!same)
        fail(
          zh,
          "Remove fits and linked tables or paste in the original sample.",
          "请移除拟合和关联统计表，或粘贴到原样本。",
        );
      if (item.kind === "fit" && !availableFit(item.text, target, to.gates))
        fail(
          zh,
          "Check the fit, channel and population in the original sample.",
          "请核对原样本中的拟合、通道和群体。",
        );
    } else if (item.kind === "matrix") {
      const m = target.compensation_state;
      if (
        m?.method !== "compensation" ||
        m.channels.length <= item.start ||
        m.matrix.length !== m.channels.length ||
        m.matrix.some((row) => row.length !== m.channels.length)
      )
        fail(zh, "Check the sample’s spillover matrix.", "请检查样本的溢出矩阵。");
    } else if (item.kind === "gains") {
      const gains = target.native_acquisition?.channel_gains;
      if (gains?.status !== "decoded" || Object.keys(gains.value).length <= item.start)
        fail(zh, "Check the sample’s detector gains.", "请检查样本的检测器增益。");
    }
  }
  return layout;
}

// An explicit, selection-only file. It has no project identifiers, headers,
// calculated results or captured plots. It cannot replace a report template.
const objectFormat = "flowforge-report-objects-v1";
type Selection = import("./report-objects").ReportSelection;
const maxObjectBytes = 16_000_000;
function objectError(zh: boolean): never {
  fail(zh, "Choose a CytoGlint object template up to 16 MB.", "请选择不超过 16 MB 的 CytoGlint 对象模板。");
}
function checkRows(layout: ReportLayout, zh: boolean, linked = false) {
  if (!layout.pages[0]?.length || !layout.pages.at(-1)?.length) objectError(zh);
  if (layout.pages.some(page => page.some(r => r.kind === "audit" || (!linked && (r.kind === "fit" || r.kind === "table")))))
    fail(zh, "Remove fits and linked tables from the selection.", "请取消选择拟合和关联统计表。");
}

// Use the entire gate ancestry and the plot's name, kind and channel pair.
// A local ID, ordinal, or a matching leaf alone is never a portable identity.
function gatePath(gates: Gates, id: string | null, zh: boolean) {
  const path = ancestry(gates, id);
  if (!path || follow(gates, path, zh) !== id) badGate(zh);
  return path;
}
function objectLinks(sample: Sample, zh: boolean) {
  const { gates, plots } = indexed(references(sample));
  function gateKey(id: string | null) {
    const gate = id && gates.ids.get(id);
    if (!gate) badGate(zh);
    return reportGateKey(sample.id, gate.id, gate.parent_id);
  }
  function pathId(path: unknown) {
    if (!Array.isArray(path) || !path.every(name => typeof name === "string" && name)) badGate(zh);
    return follow(gates, path, zh);
  }
  function plotKey(name: unknown, axes: unknown, gate: string | null) {
    const hits = plots.filter(p => p.name === name && p.axes === axes && p.gate === gate);
    if (hits.length > 1) ambiguous(zh);
    if (!hits.length || !valid({ gates, plots }, hits[0])) badPlot(zh);
    return hits[0].key;
  }
  return {
    encodeGate(key: string) {
      const id = tuple(key)[1];
      if (typeof id !== "string" || gateKey(id) !== key) badGate(zh);
      return JSON.stringify(gatePath(gates, id, zh));
    },
    decodeGate(path: string) {
      return gateKey(pathId(tuple(path)));
    },
    encodePlot(key: string) {
      const p = plots.find(p => p.key === key);
      if (!p || plotKey(p.name, p.axes, p.gate) !== key) badPlot(zh);
      return JSON.stringify([p.name, JSON.parse(p.axes), gatePath(gates, p.gate, zh)]);
    },
    decodePlot(text: string) {
      const parts = tuple(text);
      if (parts.length !== 3) badPlot(zh);
      return plotKey(parts[0], JSON.stringify(parts[1]), pathId(parts[2]));
    },
  };
}

// Chunks have no owner IDs on the wire. For a file-only chunk, validate
// against the scope schema using only the local owner, then remove it again.
// The parent plan attaches the chosen sample after every chunk succeeds.
function checkedObjects(pages:Selection["rows"], landscape:boolean, owner?:string) {
  const rows=pages.map(page=>page.map(item=>{
    if (item.ownerId !== undefined || item.kind==="audit") throw Error();
    return owner && !["box","line","vertical","picture"].includes(item.kind) ? {...item,ownerId:owner} : item;
  }));
  const layout=parseReportTemplate(JSON.stringify({format:reportFormat,landscape,header:"",footer:"",pages:rows}),
    owner ? "scope" : undefined);
  for (const item of layout.pages.flat()) delete item.ownerId;
  return layout;
}
export function exportReportObjects(pick: Selection, landscape: boolean, source: Sample, zh: boolean, targets: LinkTarget[] = [], file=false) {
  let layout:ReportLayout;
  try {
    layout=checkedObjects(pick.rows,landscape,file ? source.id : undefined);
  } catch { objectError(zh); }
  checkRows(layout, zh, !!targets.length);
  const used: LinkTarget[] = [];
  const links = objectLinks(source, zh);
  const pages = layout.pages.map(page => page.map(({ id: _, ...item }) => {
    if (item.kind === "plot" || item.kind === "plotStats") item.text = links.encodePlot(item.text);
    if (item.gateRows) item.gateRows = item.gateRows.map(links.encodeGate);
    if (item.matrixRef || item.kind === "fit" || item.kind === "table") return encodeLink(item,targets,used,zh);
    return item;
  }));
  const raw = JSON.stringify(used.length
    ? { format: used.some(t=>t.kind==="matrix") ? fileLinkFormat : linkFormat, landscape, pages, links: used.map(t => t.description) }
    : { format: objectFormat, landscape, pages });
  // Check portable limits and every reference before offering a download.
  importReportObjects(raw, source, zh, used, file);
  return raw;
}

function readObjects(raw: string, zh: boolean, file:boolean) {
  if (raw.length > maxObjectBytes || new TextEncoder().encode(raw).length > maxObjectBytes) objectError(zh);
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    objectError(zh);
  }
  const linked = doc?.format === linkFormat || (file && doc?.format === fileLinkFormat);
  if ((!linked && doc?.format !== objectFormat) ||
      Object.keys(doc).some(k => !["format", "landscape", "pages"].includes(k) && !(linked && k==="links")))
    objectError(zh);
  return doc;
}

export function reportObjectSlots(raw: string, zh: boolean, file=false) {
  const doc = readObjects(raw,zh,file);
  return doc.format !== objectFormat ? inspectLinks(doc,zh) : [];
}

export function importReportObjects(raw: string, target: Sample, zh: boolean, selected: LinkTarget[] = [], file=false): Selection {
  const doc = readObjects(raw,zh,file);
  const linked = doc.format !== objectFormat;
  if (selected.some(t=>t.kind==="matrix" && (!file || t.ownerId!==target.id))) objectError(zh);
  const pages = linked ? bindLinks(doc,selected,zh) : doc.pages;
  let layout: ReportLayout;
  try {
    if (!linked && doc.pages.flat().some((i:Selection["rows"][number][number])=>"link" in i || "slice" in i)) objectError(zh);
    layout = checkedObjects(pages,doc.landscape,doc.format===fileLinkFormat ? target.id : undefined);
  } catch {
    objectError(zh);
  }
  checkRows(layout, zh, linked);
  const links = objectLinks(target, zh);
  for (const item of layout.pages.flat()) {
    if (item.kind === "plot" || item.kind === "plotStats") item.text = links.decodePlot(item.text);
    if (item.gateRows) item.gateRows = item.gateRows.map(links.decodeGate);
  }
  // Reuse the editor's checks for matrix, gain and filtered gate rows.
  // A validated aggregate may belong to a control group whose first donor
  // has no sample matrix. Validate every other object through the sample path.
  copyReport({...layout, pages:layout.pages.map(page=>page.filter(i=>!i.matrixRef))}, target, zh);
  return { rows: layout.pages, first: layout.pages[0][0].id, page: 0 };
}
