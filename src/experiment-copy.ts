import type { ExperimentHierarchy, PlotSettings, Sample, Workspace } from "./types";
import { plateInfos, type PlateInfo } from "./plate-identity.ts";
import { wellNames, type PlateType } from "./plate-view.ts";
import { copyPlannedMatrix } from "./planned-matrix.ts";
import type { SampleDetail } from "./sample-details";
import { duplicateKeywords, reservedField, splitRows } from "./blank-planning.ts";
import { archivePlatePlans, maxRows, plannedIssue, workListOrder, type BlankRow } from "./plate-plans.ts";
import { encodeWebProject, presentationFor } from "./project-presentation.ts";
import { removalIssue, type Project } from "./sample-removal.ts";
import { parseTemplate, type AnalysisTemplate } from "./template-file.ts";
import { restoreLayout, workLayoutFor, type WorkLayout } from "./work-list.ts";

export type ExperimentCopyOptions = { analysis: boolean; notes: boolean; keywords: boolean; compensation?: boolean };

const label = (zh: boolean) => (en: string, cn: string) => zh ? cn : en;

// Keep the original branch identities for specimen numbers and reservations,
// but never spread nodes from the source project into the new file.
function emptyHierarchy(w: Workspace, zh: boolean): ExperimentHierarchy {
  const tree = w.experiment_hierarchy ?? { name: "Experiment", nodes: [] };
  const invalid = () => Error(label(zh)("Check the experiment hierarchy and sample assignments.", "请检查实验层级和样本归属。"));
  const valid = (s: string) => typeof s === "string" && s.length && s.trim() === s;
  const nodes = new Map(tree.nodes.map(n => [n.id, n]));
  const missing = new Set(w.samples.map(s => s.id));
  const names = new Set<string>();
  if (!valid(tree.name) || nodes.size !== tree.nodes.length || nodes.size > 100_000 ||
      missing.size !== w.samples.length) throw invalid();
  const empty = tree.nodes.map(n => {
    const { id, name, kind, parent_id } = n;
    if (!valid(name) || !valid(id) || !Array.isArray(n.sample_ids) ||
        !["group","specimen"].includes(kind) || (kind === "group" && n.sample_ids.length)) throw invalid();
    const key = JSON.stringify([parent_id, kind, name.toUpperCase()]);
    if (names.has(key)) throw invalid();
    names.add(key);
    for (const sample of n.sample_ids) if (!missing.delete(sample)) throw invalid();
    // Also bounds disconnected cycles, before any traversal or template read.
    let depth = 1;
    for (let p = parent_id; p !== null;) {
      const parent = nodes.get(p);
      if (parent?.kind !== "group" || ++depth > 10) throw invalid();
      p = parent.parent_id;
    }
    return { id, name, kind, parent_id, sample_ids: [], control: null, scope_enabled: false };
  });
  if (missing.size) throw invalid();
  return { name: tree.name, nodes: empty };
}

export type TemplateScope = { kind: "root" } | { kind: "node" | "sample"; ids: string[] };

