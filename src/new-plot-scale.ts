import { parameterTransform, scatterParameter } from "./axis-channel.ts";
import { analysisOptions, type AnalysisOptions } from "./analysis-options.ts";
import { loadEmissionAxisPreferences } from "./emission-axis-preferences.ts";
import { nextGateAxes } from "./gate-axis-suggestions.ts";
import type { CreatePlotInput, Sample, Transform } from "./types";

type Scale = AnalysisOptions["fluorescenceScale"];
type Family = NonNullable<CreatePlotInput["parameter_selection"]>;
type Target = Pick<
  Sample,
  "id" | "plots" | "gates" | "channels" | "active_plot_id" | "hidden_channel_indices" | "unavailable_channels"
>;

// Mirror new_plot_selection.rs only when explicit axes are requested. A second
// set_plot_axes command would introduce a second undo step and could sync peers.
const debug = (name: string) => /^(Ref-L|Weight|Pressure)/.test(name);
const scatter = (name: string) =>
  /^(?:(?:FS|SS)(?: |$)|FSC|SSC|BSSC|VSSC|LightLoss \((?:Imaging|Violet)\))/.test(name);

function family(name: string) {
  if (["MFI-H", "MFI-A", "Channels", "Width"].includes(name) || debug(name)) return;
  if (/[-_]Area$/.test(name)) return "area";
  if (/[-_]Height$/.test(name)) return "height";
  if (name.includes("EventWidth")) return;
  if (name.length > 2 && name.endsWith("-A")) return "area";
  if (name.length > 2 && name.endsWith("-W")) return;
  if (name !== "Time" && name !== "Count") return "height";
}

function pair(sample: Target, preferred: Family, histogram: boolean) {
  const { channels, plots } = sample;
  const name = (i: number) => channels[i]?.name;
  const visible = channels
    .map((_, i) => i)
    .filter(
      (i) =>
        !sample.hidden_channel_indices?.includes(i) &&
        sample.unavailable_channels?.[i] == null &&
        !debug(name(i)),
    );
  if (visible.length < 2) return;
  for (const wanted of [preferred, preferred === "height" ? "area" : "height"]) {
    const candidates = visible.filter((i) => family(name(i)) === wanted);
    for (const x of candidates) {
      if (histogram) {
        if (!plots.some((p) => p.kind === "histogram" && name(p.settings.x) === name(x)))
          return [x, visible[1]];
        continue;
      }
      for (const y of candidates) {
        if (name(x) === name(y) || scatter(name(x)) !== scatter(name(y))) continue;
        const used = plots.some(
          ({ kind, settings: s }) =>
            kind !== "histogram" &&
            kind !== "spectrum" &&
            ((name(s.x) === name(x) && name(s.y) === name(y)) ||
              (name(s.y) === name(x) && name(s.x) === name(y))),
        );
        if (!used) return [x, y];
      }
    }
  }
  return visible.slice(0, 2);
}

function population({ plots, gates }: Target) {
  for (let i = plots.length - 1; i >= 0; i--)
    if (plots[i].population_gate_id != null) return plots[i].population_gate_id;
  let largest = -1n,
    result: string | null = null;
  for (const { id } of gates) {
    if (!/^g\d+$/.test(id)) return gates.at(-1)!.id;
    const n = BigInt(id.slice(1));
    if (n > 18446744073709551615n) return gates.at(-1)!.id;
    if (n >= largest) {
      largest = n;
      result = id;
    }
  }
  return result;
}

function referenceScale(sample: Target, index: number, parent: string | null): Transform {
  const linear = { type: "linear" } as const;
  if (/^TIME/i.test(sample.channels[index].name)) return linear;
  let fallback: Transform | undefined;
  for (let i = sample.plots.length - 1; i >= 0; i--) {
    const p = sample.plots[i],
      s = p.settings;
    if (p.kind === "spectrum") continue;
    const x = s.x === index ? s.x_transform : undefined;
    const y = p.kind !== "histogram" && s.y === index ? s.y_transform : undefined;
    if (p.population_gate_id === parent && (y || x)) return y ?? x!;
    fallback ??= x ?? y;
  }
  return fallback && loadEmissionAxisPreferences().reuse_across_populations ? fallback : linear;
}

