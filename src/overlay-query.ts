import type { GeometricGate, PlotState, PlotSettings, Sample, Statistic, Shape, PlotData, Workspace } from "./types";
import {
  overlaySources,
  type OverlaySource,
  type OverlayLayer,
  type OverlayHistogramFormat,
} from "./overlay-data.ts";

export type OverlayShape = Exclude<Shape, { type: "quadrant" }>;
export type OverlayGate = { name: string; shape: OverlayShape };
export type ProjectionChoice = {
  id: string;
  sample: Sample;
  gateId: string | null;
  gate: string | null;
  plot: PlotState;
  parentCount: number;
  variant?: string;
  rendered?: OverlaySource;
};
// Unlike add_gate, a batch may mix native grid and continuous gates.
// Each shape carries its own rule in both the request and the reply.
export type OverlayQueryShape = Shape & Pick<GeometricGate, "polygon_rule">;
export type OverlayRequest = {
  base_sample_id: string;
  plot_id: string;
  sample_id: string;
  gate_id: string | null;
  preview: boolean;
  // Projected native gates may include tilted quadrants. Drawing tools
  // and saved overlay guides retain the narrower OverlayShape contract.
  shapes: OverlayQueryShape[];
  hpcv?: boolean;
  percentiles?: number[];
};
export type GateSummary = {
  shape: OverlayQueryShape;
  count: number;
  percent_parent: number | null;
  percent_total: number | null;
  x: Omit<Statistic, "channel">;
  y: Omit<Statistic, "channel"> | null;
};
export type OverlayResponse = {
  base_sample_id: string;
  plot_id: string;
  sample_id: string;
  gate_id: string | null;
  total: number;
  parent_count: number;
  kind: string;
  settings: PlotSettings;
  preview: PlotData | null;
  results: GateSummary[];
};
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function matchAxis(base: Sample, sample: Sample, i: number) {
  const channel = base.channels[i];
  if (!channel || base.unavailable_channels?.[i] != null) return "unavailable";
  if (sample.id === base.id) return i;
  if (!channel.name.trim()) return "unnamed";
  const matches = (c: typeof channel) => c.name === channel.name && c.label === channel.label;
  if (base.channels.filter(matches).length !== 1) return "ambiguous";
  const index = sample.channels.findIndex(matches);
  if (index < 0) return sample.channels.some(c=>c.name===channel.name) ? "label" : "missing";
  if (sample.channels.some((c,j)=>j!==index && matches(c))) return "ambiguous";
  return sample.unavailable_channels?.[index] == null ? index : "unavailable";
}

// Describe the same detector/label match used by projections, never a
// substitute detector at a similar index. Histograms have no Y detector.
export function overlayAxisIssues(base:Sample, plot:PlotState, sample:Sample, zh:boolean) {
  const axes=plot.kind==="histogram" ? ["x"] as const : ["x","y"] as const;
  return axes.flatMap(axis=>{
    const index=plot.settings[axis], match=matchAxis(base,sample,index);
    if(typeof match==="number")return [];
    const name=base.channels[index]?.name.trim() || (zh?"未命名":"unnamed");
    const reason={
      missing:zh?"缺少通道":"missing channel",
      label:zh?"标记不匹配":"label mismatch",
      ambiguous:zh?"通道重名":"ambiguous channel",
      unavailable:zh?"通道不可用":"unavailable channel",
      unnamed:zh?"通道无名称":"unnamed channel",
    }[match];
    return [axis.toUpperCase()+" · "+name+" · "+reason];
  });
}

// A named gate that is absent permits Auto to fall back to all events.
// A present but unusable gate must never be resolved that way.
export function overlayGateProblem(sample:Sample, parent:string|null, zh:boolean) {
  if(parent===null)return;
  if(parent==="")return zh?"未命名的门无法按名称匹配":"Cannot match unnamed gates by name";
  const gates=sample.gates.filter(g=>g.name===parent);
  if(gates.length>1)return (zh?"门重名":"Duplicate gate")+" · "+parent;
  if(gates.length && (gates[0].available===false || !count(gates[0].count) || gates[0].count>sample.events))
    return (zh?"门不可用":"Gate unavailable")+" · "+parent;
}