// Slice before any template reads. Keep ancestors for disambiguation only:
// pending siblings and direct descendants of an unselected ancestor stay out.
export function templateSelection(
  w: Workspace, rows: BlankRow[], layout: WorkLayout, scope: TemplateScope, zh: boolean,
) {
  const l = label(zh);
  const invalid = () => Error(l("Select the source again.", "请重新选择模板来源。"));
  const h = w.experiment_hierarchy;
  if (!h || scope.kind === "root") {
    if (scope.kind !== "root") throw invalid();
    return { workspace: w, rows, layout, name: h?.name ?? l("Experiment", "实验") };
  }
  emptyHierarchy(w, zh);
  const nodes = new Map(h.nodes.map(n => [n.id,n]));
  const requested = new Set(scope.ids);
  if (!requested.size || requested.size !== scope.ids.length) throw invalid();
  const selected = new Set<string>(), keep = new Set<string>(), ids = new Set<string>();
  const bySample = new Map(w.samples.map(s => [s.id,s]));
  const parents = (id: string) => {
    for (let item = nodes.get(id); item; item = item.parent_id ? nodes.get(item.parent_id) : undefined)
      keep.add(item.id);
  };
  if (scope.kind === "node") {
    for (const id of requested) if (!nodes.has(id)) throw invalid();
    for (const node of h.nodes) {
      for (let item: typeof node | undefined = node; item; item = item.parent_id ? nodes.get(item.parent_id) : undefined) {
        if (!requested.has(item.id)) continue;
        selected.add(node.id);
        node.sample_ids.forEach(id => ids.add(id));
        parents(node.id);
        break;
      }
    }
  } else {
    for (const id of requested) {
      if (!bySample.has(id)) throw invalid();
      ids.add(id);
    }
    for (const node of h.nodes) if (node.sample_ids.some(id => ids.has(id))) parents(node.id);
  }
  const pending = rows.filter(row => selected.has(row.specimen_id ?? row.parent_id ?? ""));
  const branch = h.nodes.filter(n => keep.has(n.id)).map(n => ({
    ...n, sample_ids: n.sample_ids.filter(id => ids.has(id)),
  }));
  // Check dependencies in the full source, even if the dependent tube is
  // outside the selection. A branch cannot turn a control into a normal tube.
  const issue = ids.size && removalIssue(w, [...ids], "delete", zh);
  if (issue) throw Error(issue);
  // Only drop a configuration when its control specimen is known, outside
  // the branch and unrelated to the selected samples in the full workspace.
  // Orphaned configurations stay protected by plan().
  const external = new Set<string>();
  for (const n of h.nodes) {
    const c = n.control;
    if (c && c.kind !== "ordinary" && !keep.has(n.id)) external.add(c.specimen_id);
  }
  const [first] = requested;
  const name = requested.size > 1 ? h.name :
    scope.kind === "node" ? nodes.get(first)!.name :
    bySample.get(first)!.display_name ?? bySample.get(first)!.name;
  const workspace: Workspace = {
    ...w, samples:w.samples.filter(s => ids.has(s.id)),
    ordinary_specimens:w.ordinary_specimens?.filter(s => !external.has(s.id) ||
      keep.has(s.config.node_id) || !nodes.has(s.config.node_id)),
    spectral_specimens:w.spectral_specimens?.filter(s => !external.has(s.id)),
    experiment_hierarchy:{name:scope.kind === "sample" ? h.name : name, nodes:branch},
    active_id:w.active_id && ids.has(w.active_id) ? w.active_id : null,
  };
  // An insertion anchor may be in a different branch. Retain its original
  // position relative to the next remaining sample, without retaining its ID.
  const retained = new Set(pending.map(r => r.id));
  const nearest = new Map<string,string>();
  let next: string | undefined;
  for (const id of h.nodes.flatMap(n => n.sample_ids).reverse()) {
    if (ids.has(id)) next = id;
    if (next) nearest.set(id,next);
  }
  const before = new Map<string,string>();
  for (const [from,to] of layout.before) {
    const anchor = nearest.get(to);
    if (anchor && retained.has(from)) before.set(from,anchor);
  }
  const saved = workLayoutFor(workspace,pending,{before,numbers:layout.numbers});
  return {workspace,rows:pending,layout:restoreLayout(workspace,pending,saved),name};
}


