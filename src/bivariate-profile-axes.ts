import { validBiVariateAxisView, type BiVariateAxis, type BiVariateAxisView } from "./bivariate-compensation.ts";
import { sourceLogicle } from "./axis-preview.ts";
import type { Transform } from "./types";
import { gridToken } from "./bivariate-profile.ts";

type Views = Record<string, BiVariateAxisView>;
type Gate = { name: string };
type Axis = Pick<BiVariateAxis, "index" | "visible" | "name">;
type Bounds = [number, number] | null;
type Saved = {
  index: number;
  transform: Transform;
  range: Bounds;
  source?: { range: number; below: number; population?: string | null };
};

// Only recognized, numeric controls are display preferences. Neither the
// engine's dictionary keys nor arbitrary nested source metadata may persist.
function transformOf(value: Transform): Transform | undefined {
  switch (value?.type) {
    case "linear": case "log10": return { type: value.type };
    case "asinh": return { type: "asinh", cofactor: value.cofactor };
    case "logicle": return { type: "logicle", t: value.t, w: value.w, m: value.m, a: value.a };
  }
}

function validRange(x: unknown): x is Bounds {
  return x === null || (Array.isArray(x) && x.length === 2 && x.every(Number.isFinite));
}

export function saveGridAxes(axes: Axis[], choice: string, accepted: Views, edited: Set<string>, model: string) {
  const views: Saved[] = [];
  for (const { index, name } of axes) {
    if (!edited.has(name) || !Object.hasOwn(accepted, name)) continue;
    const view = accepted[name];
    const transform = transformOf(view.transform);
    if (!transform || !validRange(view.range) || !validBiVariateAxisView({ transform, range: view.range })) continue;
    const saved: Saved = { index, transform, range: view.range };
    const setting = view.logicle_setting;
    if (setting?.expired) continue;
    if (transform.type === "logicle" && setting?.source) {
      const { range, below_zero, automatic_population } = setting.source;
      const gate = automatic_population?.gate_name;
      if (!Number.isFinite(range) || !Number.isFinite(below_zero)) continue;
      saved.source = { range, below: below_zero,
        ...(gate === undefined ? {} : { population: gate === null ? null : gridToken(gate) }) };
    }
    views.push(saved);
  }
  return { choice: axes.find(a => a.name === choice && a.visible !== false)?.index, views, model };
}

export function readGridAxes(raw: string | null, axes: Axis[], gates: Gate[], model: string) {
  let choice: string | undefined;
  const views: Views = Object.create(null);
  if (raw) try {
    const saved = JSON.parse(raw).axes;
    const items: Saved[] = saved?.views;
    choice = axes.find(a => a.index === saved?.choice && a.visible !== false)?.name;
    if (saved?.model !== model || !Array.isArray(items) || items.length > axes.length ||
      new Set(items.map(i => i.index)).size !== items.length) return { choice, views };
    for (const item of items) {
      const axis = axes.find(a => a.index === item.index);
      if (!axis || !axis.name || axis.visible === false || axes.some(a => a !== axis && a.name === axis.name)) continue;
      const transform = transformOf(item.transform);
      if (!transform || !validRange(item.range)) continue;
      const view: BiVariateAxisView = { transform, range: item.range };
      if (!validBiVariateAxisView(view)) continue;
      if (item.source) {
        const { range, below, population } = item.source;
        if (transform.type !== "logicle" || !Number.isFinite(range) || range <= 1 || !Number.isFinite(below) || below < 0) continue;
        const expected = sourceLogicle(range, below);
        if ((["t", "w", "m", "a"] as const).some(key => !Number.isFinite(expected[key]) ||
          Math.abs(expected[key] - transform[key]) > 1e-10 * Math.max(1, Math.abs(expected[key])))) continue;
        const gate = population === null ? null : population === undefined ? undefined : gates.find(g => gridToken(g.name) === population)?.name;
        if (population !== undefined && gate === undefined) continue;
        view.logicle_setting = { transform, source: { range, below_zero: below,
          ...(gate === undefined ? {} : { automatic_population: { gate_name: gate } }) } };
      }
      views[axis.name] = view;
    }
  } catch { /* Malformed display settings must not prevent opening a sample. */ }
  return { choice, views };
}
