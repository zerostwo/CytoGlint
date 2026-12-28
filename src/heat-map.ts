import { heatGain, signalMetric } from "./batch-gain.ts";
import { matchFit, fitInputs, type HeatFit } from "./batch-fits.ts";
import { compileFormulas, type Formula } from "./batch-formula.ts";
import { type ChannelField, fieldInputs } from "./batch-statistics.ts";
import { fieldCells, gateNames, measure, type BatchSample, type Metric, type Label } from "./batch-data.ts";

export const palettes = {
  teal: ["#ebf8f6", "#05756a"],
  blue: ["#f2f7ff", "#154ca7"],
  warm: ["#fff8df", "#b33716"],
  split: ["#1f5fa8", "#fafafa", "#b93625"],
  blueYellow: ["#298bc9", "#ffe67f"],
  redBlue: ["#fa6866", "#298bc9"],
} as const;
export interface HeatOptions {
  hidden?: boolean;
  metric: Metric;
  fit?: HeatFit;
  formula?: Formula;
  fields?: ChannelField[];
  gate: string;
  parameter: string;
  palette: keyof typeof palettes;
  mode: "auto" | "manual" | "threshold";
  low: string;
  high: string;
  threshold: string;
}
export function heatSwatch(palette: HeatOptions["palette"], mode: HeatOptions["mode"]) {
  const stops = palettes[palette];
  const colors = mode === "threshold" ? [stops[0] + " 50%", stops[stops.length - 1] + " 50%"] : stops;
  return "linear-gradient(to right, " + colors.join(", ") + ")";
}

export const defaults: HeatOptions = {
  metric: "events",
  gate: "",
  parameter: "",
  palette: "teal",
  mode: "auto",
  // Empty until the first manual edit. Zero and 100 can be intentional limits.
  low: "",
  high: "",
  threshold: "50",
};
// The automatic range is a live estimate, never a replacement for previously
// entered bounds. Older saved maps already carry both bounds.
export function heatModeChange(
  config: HeatOptions,
  mode: HeatOptions["mode"],
  { low, high }: Pick<ReturnType<typeof heatSeries>, "low" | "high">,
): Partial<HeatOptions> {
  if (mode !== "manual" || config.low || config.high) return { mode };
  return low != null && high != null && high > low
    ? { mode, low: String(low), high: String(high) }
    : { mode, low: "0", high: "100" };
}

export const formats = { 6: [2, 3], 12: [3, 4], 24: [4, 6], 48: [6, 8], 96: [8, 12], 384: [16, 24] } as const;
export type Layout = keyof typeof formats;
// Tube numbers are 1-based positions in source order, not acquisition times.
export type HeatTubes = [well: string, tube: number][];
export function mapPlate(
  samples: BatchSample[],
  plate: string,
  layout: Layout | readonly [number, number],
  choices: HeatTubes = [],
) {
  const [rows, columns] = typeof layout === "number" ? formats[layout] : layout;
  const cells = Array.from({ length: rows * columns }, (_, i) => ({
    id: String.fromCharCode(65 + Math.floor(i / columns)) + ((i % columns) + 1),
    samples: [] as BatchSample[],
  }));
  const byWell = new Map(cells.map((c) => [c.id, c]));
  const chosen = new Map(choices);
  let outside = 0;
  for (const s of samples) {
    if (!plate || s.plate !== plate) continue;
    const cell = byWell.get(s.well);
    if (cell) cell.samples.push(s);
    else outside++;
  }
  const wells = cells.map((cell) => {
    const tube = chosen.get(cell.id) ?? 1;
    const members = cell.samples;
    const ids = new Set(members.map((m) => m.id));
    // A duplicated identity or stale selection must never fall through to another tube.
    const selected =
      ids.size === members.length && !ids.has("") && Number.isInteger(tube) && tube >= 1
        ? members[tube - 1]
        : undefined;
    const status = !members.length
      ? "empty"
      : !selected
        ? "ambiguous"
        : members.length === 1
          ? "assigned"
          : tube === 1
            ? "first"
            : "selected";
    return { ...cell, tube: selected ? tube : null, selected, status };
  });
  return { rows, columns, wells, outside, names: gateNames(samples) };
}