function plan(w: Workspace, rows: BlankRow[], layout: WorkLayout, opts: ExperimentCopyOptions, zh: boolean) {
  const l = label(zh);
  if (w.ncf_ordinary_restoration || w.ncf_spectral_restoration || w.fcs_only_unmixed || w.fcs_detector_spectral ||
      w.ordinary_specimens?.length || w.spectral_specimens?.length || w.experiment_hierarchy?.nodes.some(n => n.control || n.scope_enabled) ||
      w.samples.some(s => s.effective_compensation_source_id))
    throw Error(l("Only independent ordinary FCS samples are supported.", "仅支持独立的普通 FCS 样本。"));
  if (w.samples.length + rows.length > maxRows)
    throw Error(l("A new experiment can hold up to 4,096 pending samples.", "新实验最多可预排 4,096 管。"));
  const issue = w.samples.length && removalIssue(w, w.samples.map(s => s.id), opts.analysis ? "clear" : "delete", zh);
  if (issue) throw Error(issue);
  const tree = emptyHierarchy(w, zh);
  const invalidRow = rows.length && plannedIssue(w, rows, l);
  if (invalidRow) throw Error(invalidRow);
  const next: Workspace = {
    experiment_hierarchy: tree, explicit_experiment_hierarchy: true, samples: [], active_id: null,
    plots: [], active_plot_id: null, gates: [], selected_gate: null, statistics: [], plot_views: [],
    plot: null, warnings: [], elapsed_ms: 0, settings: w.settings,
  };
  const summary = {
    groups: tree.nodes.filter(n => n.kind === "group").length,
    specimens: tree.nodes.filter(n => n.kind === "specimen").length,
    loaded: w.samples.length, pending: rows.length, placed: 0, templates: 0, notes: 0, keywords: 0,
    excluded: 0, links: 0,
  };
  const layoutError = l("Check work list positions and specimen numbers.", "请核对工作列表位置和标本编号。");
  let current: WorkLayout;
  try {
    current = restoreLayout(w, rows, { before: [...layout.before], numbers: [...layout.numbers] });
  } catch {
    throw Error(layoutError);
  }

  // A "before" anchor points at an acquired tube. Materialize its position
  // once, since there are no acquired identities in the copy.
  const buckets = new Map<string | undefined, BlankRow[]>();
  for (const r of rows) {
    const anchor = current.before.get(r.id);
    if (!buckets.has(anchor)) buckets.set(anchor, []);
    buckets.get(anchor)!.push(r);
  }
  const pending: BlankRow[] = [];
  const sources = new Map<BlankRow, Sample>();
  const matrices = new Map<BlankRow, Sample>();
  function append(r: BlankRow, source?: Sample) {
    const fields = opts.keywords ? (source ? duplicateKeywords(source) : pendingKeywords(r)) : undefined;
    const keys = Object.keys(fields?.keywords ?? {}).length;
    const note = opts.notes && r.note;
    const info = {
      id: r.id, name: r.name,
      ...(r.specimen_id !== undefined ? { specimen_id: r.specimen_id } :
        { specimen_name: r.specimen_name, parent_id: r.parent_id }),
      ...(note ? { note } : {}),
      ...(keys ? { keywords: fields!.keywords } : {}),
    };
    const row: BlankRow = r.location
      ? { ...info, location: { plate: r.location.plate, well: r.location.well } }
      : { ...info, unplaced: true };
    if (opts.analysis) {
      if (source?.plots.length) sources.set(row, source);
      else if (r.template) row.template = r.template;
    }
    if (opts.compensation) {
      if (source?.compensation_state) matrices.set(row,source);
      else if (r.plannedMatrix) row.plannedMatrix = r.plannedMatrix;
    }
    summary.keywords += keys;
    summary.excluded += fields?.excluded ?? 0;
    if (note) summary.notes++;
    if (row.template || sources.has(row)) summary.templates++;
    if (r.location) summary.placed++;
    if (r.follow) summary.links++;
    pending.push(row);
  }
  const byId = new Map(w.samples.map(s => [s.id, s]));
  for (const node of w.experiment_hierarchy?.nodes ?? []) {
    for (const id of node.sample_ids) {
      for (const r of buckets.get(id) ?? []) append(r);
      const s = byId.get(id)!;
      const info = { id, name: s.display_name ?? s.name, specimen_id: node.id, note: s.annotations?.note };
      append(s.location ? { ...info, location: s.location } : { ...info, unplaced: true }, s);
    }
  }
  for (const r of buckets.get(undefined) ?? []) append(r);
  if (pending.length !== summary.loaded + summary.pending) throw Error(layoutError);
  // Validate the whole list together, so a collision with a pending well,
  // specimen or sample is reported before any asynchronous template reads.
  const conflict = pending.length && plannedIssue(next, pending, l);
  if (conflict) throw Error(conflict);
  return { next, tree, pending, sources, matrices, numbers: current.numbers, summary };
}

function pendingKeywords(r: BlankRow) {
  const fields = Object.entries(r.keywords ?? {});
  const safe = fields.filter(([name]) => !reservedField(name));
  return { keywords: Object.fromEntries(safe), excluded: fields.length - safe.length };
}

export function experimentCopySummary(
  w: Workspace, rows: BlankRow[], layout: WorkLayout, opts: ExperimentCopyOptions, zh: boolean,
) {
  return plan(w, rows, layout, opts, zh).summary;
}

