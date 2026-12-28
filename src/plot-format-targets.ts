import { acceptsGraphic, copyGraphic, type GraphicObject } from "./plot-format-graphics.ts";
import { defaultFormat, textKeys, textChildren, textStyle, type PlotFormat, type TextTarget } from "./plot-format.ts";
import type { PlotAppearance } from "./style-archive";
import type { Workspace } from "./types";
import { aliasValues, type ChannelAliases } from "./channel-aliases.ts";

export type PlotChoice = { id: string; kind: string; name: string };
export type FormatScope = "one" | "sample" | "same" | "all" | "selected" | `plot:${string}`;
// Keep a lone branch intact so changing “All text” still edits the fallback.
export type ObjectSelection = TextTarget | readonly TextTarget[];

export function objectLeaves(selection: ObjectSelection, spectrum = false) {
  const keys = typeof selection === "string" ? [selection] : selection;
  return [...new Set(keys.flatMap(textChildren))]
    .filter(id => !spectrum || (id !== "xLabel" && id !== "gateLabel"));
}

export function toggleObject(selected: ObjectSelection, key: TextTarget, spectrum = false): ObjectSelection {
  if (selected === "all" || key === "all") return key;
  const rows = typeof selected === "string" ? [selected] : selected;
  const leaves = objectLeaves(selected, spectrum);
  const group = objectLeaves(key, spectrum);
  const removing = group.every(id => leaves.includes(id));
  // Split a branch only if part of it remains selected.
  const next: TextTarget[] = rows.flatMap<TextTarget>(row => {
    const children = objectLeaves(row, spectrum);
    const rest = children.filter(id => !group.includes(id));
    return rest.length === children.length ? [row] : rest;
  });
  if (!removing) next.push(key);
  return next.length > 1 ? next : next[0] ?? selected;
}

export function objectRange(rows: readonly TextTarget[], from: TextTarget, to: TextTarget): ObjectSelection {
  const a = rows.indexOf(from), b = rows.indexOf(to);
  if (a < 0 || b < 0 || a === b) return to;
  if (from === "all" || to === "all") return "all";
  // Crossing an expanded branch on the way to its first child should not
  // include siblings beyond the end of the range. A collapsed row is atomic.
  const range = rows.slice(Math.min(a, b), Math.max(a, b) + 1);
  const result = range.filter((key, i) => {
    if (!i || i === range.length - 1) return true;
    const children = textChildren(key);
    return !textChildren(range[i + 1]).every(id => children.includes(id));
  });
  const unique = result.filter(key => !result.some(other => other !== key &&
    textChildren(key).every(id => textChildren(other).includes(id))));
  return unique.length === 1 ? unique[0] : unique;
}

export type FormatPlan = {
  targets: ReadonlySet<string>;
  value: PlotFormat;
  object?: ObjectSelection;
  graphic?: GraphicObject;
  spectrumOnly?: boolean;
  spectrumPlots?: ReadonlySet<string>;
};

export function formatOptions(
  plots: PlotChoice[],
  workspace?: Workspace | null,
  aliases?: ChannelAliases,
) {
  const owners = new Map<string, { sample: string; owner: string; gate?: string; axes: string; channels: string }>();
  for (const s of workspace?.samples ?? []) {
    const location = [s.location?.plate, s.location?.well].filter(Boolean).join(" ");
    const owner = [location, s.display_name || s.name].filter(Boolean).join(" · ");
    const labels = aliases && aliasValues(aliases, s);
    const gates = new Map(s.gates?.map(g => [g.id, g.name]));
    for (const plot of s.plots) {
      if (plot.kind === "spectrum") {
        const detectors = plot.spectrum?.detectors ?? [];
        owners.set(plot.id, {sample: s.id, owner, axes: detectors.join(" · "), channels: detectors.join(" ")});
        continue;
      }
      const { x, y } = plot.settings;
      const indices = plot.kind === "histogram" ? [x] : [x, y];
      const axes = indices.map(i => labels?.get(i) || s.channels[i]?.label || s.channels[i]?.name)
        .filter(Boolean).join(" × ");
      const channels = indices.flatMap(i => [s.channels[i]?.name, s.channels[i]?.label])
        .filter(Boolean).join(" ");
      owners.set(plot.id, { sample: s.id, owner, axes, channels,
        gate: plot.population_gate_id ? gates.get(plot.population_gate_id) : undefined });
    }
  }
  // The caller supplies just the plots which support formatting.
  return plots.map(plot => ({ ...plot, ...owners.get(plot.id) }));
}

export type FormatChoice = ReturnType<typeof formatOptions>[number];

// The fast path is local to the active sample. Keep the plot ID as the
// option value, even when the name, channels and population all coincide.
export function namedFormats(plots: FormatChoice[], current: string) {
  const owner = plots.find(p => p.id === current)?.sample;
  if (owner === undefined) return [];
  const local = plots.filter(plot => plot.sample === owner);
  const counts = new Map<string, number>();
  for (const p of local) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
  return local.map((p, i) => {
    const info = [p.axes, p.gate].filter(Boolean).join(" · ");
    const full = [p.name, info].filter(Boolean).join(" · ");
    const label = !p.name || counts.get(p.name)! > 1
      ? ["#" + (i + 1), full].filter(Boolean).join(" · ") : p.name;
    return { id: p.id, value: p.id === current ? "one" : "plot:" + p.id,
      label, hint: [p.owner, full].filter(Boolean).join(" · ") };
  });
}

