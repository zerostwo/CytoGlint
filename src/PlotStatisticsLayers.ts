import { gateMatches, supportedPolygonRule, transformMatches } from "./plot-math.ts";
import { isGeometricGate, type Gate, type Shape, type Statistic } from "./types.ts";
import { populationKey } from "./batch-statistics.ts";
import {
  checkedOverlay,
  choiceId,
  type OverlayGate,
  type OverlayRequest,
  type OverlayQueryShape,
  type OverlayResponse,
  type ProjectionChoice,
} from "./overlay-query.ts";
import type { Population, RequestOptions, Results, Source } from "./PlotStatisticsData.ts";

export type OverlayTable = Source & { guides?: OverlayGate[] };
export type Projection = {
  owner: string;
  name: string;
  parent?: Gate;
  basePlot: string;
  query?: { choice: ProjectionChoice; shape: OverlayQueryShape };
};
export type ReadLayer = (req: OverlayRequest) => Promise<OverlayResponse>;

// The same source mask can be projected onto a different population in the
// SAME sample. Gate ID or sample ID alone does not identify a statistics row.
const scopeId = (src: Source) => (src.selected ? src.plot.selected_gate_id : src.plot.population_gate_id);
const valid = (n: number | null) => n !== null && Number.isSafeInteger(n) && n >= 0;
function population(src: Source, gate: Gate | undefined, first: string): Population {
  const n = gate ? gate.count : src.sample.events;
  return {
    ...src,
    gate,
    count: gate?.available === false || !valid(n) ? null : n,
    key: populationKey(src.sample.id, gate?.id ?? null),
    other: !!gate && src.sample.id !== first,
  };
}

// Mirror overlay_query's name + marker mapping, including the uniqueness
// test. A loaded target plot need not have the same detector ordering.
function aligned(base: Source, target: Source) {
  const histogram = base.plot.kind === "histogram";
  if (
    !base.plot.visible ||
    base.plot.kind !== target.plot.kind ||
    (!histogram && base.plot.kind !== "scatter")
  )
    return false;
  function matches(axis: "x" | "y") {
    const a = base.plot.settings,
      b = target.plot.settings;
    const transform = axis === "x" ? "x_transform" : "y_transform";
    const ch = base.sample.channels[a[axis]];
    if (
      !ch ||
      !target.sample.channels[b[axis]] ||
      base.sample.unavailable_channels?.[a[axis]] != null ||
      target.sample.unavailable_channels?.[b[axis]] != null ||
      !transformMatches(a[transform], b[transform])
    )
      return false;
    if (base.sample.id === target.sample.id) return a[axis] === b[axis];
    const same = (c: typeof ch) => c.name === ch.name && c.label === ch.label;
    return (
      !!ch.name.trim() &&
      same(target.sample.channels[b[axis]]) &&
      base.sample.channels.filter(same).length === 1 &&
      target.sample.channels.filter(same).length === 1
    );
  }
  return matches("x") && (histogram || matches("y"));
}

// Use the native geometry and let the gate engine validate all coordinates.
// Never simplify a polygon or approximate a tilted quadrant by a rectangle.
function supported(shape: Shape, hist: boolean) {
  if (hist) return shape.type === "range" && shape.min < shape.max;
  switch (shape.type) {
    case "polygon":
      return shape.vertices.length >= 3;
    case "quadrant":
      return shape.center?.length === 2 && shape.rays?.length === 4 &&
        Number.isInteger(shape.part) && shape.part >= 0 && shape.part < 4;
    case "rectangle":
      return shape.x_min < shape.x_max && shape.y_min < shape.y_max;
    case "ellipse":
      return shape.rx > 0 && shape.ry > 0;
    default:
      return false;
  }
}

