import type { PlotDeleteImpact, PlotState, Workspace } from "./types";
import type { PlotLinks } from "./plot-deletion";
import type { FitRecord } from "./fit-record";
import { reportGateKey, reportPlotKey } from "./report-bindings.ts";
import { sampleOptionKey } from "./report-preferences.ts";
import { scopeMembers } from "./scope-transfer.ts";
import { choosePlots, reportGatePaths } from "./report-selection.ts";
import type { EventWindow } from "./recent-events";
import type { View } from "./batch-views";
import type { BatchSettings } from "./batch-settings";
import { reference } from "./batch-formula.ts";
import { currentPlotGates } from "./plot-selection.ts";
import { overlayChoices } from "./overlay-query.ts";

type Links = PlotLinks & {
  fit?: (sample: string, plot: string) => string | undefined;
  records?: readonly FitRecord[];
  limits?: ReadonlyMap<string,EventWindow>;
  views?: () => { table?: View[]; heat?: View[] } | undefined;
};

function valid(ids: readonly string[], known: Set<string>) {
  return Array.isArray(ids) && new Set(ids).size === ids.length && ids.every(id => !!id && known.has(id));
}

// Batch layouts use gate names, including hidden statistics and formulas.
// Report objects instead carry a project-wide schema or a named table uid.
function usesGates(s: BatchSettings, names: Set<string>, fit: boolean) {
  const field = (f: {gate:string; otherGate?:string}) =>
    names.has(f.gate) || !!f.otherGate && names.has(f.otherGate);
  const column = (id:string) => id.startsWith("gate:") && names.has(id.slice(5));
  const formula = (f:{expression:string}) => {
    for (const name of names) if (f.expression.includes(reference("gate:"+name))) return true;
    return false;
  };
  if (s.type === "heat") return s.stats.some(c => names.has(c.gate) || (fit && c.fit) ||
    c.fields?.some(field) || (c.formula && formula(c.formula)));
  return (s.gate.startsWith("#") && names.has(s.gate.slice(1))) ||
    (!s.gate && (s.mode==="rows" || s.mode==="channels")) ||
    (fit && (s.mode==="cycle" || s.mode==="proliferation")) ||
    s.fields?.some(field) || s.shown.some(column) || s.columnOrder?.some(column) ||
    s.copies?.some(c => column(c.of)) || s.aliases?.some(c => column(c.id)) ||
    (s.sort && column(s.sort.id)) || s.formulas?.some(formula);
}