// parseTemplate checks the file envelope. A pending template may originate
// in a file, so also constrain nested fields to the engine's portable plot
// and gate definitions. Never carry rendered data, counts or QC masks.
type Schema = "number" | "string" | "boolean" | [Schema] | { [key: string]: Schema };
function definition(value: unknown, schema: Schema): boolean {
  if (value == null) return true;
  if (typeof schema === "string") return typeof value === schema;
  if (Array.isArray(schema)) return Array.isArray(value) && value.every(v => definition(v, schema[0]));
  if (typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, v]) => {
    if (key !== "#" && Object.hasOwn(schema, key)) return definition(v, schema[key]);
    return Object.hasOwn(schema, "#") && /^\d+$/.test(key) && definition(v, schema["#"]);
  });
}
const num = "number", str = "string", bool = "boolean";
const transform: Schema = { type: str, cofactor: num, t: num, w: num, m: num, a: num };
const axes = { x: num, y: num, x_transform: transform, y_transform: transform } as const;
const cache: Schema = { linear: num, log10: num, logicle: num, asinh: num };
const plot: Schema = {
  id: str, name: str, kind: str, order: num, visible: bool, contour_percent: num, show_outliers: bool,
  population_gate_id: str, selected_gate_id: str, settings: { ...axes, max_points: num },
  axis_ranges: { x: [num], y: [num] }, axis_minima: { x: cache, y: cache },
  logicle_settings: { "#": { transform, expired: bool,
    source: { range: num, below_zero: num } } },
};
const gate: Schema = {
  id: str, name: str, parent_id: str, owner_plot_id: str, dynamic_axes: bool, ...axes,
  logic: { op: str, left_id: str, right_id: str },
  shape: { type: str, x_min: num, x_max: num, y_min: num, y_max: num, min: num, max: num,
    cx: num, cy: num, rx: num, ry: num, angle: num, vertices: [[num]], center: [num], rays: [[num]], part: num },
  ellipse_frame: { start: [num], end: [num], ratio: num, bounds: [num] },
};
function portable(t: AnalysisTemplate) {
  if (!t.labels || t.version === 3 || t.channels.length > 1024 || t.plots.length > 256 || t.gates.length > 4096 ||
      !definition(t.plots, [plot]) || !definition(t.gates, [gate])) return false;
  const plots = new Set(t.plots.map(p => p.id)), gates = new Set(t.gates.map(g => g.id));
  if (t.plots.some(p => !p.name.trim() || !p.id.trim()) ||
      t.gates.some(g => !g.id.trim() || plots.has(g.id) || (!g.name.trim() && (g.name !== "" || !("shape" in g))))) return false;
  const ref = (id?: string | null) => id == null || gates.has(id);
  const axis = (index: number) => Number.isInteger(index) && index >= 0 && index < t.channels.length;
  const validAxes = (s: Omit<PlotSettings, "max_points">) =>
    axis(s.x) && axis(s.y) && [s.x_transform, s.y_transform].every(a =>
      ["linear", "log10", "asinh", "logicle"].includes(a?.type));
  return t.plots.every(p => ["scatter","density","histogram","contour"].includes(p.kind) &&
    p.settings && validAxes(p.settings) && ref(p.population_gate_id) && ref(p.selected_gate_id) &&
    Object.keys(p.logicle_settings ?? {}).every(k => axis(Number(k)))) &&
    t.gates.every(g => ref(g.parent_id) && (g.logic
      ? !("shape" in g) && ["and","or","not"].includes(g.logic.op) && ref(g.logic.left_id) && gates.has(g.logic.right_id)
      : "shape" in g && !!g.shape && ["rectangle","range","ellipse","polygon","quadrant"].includes(g.shape.type) &&
        validAxes(g) && (g.owner_plot_id == null || plots.has(g.owner_plot_id))));
}

// Resolve defaults in the source plate order, before loaded tubes become
// pending rows in tree order. Inactive undo-only plates stay in the source.
export function copyPlateIdentities(w: Workspace, rows: BlankRow[], saved: PlateInfo[], zh: boolean) {
  const positions = [...w.samples, ...rows].flatMap(r => r.location ? [r.location] : []);
  let active: PlateInfo[];
  try {
    active = plateInfos(positions.map(p => p.plate), saved);
  } catch {
    throw Error(label(zh)("Check plate IDs, names and types.", "请检查板号、板名和板型。"));
  }
  const types = new Map(active.map(p => [p.plate, p.type]));
  const valid = new Map<PlateType, Set<string>>();
  for (const { plate, well } of positions) {
    const type = types.get(plate);
    if (type === undefined) continue;
    if (!valid.has(type)) valid.set(type, new Set(wellNames(type)));
    if (!valid.get(type)!.has(well))
      throw Error(well + " · " + label(zh)("Outside the saved plate layout.", "孔位超出保存的板型范围。"));
  }
  return active;
}