export function formatTargets(
  plots: FormatChoice[],
  current: string,
  scope: FormatScope,
  selected: ReadonlySet<string>,
  graphic?: GraphicObject,
) {
  const source = plots.find(p => p.id === current);
  const result = new Set<string>();
  if (!source) return result;
  for (const plot of plots) {
    const include =
      scope === "selected" ? selected.has(plot.id) :
      scope === "sample" ? source.sample !== undefined && plot.sample === source.sample :
      scope === "same" ? plot.kind === source.kind :
      scope === "all" || (scope === "one" ? plot.id === source.id :
        source.sample !== undefined && plot.sample === source.sample && scope === "plot:" + plot.id);
    if (include && (!graphic || acceptsGraphic(graphic,plot.kind))) result.add(plot.id);
  }
  return result;
}

// Use exactly the same calculation for the preview and Apply. A copied branch
// keeps the destination's other styles. Save the manual swatch beneath an
// automatic gate color so each plot continues to follow its own gates.
export function applyPlotFormat(destination: PlotFormat, plan: FormatPlan, plotId?: string): PlotFormat {
  const { value, object } = plan;
  if (plan.graphic) return copyGraphic(destination,value,plan.graphic);
  if (!object) return value;
  const spectrum = plan.spectrumOnly || (plotId !== undefined && plan.spectrumPlots?.has(plotId));
  const leaves = objectLeaves(object, spectrum);
  if (!leaves.length) return destination;
  const objects = { ...destination.objects };
  const { objects: _source, ...sourceBase } = value;
  const { objects: _target, ...targetBase } = destination;
  for (const id of leaves) {
    // Preserve inheritance. Materialize a fallback only when the destination
    // would otherwise render a different style. Compare manual ink even if
    // an automatic gate color currently masks it.
    const source = textStyle(sourceBase, id);
    const base = textStyle(targetBase, id);
    const patch = { ...value.objects?.[id] };
    for (const key of textKeys) {
      if (patch[key] === undefined && base[key] !== source[key])
        Object.assign(patch, { [key]: source[key] });
    }
    if ((id === "xTicks" || id === "yTicks") && value.weight !== destination.weight)
      patch.weight ??= value.weight;
    if (Object.keys(patch).length) objects[id] = patch;
    else delete objects[id];
  }
  const result: PlotFormat = { ...destination, objects };
  if (!Object.keys(objects).length) delete result.objects;
  return result;
}

// Read the rendered leaves, not the fallback style. If the X axis has
// overrides, choosing the fallback again must still fire a change event.
export function formatSelection(f: PlotFormat, part: ObjectSelection, spectrum = false, objectOnly = false) {
  const ids = objectLeaves(part, spectrum);
  if (!ids.length) ids.push(...objectLeaves("all", spectrum));
  const styles = ids.map(id => textStyle(f, id));
  const weights = ids.filter(id => id === "xTicks" || id === "yTicks")
    .map(id => f.objects?.[id]?.weight ?? f.weight);
  // The global stroke control also owns the plot frame.
  const weight = part === "all" && !objectOnly ? f.weight : weights[0] ?? f.weight;
  const current = { ...f, ...styles[0], weight };
  const mixed = (k: keyof PlotFormat | "visible") => k === "weight"
    ? weights.some(w => w !== weight)
    : textKeys.some(key => key === k && styles.some(style => style[key] !== styles[0][key]));
  return { ids, styles, weights, current, mixed };
}

// A style file may order text parts and properties differently. Compare raw
// overrides so clearing an explicit value still restores inheritance.
export function sameDefaults(a: PlotFormat, b: PlotFormat): boolean {
  if (a === b) return true;
  if ((Object.keys(defaultFormat) as (keyof PlotFormat)[]).some(k => a[k] !== b[k])) return false;
  return textChildren("all").every(id => {
    const left = a.objects?.[id] ?? {};
    const right = b.objects?.[id] ?? {};
    return Object.keys(left).length === Object.keys(right).length &&
      (Object.keys(left) as (keyof typeof left)[]).every(k => left[k] === right[k]);
  });
}

// Pin only plots that were still following this workspace's visible default.
// Existing overrides, including previous pseudocolor palettes, are untouched.
export function preserveLinkedFormats(
  styles: Map<string, PlotAppearance>, plots: PlotChoice[], visible: PlotFormat, next: PlotFormat,
) {
  if (sameDefaults(visible, next)) return styles;
  let result = styles;
  for (const { id } of plots) {
    if (styles.has(id)) continue;
    if (result === styles) result = new Map(styles);
    result.set(id, { format: visible });
  }
  return result;
}