export function layerPopulations(sources: Source[], base: OverlayTable): Population[] {
  const { sample, plot, view } = base;
  if (!sources.length || !view || view.id !== plot.id || view.sample_id !== sample.id) return [];
  const first = sources[0].sample.id;
  // Only the plot's drawn gates are shared. Same-name (or same-ID) children
  // belonging to a different sample are not definitions for this overlay.
  const children = view.gates
    .filter(isGeometricGate)
    .filter(
      (g) =>
        gateMatches(g, plot.settings) &&
        g.parent_id === plot.population_gate_id &&
        (g.owner_plot_id == null || g.owner_plot_id === plot.id),
    );
  const rows: Population[] = [];
  for (const src of sources) {
    const id = src.sample.id,
      scope = scopeId(src);
    if (src.layer == null || (src.view && (src.view.sample_id !== id || src.view.id !== src.plot.id)))
      continue;
    const parent = scope === null ? undefined : src.sample.gates.find((g) => g.id === scope);
    if ((scope !== null && !parent) || (src.selected && !parent)) continue;
    const root = population(src, parent, first);
    rows.push(root);
    const choice: ProjectionChoice | undefined =
      root.count !== null && root.count <= src.sample.events && aligned(base, src)
        ? {
            id: choiceId(id, scope),
            sample: src.sample,
            plot: src.plot,
            gateId: scope,
            gate: parent?.name ?? null,
            parentCount: root.count,
          }
        : undefined;
    function project(name: string, shape: OverlayQueryShape, tag: string, gate?: Gate, eligible = true) {
      const query =
        choice && eligible && supported(shape, plot.kind === "histogram") ? { choice, shape } : undefined;
      rows.push({
        ...src,
        gate,
        count: null,
        other: sample.id !== first,
        key: JSON.stringify(["projected", sample.id, plot.id, id, scope, tag, shape]),
        projection: { owner: sample.id, basePlot: plot.id, name, parent, query },
      });
    }
    for (const gate of children) {
      if (sample.id === id && scope === plot.population_gate_id) {
        rows.push(population(src, gate, first));
      } else {
        // Include the rule in both the request and the cache key. The same
        // vertices can classify boundary events differently without it.
        const shape = gate.polygon_rule === undefined
          ? gate.shape
          : { ...gate.shape, polygon_rule: gate.polygon_rule };
        project(
          gate.name,
          shape,
          "native:" + gate.id,
          gate,
          gate.available !== false && valid(gate.count) && supportedPolygonRule(gate, plot.kind),
        );
      }
    }
    base.guides?.forEach((g, i) => project(g.name, g.shape, "guide:" + i));
  }
  return rows;
}

type LayerValue = { status: "ready"; count: number; statistics: Statistic[] };
type Batch = { keys: string[]; req: OverlayRequest; choice: ProjectionChoice };
// Fixed summary fields share a cache. Optional ranks and HPCV must not
// reuse a previous reply missing those fields or in a different rank order.
// Only complete validated responses enter a revision's cache.
export function layerReader(read: ReadLayer | undefined) {
  const cache = new Map<string, LayerValue>();
  return async (rows: Population[], values: Results, options: RequestOptions, current: () => boolean) => {
    const signature = JSON.stringify([options.hpcv, options.percentiles]);
    const batches: Batch[] = [];
    const seen = new Set<string>();
    for (const { projection, key } of rows) {
      if (!projection || seen.has(key)) continue;
      seen.add(key);
      if (!projection.query || !read) {
        values.set(key, { status: "unavailable" });
        continue;
      }
      const ready = cache.get(signature + key);
      if (ready) {
        values.set(key, ready);
        continue;
      }
      const { choice, shape } = projection.query;
      let batch = batches.at(-1);
      if (!batch || batch.choice !== choice || batch.keys.length >= 8) {
        const req: OverlayRequest = {
          base_sample_id: projection.owner,
          plot_id: projection.basePlot,
          sample_id: choice.sample.id,
          gate_id: choice.gateId,
          preview: false,
          shapes: [],
          ...(options.hpcv ? { hpcv: true } : {}),
          ...(options.percentiles.length ? { percentiles: options.percentiles } : {}),
        };
        batch = { req, choice, keys: [] };
        batches.push(batch);
      }
      batch.keys.push(key);
      batch.req.shapes.push(shape);
    }
    if (!read) return;
    for (const { req, choice, keys } of batches) {
      if (!current()) return;
      try {
        const raw = await read(req);
        if (!current()) return;
        const { results } = checkedOverlay(req, choice, raw);
        const {
          sample,
          plot: { settings },
        } = choice;
        for (const [i, r] of results.entries()) {
          const statistics: Statistic[] = [];
          statistics[settings.x] = { ...r.x, channel: sample.channels[settings.x].name };
          if (r.y) statistics[settings.y] = { ...r.y, channel: sample.channels[settings.y].name };
          const value: LayerValue = { status: "ready", count: r.count, statistics };
          if (cache.size >= 512) cache.delete(cache.keys().next().value!);
          cache.set(signature + keys[i], value);
          values.set(keys[i], value);
        }
      } catch (error) {
        for (const key of keys) values.set(key, { status: "failed", detail: String(error) });
      }
    }
  };
}