export function choiceId(sampleId: string, gateId: string | null) {
  return JSON.stringify([sampleId, gateId]);
}

// The selected gate flag on a drawing preview does not provide a projection of
// that gate. Reuse only plot-level drawings of exactly the requested parent.
export function overlayChoices(w: Pick<Workspace, "samples" | "plot_views">, base: Sample, plot: PlotState) {
  if (!plot.visible || !["scatter", "histogram"].includes(plot.kind)) return [];
  const drawn = overlaySources(w, base, plot);
  const choices: ProjectionChoice[] = [];
  const first = choiceId(base.id, plot.population_gate_id);
  for (const sample of w.samples) {
    const x = matchAxis(base, sample, plot.settings.x);
    const y = plot.kind === "histogram" ? x : matchAxis(base, sample, plot.settings.y);
    if (typeof x !== "number" || typeof y !== "number") continue;
    for (const gate of [null, ...sample.gates]) {
      const parentCount = gate ? gate.count : sample.events;
      if (!count(parentCount) || parentCount > sample.events || gate?.available === false) continue;
      const gateId = gate?.id ?? null;
      const id = choiceId(sample.id, gateId);
      const projected = drawn.filter(
        (s) =>
          !s.selected &&
          s.sample.id === sample.id &&
          s.plot.population_gate_id === gateId &&
          s.data.population_total === parentCount &&
          s.data.total === sample.events,
      );
      const rendered = projected[0];
      const projection: PlotState = rendered?.plot ?? {
        ...plot,
        id: "overlay-" + id,
        population_gate_id: gateId,
        selected_gate_id: null,
        settings: { ...plot.settings, x, y },
      };
      const entry = {
        id,
        sample,
        gateId,
        gate: gate?.name ?? null,
        plot: projection,
        parentCount,
        rendered: rendered ? { ...rendered, id } : undefined,
      };
      if (id === first) choices.unshift(entry);
      else choices.push(entry);
      for (const extra of projected.slice(1)) {
        const alias = JSON.stringify([sample.id, gateId, extra.plot.id]);
        choices.push({
          ...entry,
          id: alias,
          variant: extra.plot.name,
          plot: extra.plot,
          rendered: { ...extra, id: alias },
        });
      }
    }
  }
  return choices[0]?.id === first ? choices : [];
}

// Match one primary projection per sample. Never silently replace an unavailable
// or ambiguous same-name parent with All, or a primary drawing with a variant.
export function matchedPopulation(options: ProjectionChoice[], name: string | null) {
  // Empty labels cannot identify corresponding populations across samples.
  if (!options.length || name === "") return;
  if (name !== null) {
    const gates = options[0].sample.gates.filter((g) => g.name === name);
    if (gates.length > 1) return;
    if (gates.length === 1)
      return options.find((c) => !c.variant && c.gateId === gates[0].id);
  }
  return options.find((c) => !c.variant && c.gateId === null);
}

function sampleGroups(choices: ProjectionChoice[], includeBase = false) {
  const groups = new Map<string, ProjectionChoice[]>();
  for (const choice of choices) {
    if (!includeBase && choice.sample.id === choices[0].sample.id) continue;
    const group = groups.get(choice.sample.id);
    if (group) group.push(choice);
    else groups.set(choice.sample.id, [choice]);
  }
  return groups;
}

export function sampleMatches(choices: ProjectionChoice[]) {
  const matches = new Map<string, ProjectionChoice>();
  for (const [sample, group] of sampleGroups(choices)) {
    const match = matchedPopulation(group, choices[0].gate);
    if (match) matches.set(sample, match);
  }
  return matches;
}