// The worker decides which gates disappear and which plots reset. Independently
// check its identities against the live selection before allowing a silent edit.
export function singlePlotReview(w: Workspace, target: PlotState, plan: PlotDeleteImpact, links: Links) {
  const owners = w.samples.filter(s => s.plots.some(p => p.id === target.id));
  const sample = owners[0];
  if (!plan || owners.length !== 1 || !sample.plots.includes(target) || !target.id ||
      plan.sample_id !== sample.id || plan.plot_id !== target.id || target.can_delete === false ||
      w.samples.filter(s => s.id === sample.id).length !== 1) return;
  const { gates, plots } = sample;
  const gateIds = new Set(gates.map(g => g.id)), plotIds = new Set(plots.map(p => p.id));
  const logical = plan.dependent_logical_gate_ids === undefined ? [] : plan.dependent_logical_gate_ids;
  if (gateIds.size !== gates.length || plotIds.size !== plots.length ||
      !valid(plan.owned_gate_ids, gateIds) || !valid(plan.legacy_descendant_gate_ids, gateIds) ||
      !valid(logical, gateIds) || !valid(plan.dependent_plot_ids, plotIds)) return;
  const removed = new Set([...plan.owned_gate_ids, ...plan.legacy_descendant_gate_ids, ...logical]);
  const reset = new Set(plan.dependent_plot_ids);
  if (reset.has(target.id) || gates.some(g =>
      (g.owner_plot_id === target.id && !removed.has(g.id)) ||
      (removed.has(g.id) && g.can_delete === false)) ||
      plots.some(p => p.id !== target.id &&
        (p.population_gate_id !== null && removed.has(p.population_gate_id)) !== reset.has(p.id))) return;

  // A reset can change a surviving gate's parent and propagate through logical
  // operands several plots away. These gates must not be labelled as removed.
  const children = new Map<string, string[]>();
  if (removed.size) for (const gate of gates) {
    for (const parent of [gate.parent_id, gate.logic?.left_id, gate.logic?.right_id]) {
      if (!parent) continue;
      const list = children.get(parent) ?? [];
      list.push(gate.id);
      children.set(parent, list);
    }
  }
  const affected = new Set(removed);
  for (const id of affected) for (const next of children.get(id) ?? []) affected.add(next);
  const changedPlots = new Set(plots.filter(p => p.population_gate_id && affected.has(p.population_gate_id)).map(p => p.id));
  const retained = gates.filter(g => affected.has(g.id) && !removed.has(g.id));
  const view = w.plot_views.find(v => v.sample_id === sample.id && v.id === target.id);
  const displayed = currentPlotGates(sample, target, view).filter(g => !removed.has(g.id));
  const controls = (sample.control_gate_groups ?? []).filter(group => group.plot_ids.includes(target.id) ||
    [group.positive_gate_id, group.negative_gate_id, group.main_gate_id, ...group.manual_gate_ids]
      .some(id => id && affected.has(id))).map(group => group.input.source_parameter);

  // Read only the current well's settings. Keep the map intact for undo.
  const limit = links.limits?.get(target.id);
  const names = new Set(gates.filter(g => affected.has(g.id)).map(g => g.name));
  const affectedFits = (links.records ?? []).filter(f => f.input.sample_id === sample.id &&
    f.input.gate_id && affected.has(f.input.gate_id));
  const views = affected.size ? links.views?.() : undefined;
  const tables = views?.table?.filter(v => usesGates(v.settings,names,!!affectedFits.length)) ?? [];
  const heat = views?.heat?.filter(v => usesGates(v.settings,names,!!affectedFits.length)) ?? [];
  const named = new Set(tables.map(v => v.uid));
  const linkedControls: string[] = [];
  const hit = (owner?:string, gate?:string|null) => owner===sample.id && !!gate && affected.has(gate);
  if (affected.size) for (const s of w.samples) {
    const auto = s.auto_compensation?.input, ref = s.reference_spectra?.input;
    const bg = ref?.background, negative = auto?.universal_negative;
    if (auto?.controls.some(c => hit(c.sample_id,c.positive_gate_id) || hit(c.sample_id,c.negative_gate_id)) ||
        hit(negative?.sample_id,negative?.gate_id) || hit(bg?.sample_id,bg?.gate_id) ||
        ref?.controls.some(c => hit(c.sample_id,c.positive_gate_id) || hit(c.negative.sample_id,c.negative.gate_id)) ||
        ref?.autofluorescence?.some(c => hit(c.sample_id,c.positive_gate_id) || hit(c.negative?.sample_id,c.negative?.gate_id)))
      linkedControls.push(s.name+" · "+s.id);
  }

  // Report objects are bound to IDs. A population selection alone is an
  // incoming edge: deleting its otherwise empty child never deletes the parent.
  const key = reportPlotKey(sample.id, target.id);
  const plotKeys = new Set([key, ...Array.from(changedPlots, id => reportPlotKey(sample.id, id))]);
  const gateKeys = new Set(gates.filter(g => affected.has(g.id)).map(g => reportGateKey(sample.id,g.id,g.parent_id)));
  const reports: {id:string; page:number; count:number}[] = [];
  for (const doc of [...(links.reports?.items ?? []), ...(links.scope?.manual?.items ?? [])]) {
    doc.layout.pages.forEach((page, i) => {
      const count = page.filter(item => {
        // A live table can include this sample even on a different sample's page.
        if (item.kind === "table" && item.table && !item.table.saved && affected.size)
          return !!item.table.settings || !views?.table || named.has(item.table.uid);
        if ((item.ownerId ?? doc.id) !== sample.id) return false;
        if (item.kind === "plot" || item.kind === "plotStats") return plotKeys.has(item.text);
        if (item.kind === "fit" && affected.size) {
          try {
            const parts = JSON.parse(item.text);
            return Array.isArray(parts) && parts[1] === sample.id && affected.has(parts[3]);
          } catch { return false; }
        }
        return item.gateRows?.some(id => gateKeys.has(id));
      }).length;
      if (count) reports.push({id:doc.id, page:i+1, count});
    });
  }
  let paths: Set<string> | undefined;
  const rules = (links.scope?.rules ?? []).filter(({key:scope, options:{selection}}) => {
    if (!selection?.plots && !selection?.plotNames && !selection?.gatePaths) return false;
    if (scope !== sampleOptionKey(sample.id) && !scopeMembers(w,scope).includes(sample)) return false;
    if (affected.size && selection.gatePaths?.length) {
      paths ??= new Set(reportGatePaths(sample).flatMap((path,i) => path && affected.has(gates[i].id) ? [path] : []));
      if (selection.gatePaths.some(path => paths!.has(path))) return true;
    }
    if (!selection.plots && !selection.plotNames) return false;
    const chosen = choosePlots(sample,selection);
    return [...plotKeys].some(id => selection.plots?.includes(id) || !!chosen(id));
  }).map(r => r.key);

  const overlays: string[] = [];
  if (links.overlay) for (const owner of w.samples) for (const plot of owner.plots) {
    const config = links.overlay(owner, plot);
    if (!config) continue;
    const host = owner === sample && (plot === target || changedPlots.has(plot.id));
    const source = config.layers.some(layer => {
      // [sample, population] is independent of any particular drawing.
      // [sample, population, plot] explicitly chooses a variant.
      const parts = JSON.parse(layer.id);
      if (parts[0] !== sample.id) return false;
      if (affected.has(parts[1]) || parts[2] === target.id) return true;
      if (!parts[2] || parts[1] !== target.population_gate_id) return false;
      // Deleting the primary drawing promotes the next one, removing its variant key.
      const choices = overlayChoices(w, owner, plot).filter(c => c.sample === sample && c.gateId === parts[1]);
      return choices[0]?.plot === target && choices[1]?.id === layer.id;
    });
    if (host || source) overlays.push(owner.name + " · " + plot.name);
  }
  const fits = new Set<string>();
  for (const p of plots) if (p === target || changedPlots.has(p.id)) {
    const name = links.fit?.(sample.id,p.id);
    if (name) fits.add(name);
  }
  for (const f of affectedFits) fits.add(f.name);
  const row = ({id,name}:{id:string;name:string}) => ({id,name});
  const review = {
    sample:row(sample), plot:row(target),
    removed:gates.filter(g => removed.has(g.id)).map(g => ({...row(g), logical:!!g.logic, legacy:plan.legacy_descendant_gate_ids.includes(g.id)})),
    reset:plots.filter(p => reset.has(p.id)).map(row),
    retained:retained.map(row), displayed:displayed.map(row),
    downstream:plots.filter(p => changedPlots.has(p.id) && !reset.has(p.id) && p !== target).map(row),
    controls, linkedControls, reports, rules, overlays, fits:[...fits],
    limit:limit && {...limit}, tables:tables.map(v=>v.name), heat:heat.map(v=>v.name)
  };
  const confirm = !!(removed.size || reset.size || displayed.length || controls.length || reports.length ||
    rules.length || overlays.length || fits.size || limit || tables.length || heat.length || linkedControls.length);
  return { ...review, confirm };
}

export type SinglePlotReview = NonNullable<ReturnType<typeof singlePlotReview>>;