// Explicit "Create from gate" is different from an ordinary new plot, whose
// population may also be inherited but whose channels are intentionally unused.
export function gateChildPlot(
  sample: Target,
  id: string,
  requested: Exclude<CreatePlotInput["kind"], "spectrum">,
  preferred: Family,
): CreatePlotInput | undefined {
  const gate = sample.gates.find((g) => g.id === id);
  if (!gate || gate.available === false) return;
  const population = { sample_id: sample.id, population_gate_id: id };
  // Logical, quality and legacy unowned gates have no unique donor plot.
  if (gate.owner_plot_id == null) {
    return {
      ...population,
      kind: requested ?? "density",
      axis_initialization: "references",
      parameter_selection: preferred,
    };
  }
  const owner = sample.plots.find((p) => p.id === gate.owner_plot_id);
  if (!owner || owner.kind === "spectrum") return;
  const kind = requested ?? owner.kind;
  const settings = { ...owner.settings };
  const usable = (i: number) => !!sample.channels[i] && sample.unavailable_channels?.[i] == null;
  if (!usable(settings.x)) return;
  const fromHistogram = owner.kind === "histogram", histogram = kind === "histogram";
  // Count limits are not channel limits, in either direction. A histogram's
  // stored y index is normally a valid dormant channel but may repeat its x.
  const usableY = (i: number) => i !== settings.x && usable(i) &&
    !sample.hidden_channel_indices?.includes(i) && !debug(sample.channels[i].name);
  if (fromHistogram && !histogram) {
    const y = usableY(settings.y) ? settings.y : sample.channels.findIndex((_, i) => usableY(i));
    if (y < 0) return;
    settings.y = y;
    settings.y_transform = parameterTransform(sample.channels[y].name, analysisOptions().fluorescenceScale) ?? referenceScale(sample, y, id);
  }
  if (!histogram && !usable(settings.y)) return;
  if (histogram && !fromHistogram) settings.y_transform = { type: "linear" };
  return {
    ...population,
    kind,
    settings,
    axis_initialization: "explicit",
    axis_ranges: {
      x: owner.axis_ranges?.x ?? null,
      y: fromHistogram === histogram ? owner.axis_ranges?.y ?? null : null,
    },
    ...(kind === "contour" && owner.kind === "contour" ? {
      contour_percent: owner.contour_percent ?? 10,
      show_outliers: owner.show_outliers ?? true,
    } : {}),
  };
}

/** Keep the parent and plot format from the gate's own plot. A manual
 * display range is meaningful only for the channel that supplied it. */
export function suggestedGatePlot(
  sample: Target, id: string, requested: Exclude<CreatePlotInput["kind"], "spectrum">,
  preferred: Family, scale: Scale,
): CreatePlotInput | undefined {
  if (requested === "histogram") return;
  const gate = sample.gates.find(g => g.id === id);
  if (!gate?.owner_plot_id || gate.available === false) return;
  const owner = sample.plots.find(p => p.id === gate.owner_plot_id);
  if (!owner) return;
  const axes = nextGateAxes(sample, gate, owner, preferred);
  if (!axes) return;
  const child = gateChildPlot(sample, id, requested, preferred);
  if (!child?.settings) return;
  const [x, y] = axes;
  const source = (i: number) => i === owner.settings.x ? "x" : i === owner.settings.y ? "y" : undefined;
  const transform = (i: number) => {
    const axis = source(i);
    return axis ? owner.settings[`${axis}_transform`]
      : parameterTransform(sample.channels[i].name, scale) ?? referenceScale(sample, i, id);
  };
  const range = (i: number) => {
    const axis = source(i);
    return axis ? owner.axis_ranges?.[axis] ?? null : null;
  };
  const settings = { ...child.settings, x, y, x_transform: transform(x), y_transform: transform(y) };
  if (scale === "auto") {
    const { axis_ranges, ...input } = child;
    return { ...input, settings, axis_initialization: "references" };
  }
  return { ...child, settings, axis_ranges: { x: range(x), y: range(y) } };
}

export function scaleNewPlot(
  input: CreatePlotInput,
  sample: Target | undefined,
  scale: Scale,
): CreatePlotInput {
  if (
    !sample ||
    scale === "auto" ||
    sample.id !== input.sample_id ||
    !input.kind ||
    input.kind === "spectrum" ||
    input.spectrum ||
    input.settings ||
    input.axis_ranges !== undefined ||
    input.axis_initialization !== "references" ||
    !input.parameter_selection
  )
    return input;
  const histogram = input.kind === "histogram";
  const axes = pair(sample, input.parameter_selection, histogram);
  if (!axes) return input;
  const [x, y] = axes;
  const parent = input.population_gate_id === undefined ? population(sample) : input.population_gate_id;
  const name = (i: number) => sample.channels[i].name;
  // Preserve ordinary linear scatter reference ranges. Override a nonlinear
  // donor on the new plot only, never the reference plot or its gates.
  const needsDefault = (i: number) => scatterParameter(name(i))
    ? !scatter(name(i)) || referenceScale(sample, i, parent).type !== "linear"
    : !!parameterTransform(name(i), scale) && !/^time/i.test(name(i));
  if (!needsDefault(x) && (histogram || !needsDefault(y))) return input;
  const transform = (i: number) => parameterTransform(name(i), scale) ?? referenceScale(sample, i, parent);
  const active = sample.plots.find((p) => p.id === sample.active_plot_id);
  const { parameter_selection, ...request } = input;
  return {
    ...request,
    axis_initialization: "explicit",
    population_gate_id: parent,
    settings: {
      x,
      y,
      x_transform: transform(x),
      y_transform: histogram ? { type: "linear" } : transform(y),
      max_points: active?.settings.max_points ?? 20000,
    },
  };
}