// The sample picker allows a second population from an already-used sample.
// Only Auto can fall back to All. Explicit names must resolve uniquely even
// when one of the identically named gates has no available preview.
// The Add dialog can choose another population from the original tube.
// Drag/drop still excludes the host sample and auto-matches other tubes.
export function overlaySampleRows(choices: ProjectionChoice[], layers: OverlayLayer[], includeBase = false) {
  const used = new Set(layers.map(row => row.id));
  return [...sampleGroups(choices, includeBase).values()].flatMap(group => {
    const auto = matchedPopulation(group, choices[0].gate);
    const count = new Map<string, number>();
    for (const gate of group[0].sample.gates) count.set(gate.name, (count.get(gate.name) ?? 0) + 1);
    const gates = new Map<string | null, string>();
    for (const c of group) {
      if (c.variant !== undefined || used.has(c.id)) continue;
      if (c.gate === null || (c.gate && count.get(c.gate) === 1)) gates.set(c.gate, c.id);
    }
    return gates.size ? [{ choice: auto ?? group[0], auto: auto && !used.has(auto.id) ? auto.id : undefined, gates }] : [];
  });
}

export function overlayGateOptions(
  rows: ReturnType<typeof overlaySampleRows>,
  includeAuto: boolean,
  selected?: string | null,
) {
  const names = new Set<string | null | undefined>();
  if (includeAuto) names.add(undefined);
  names.add(null);
  for (const row of rows) for (const gate of row.choice.sample.gates) if (gate.name) names.add(gate.name);
  // Keep a chosen name visible when a sample changes. Never switch to a
  // different population or apply only the portion that still matches.
  if (selected !== undefined) names.add(selected);
  return [...names].map(name => {
    const ids = rows.map(row => name === undefined ? row.auto : row.gates.get(name));
    const available = ids.filter(id => id !== undefined);
    return { name, count: available.length, ids: available.length === rows.length ? available : [] };
  });
}

export function requestedLayers(choices: ProjectionChoice[], samples: string[]) {
  if (!samples.length) return [];
  const matches = sampleMatches(choices);
  return [...new Set(samples)].flatMap((id) => {
    const target = matches.get(id);
    return target ? [target.id] : [];
  });
}

function sameShape(a: OverlayQueryShape, b: OverlayQueryShape) {
  return (
    a.type === b.type &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([k, v]) => JSON.stringify(v) === JSON.stringify(b[k as keyof OverlayQueryShape]))
  );
}
function validStats(s: GateSummary["x"] | null, n: number, request: OverlayRequest) {
  if (!s || s.count !== n || !count(s.valid_count) || s.valid_count > n) return false;
  if (s.valid_count === 0 && (s.mean !== null || s.median !== null)) return false;
  if (s.valid_count > 0 && (s.mean === null || s.median === null)) return false;
  // Null is an explicit unresolved peak. An omitted field means the
  // response cannot be used to satisfy this request.
  if (request.hpcv && s.hpcv !== null &&
      (s.hpcv === undefined || !Number.isFinite(s.hpcv) || s.hpcv < 0 || !s.valid_count)) return false;
  if (request.percentiles?.length && (
    !Array.isArray(s.percentiles) ||
    s.percentiles.length !== request.percentiles.length ||
    s.percentiles.some((v) => s.valid_count === 0 ? v !== null : !Number.isFinite(v))
  )) return false;
  return [s.mean, s.median, s.sd, s.cv, s.geometric_mean, s.p05, s.p95].every(
    (v) => v === null || Number.isFinite(v),
  );
}
function percentage(value: number | null, n: number, d: number) {
  return d === 0
    ? value === null
    : value != null && Number.isFinite(value) && Math.abs(value - (100 * n) / d) < 1e-9;
}
function validDrawing(data: PlotData, request: OverlayRequest, choice: ProjectionChoice) {
  if (
    data.available !== true ||
    data.sample_id !== request.sample_id ||
    data.plot_id !== request.plot_id ||
    data.total !== choice.sample.events ||
    data.population_total !== choice.parentCount ||
    !data.bounds.every(Number.isFinite) ||
    data.bounds[1] <= data.bounds[0] ||
    data.bounds[3] <= data.bounds[2]
  )
    return false;
  if (choice.plot.kind === "histogram") {
    const h = data.histogram;
    return (
      !!h &&
      count(h.included) &&
      count(h.excluded) &&
      h.included + h.excluded === choice.parentCount &&
      h.bins.length > 0 &&
      h.bins.every(
        (b, i) =>
          count(b.count) &&
          Number.isFinite(b.x0) &&
          Number.isFinite(b.x1) &&
          b.x1 > b.x0 &&
          (!i || b.x0 === h.bins[i - 1].x1),
      ) &&
      h.bins.reduce((n, b) => n + b.count, 0) === h.included
    );
  }
  return (
    !data.histogram &&
    data.points.length === data.shown &&
    data.shown <= choice.parentCount &&
    data.points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
  );
}
export function checkedOverlay(request: OverlayRequest, choice: ProjectionChoice, response: OverlayResponse) {
  const { settings: q } = response,
    p = choice.plot.settings;
  const validScale = (axis: "x" | "y") => {
    const s = q[(axis + "_transform") as "x_transform" | "y_transform"],
      t = p[(axis + "_transform") as "x_transform" | "y_transform"];
    return (
      q[axis] === p[axis] &&
      Object.keys(s).length === Object.keys(t).length &&
      Object.entries(t).every(([k, v]) => s[k as keyof typeof s] === v)
    );
  };
  if (
    response.base_sample_id !== request.base_sample_id ||
    response.plot_id !== request.plot_id ||
    response.sample_id !== request.sample_id ||
    response.sample_id !== choice.sample.id ||
    response.gate_id !== request.gate_id ||
    response.gate_id !== choice.gateId ||
    response.parent_count !== choice.parentCount ||
    response.total !== choice.sample.events ||
    response.kind !== choice.plot.kind ||
    !validScale("x") ||
    (response.kind !== "histogram" && !validScale("y")) ||
    (request.preview
      ? !response.preview || !validDrawing(response.preview, request, choice)
      : response.preview !== null) ||
    response.results.length !== request.shapes.length ||
    response.results.some(
      (r, i) =>
        !sameShape(request.shapes[i], r.shape) ||
        !count(r.count) ||
        r.count > choice.parentCount ||
        !percentage(r.percent_parent, r.count, choice.parentCount) ||
        !percentage(r.percent_total, r.count, choice.sample.events) ||
        !validStats(r.x, r.count, request) ||
        (response.kind === "histogram" ? r.y !== null : !validStats(r.y, r.count, request)),
    )
  )
    throw Error("Overlay reply does not match the current layer.");
  return response;
}