export function heatInputs(
  gates: string[],
  l: Label = (en) => en,
  fields: ChannelField[] = [],
  saved = false,
  fit?: HeatFit,
) {
  return [
    { id: "value", name: l("Current metric", "当前指标") },
    { id: "events", name: l("Total events", "总事件") },
    ...(fit ? fitInputs(fit.mode, l) : []),
    ...fieldInputs(fields, saved, l),
    ...gates.map((g) => ({ id: "gate:" + g, name: g + " · " + l("Count", "事件数") })),
  ];
}
export function heatCells(s: BatchSample, config: HeatOptions, names: string[]) {
  const fitted = config.fit ? matchFit(s, config.fit) : undefined;
  const row: Record<string, number | null> = {
    ...fitted?.record?.values,
    ...fieldCells(s, config.fields ?? []),
    value: fitted ? fitted.value : measure(s, config.gate, config.metric, config.parameter),
    events: s.events,
  };
  for (const name of names) row["gate:" + name] = measure(s, name, "count");
  return row;
}
export function heatSeries(grid: ReturnType<typeof mapPlate>, config: HeatOptions) {
  const formula =
    config.formula &&
    compileFormulas(
      [config.formula],
      heatInputs(grid.names, undefined, config.fields, false, config.fit),
      undefined,
      true,
    )[0];
  const matches = grid.wells.map((w) =>
    config.fit && w.selected ? matchFit(w.selected, config.fit) : undefined,
  );
  const values = grid.wells.map((w, i) => {
    const fit = matches[i];
    if (fit && fit.status !== "ok") return null;
    const s = w.selected;
    if (!s) return null;
    return formula
      ? formula(heatCells(s, config, grid.names))
      : fit
        ? fit.value
        : measure(s, config.gate, config.metric, config.parameter);
  });
  const gains = grid.wells.map((w, i) => {
    const sample = w.selected;
    if (!sample?.gains || values[i] == null) return;
    const primary = config.fit
      ? matches[i]?.record?.gain
      : signalMetric(config.metric)
        ? sample.gains.named.get(config.parameter)
        : undefined;
    return heatGain(sample, primary, formula?.refs, config.fields);
  });
  const valid = values.filter((n): n is number => n != null && Number.isFinite(n));
  const parse = (text: string) => (text.trim() ? Number(text) : NaN);
  const low = config.mode === "manual" ? parse(config.low) : valid.length ? Math.min(...valid) : null;
  const high = config.mode === "manual" ? parse(config.high) : valid.length ? Math.max(...valid) : null;
  const threshold = parse(config.threshold);
  const invalid =
    config.mode === "threshold"
      ? !Number.isFinite(threshold)
      : config.mode === "manual" &&
        (low == null || high == null || !Number.isFinite(low) || !Number.isFinite(high) || low >= high);
  const colors = palettes[config.palette];
  const shade = (position: number) => {
    const offset = Math.max(0, Math.min(1, position)) * (colors.length - 1);
    const i = Math.min(colors.length - 2, Math.floor(offset));
    const channel = (hex: string, k: number) => parseInt(hex.slice(k, k + 2), 16);
    const [r, g, b] = [1, 3, 5].map((k) =>
      Math.round(channel(colors[i], k) * (1 - offset + i) + channel(colors[i + 1], k) * (offset - i)),
    );
    return {
      fill: "rgb(" + [r, g, b].join(",") + ")",
      text: 0.299 * r + 0.587 * g + 0.114 * b < 142 ? "white" : "#12273a",
    };
  };
  const paint = (value: number | null) => {
    if (invalid || value == null || low == null || high == null) return { fill: "#edf1f5", text: "#62798b" };
    return shade(
      config.mode === "threshold"
        ? Number(value >= threshold)
        : low === high
          ? 0.5
          : value <= low
            ? 0
            : value >= high
              ? 1
              : Number.isFinite(high - low)
                ? (value - low) / (high - low)
                : (value / 2 - low / 2) / (high / 2 - low / 2),
    );
  };
  return { values, matches, gains, valid: valid.length, low, high, threshold, invalid, paint, shade };
}