export async function buildExperimentCopy(
  w: Workspace, rows: BlankRow[], layout: WorkLayout, opts: ExperimentCopyOptions,
  read: (sampleId: string) => Promise<AnalysisTemplate>, zh: boolean,
  details?: (ids:string[]) => Promise<SampleDetail[]>,
  savedPlates: PlateInfo[] = [],
) {
  const { next, tree, pending, sources, matrices, numbers, summary } = plan(w, rows, layout, opts, zh);
  const l = label(zh);
  const plateIdentities = copyPlateIdentities(w, rows, savedPlates, zh);
  const tooLarge = () => Error(l(
    "Settings exceed 1 MiB. Reduce the selection or omit analysis.",
    "设置超过 1 MiB，请减少内容或取消保留分析。"));
  const shared = new Map<string, AnalysisTemplate>();
  const encoder = new TextEncoder();
  let bytes = 0;
  function snapshot(raw: AnalysisTemplate, row: BlankRow, source?: Sample) {
    try {
      const text = JSON.stringify(raw);
      let t = shared.get(text);
      if (!t) {
        t = parseTemplate(text);
        if (raw.format !== "flowforge-analysis-template" || !portable(t)) throw Error();
        bytes += encoder.encode(text).length;
        shared.set(text, t);
      }
      if (source && (t.plots.length !== source.plots.length || t.gates.length !== source.gates.length ||
          t.plots.some((p, i) => p.name !== source.plots[i].name || p.kind !== source.plots[i].kind) ||
          t.gates.some((g, i) => g.name !== source.gates[i].name) ||
          t.channels.some(name => !source.channels.some(c => c.name === name)))) throw Error();
      row.template = t;
    } catch {
      throw Error(row.name + " · " + l(
        "Analysis changed or cannot be copied. Check the template or omit analysis.",
        "分析已变化或无法复制，请检查模板或取消保留分析。"));
    }
    if (bytes > 1024 * 1024) throw tooLarge();
  }

  // Imported reservations can share one very large analysis definition.
  // Snapshot it only once and keep the sharing in the serialized plan.
  const prior = new Map<AnalysisTemplate, AnalysisTemplate>();
  for (const row of pending) {
    row.id = crypto.randomUUID();
    const original = row.template;
    if (!original) continue;
    const saved = prior.get(original);
    if (saved) row.template = saved;
    else {
      snapshot(original, row);
      prior.set(original, row.template!);
    }
  }
  for (const [row, s] of sources) snapshot(await read(s.id), row, s);

  const matrixRows = [...matrices];
  for (let i=0; i<matrixRows.length; i+=24) {
    const batch = matrixRows.slice(i,i+24);
    const records = await details?.(batch.map(([,s])=>s.id));
    const byId = new Map(records?.map(r=>[r.sample_id,r]));
    for (const [row,s] of batch) {
      try {
        if (records?.length !== batch.length || byId.size !== batch.length) throw Error();
        row.plannedMatrix = copyPlannedMatrix(s,byId.get(s.id)!);
      } catch {
        throw Error(row.name+" · "+l("Cannot copy this matrix. Clear Compensation to continue.",
          "无法复制此矩阵，请取消勾选补偿。"));
      }
    }
  }
  const { plate, tree: unplaced } = splitRows(pending);
  const header = presentationFor(next, {
    plateIdentities: plateIdentities.length ? plateIdentities : undefined,
    platePlans: archivePlatePlans(plate), blankSamples: archivePlatePlans(unplaced),
    workListOrder: workListOrder(pending),
    workListLayout: workLayoutFor(next, pending, { before: new Map(), numbers }),
  });
  // Version 15 is the first engine format that persists an explicit tree.
  const project: Project = {
    format: "flowforge-project", version: 15,
    session: { samples: [], active_id: null, next_id: 0, experiment_hierarchy: tree },
  };
  const body = JSON.stringify(project);
  try {
    return { text: encodeWebProject(body, header), ...summary };
  } catch {
    throw tooLarge();
  }
}