export interface OverlayPresentation extends OverlayHistogramFormat {
  legend: boolean;
  position?: { x: number; y: number };
}

export interface OverlayConfig extends OverlayPresentation {
  axisPair: string;
  layers: Map<string, OverlayLayer[]>;
  gates: Map<string, OverlayGate[]>;
  // Drafts live in the editor cache only. The workspace receives just the
  // active plot's six presentation values, never the other plots' drafts.
  presentations?: Map<string, OverlayPresentation>;
}
export function projectionKey(sample: Sample, p: PlotState) {
  const axis = (a: "x" | "y") => {
    const channel = sample.channels[p.settings[a]];
    return [
      p.settings[a],
      channel?.name,
      channel?.label,
      p.settings[a === "x" ? "x_transform" : "y_transform"],
    ];
  };
  return JSON.stringify([
    sample.id,
    p.id,
    p.kind,
    p.population_gate_id,
    axis("x"),
    p.kind === "histogram" ? null : axis("y"),
  ]);
}
// Geometry and presentation only. No previews, sample objects or statistics
// survive this dialog. Anonymous workspaces are isolated by object identity.
const anonymous = new WeakMap<object, Map<string, OverlayConfig>>();
const opened = new Map<string, OverlayConfig>();
export function configuration(w: object, scope: string | undefined, sample: Sample, p: PlotState) {
  const owner = scope ? opened : (anonymous.get(w) ?? new Map<string, OverlayConfig>());
  if (!scope) anonymous.set(w, owner);
  const key = JSON.stringify([scope, sample.location, sample.events, projectionKey(sample, p)]);
  return {
    read: () => owner.get(key),
    clear: () => owner.delete(key),
    save: (config: OverlayConfig) => {
      owner.delete(key);
      owner.set(key, config);
      if (owner.size > 48) owner.delete(owner.keys().next().value!);
    },
  };
}
