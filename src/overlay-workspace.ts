import { initialHistogramFormat, type HistogramAppearance } from "./histogram-format.ts";
import { addLayers, maxOverlayLayers, type OverlayLayer } from "./overlay-data.ts";
import {
  requestedLayers,
  overlayAxisIssues,
  overlayGateProblem,
  type ProjectionChoice,
  type OverlayGate,
  type OverlayConfig,
  type OverlayPresentation,
} from "./overlay-query.ts";

import type { PlotState, Sample } from "./types";

export type AppliedOverlay = OverlayPresentation & {
  key: string;
  layers: OverlayLayer[];
  gates: OverlayGate[];
  close?: boolean;
  remove?: boolean;
};

// Resolve the entire drag before changing any layer. A missing channel, ambiguous
// gate or exhausted palette must never silently turn a group into a subset.
export function appendSamples(
  key: string,
  choices: ProjectionChoice[],
  ids: string[],
  defaults: Pick<OverlayConfig, "normalize" | "legend">,
  prior?: AppliedOverlay,
  appearance?: HistogramAppearance,
): AppliedOverlay | "limit" | "incompatible" {
  if (!choices.length || (prior && prior.key !== key)) return "incompatible";
  const base = choices[0];
  const others = [...new Set(ids)].filter((id) => id !== base.sample.id);
  const targets = requestedLayers(choices, others);
  if (!others.length || targets.length !== others.length) return "incompatible";
  const start: AppliedOverlay = prior ?? {
    key,
    layers: addLayers([], [base.id]),
    gates: [],
    legend: defaults.legend,
    ...initialHistogramFormat(defaults.normalize, appearance),
  };
  if (start.layers.some((l) => !choices.some((c) => c.id === l.id))) return "incompatible";
  if (new Set([...start.layers.map((l) => l.id), ...targets]).size > maxOverlayLayers) return "limit";
  return {
    ...start,
    layers: addLayers(start.layers, targets).map((l) =>
      targets.includes(l.id) ? { ...l, visible: true } : l,
    ),
  };
}

// Summarize only the incoming tubes. A missing named gate falls back to All,
// while an ambiguous or unavailable gate rejects the entire drop.
export function overlayDropHint(
  result: ReturnType<typeof appendSamples>,
  choices: ProjectionChoice[],
  ids: string[],
  quick: boolean,
  zh: boolean,
  context?: { owner:Sample; plot:PlotState; samples:Sample[] },
) {
  const hint = (label: string, fallback = false) => ({ label, fallback });
  if (result==="incompatible" && context) {
    const {owner,plot,samples}=context;
    const wanted=new Set(ids);
    wanted.delete(owner.id);
    if(!wanted.size)return hint(zh?"请选择其他样本":"Choose another sample");
    const parent=owner.gates.find(g=>g.id===plot.population_gate_id)?.name??null;
    const issues=samples.flatMap(sample=>{
      if(!wanted.has(sample.id))return [];
      const problem=overlayAxisIssues(owner,plot,sample,zh)[0] ?? overlayGateProblem(sample,parent,zh);
      if(!problem)return [];
      const label=[sample.location?.well,compactSource(sample.name,18)].filter(Boolean).join(" · ");
      return [problem+" · "+label];
    });
    if(issues.length)return hint(issues[0]+(issues.length>1?" (+"+(issues.length-1)+")":""));
  }
  if (result === "limit") return hint(zh ? "最多叠加 8 层" : "Up to 8 layers");
  if (result === "incompatible") return hint(zh ? "请检查样本、通道和同名门" : "Check sample, channels and matching gate");
  const requested = new Set(requestedLayers(choices, ids));
  const named = choices.filter(c => requested.has(c.id) && c.gateId !== null).length;
  const all = requested.size - named;
  const label = quick ? (zh ? "叠加" : "Overlay") : (zh ? "预览叠加" : "Preview overlay");
  const counts = [label];
  if (named) counts.push(choices[0].gate + " × " + named);
  if (all) counts.push((zh ? "全部事件" : "All events") + " × " + all);
  if(context && all && choices[0]?.gate!=null){
    const id=choices.find(c=>requested.has(c.id)&&c.gateId===null)?.sample;
    const first=id?.location?.well || (id && compactSource(id.name,14));
    return hint([label,(zh?"无同名门":"No matching gate")+" → "+(zh?"全部事件":"All events")+" × "+all,
      first && all===1 ? first : null, named?choices[0].gate+" × "+named:null].filter(Boolean).join(" · "),true);
  }
  return hint(counts.join(" · "));
}

export function overlayPresentation(value: OverlayPresentation): OverlayPresentation {
  const { normalize, smooth, style, fill, legend, position } = value;
  return { normalize, smooth, style, fill, legend, position };
}

export function editorConfig(
  plotId: string,
  applied: AppliedOverlay,
  prior?: OverlayConfig,
): OverlayConfig {
  const { layers, gates, key } = applied;
  const presentation = overlayPresentation(applied);
  return {
    axisPair: plotId,
    ...presentation,
    presentations: new Map(prior?.presentations).set(key, presentation),
    layers: new Map(prior?.layers).set(key, layers),
    gates: new Map(prior?.gates).set(key, gates),
  };
}

function fitPrefix(chars: string[], suffix: string, fits: (s: string) => boolean) {
  let lo = 0, hi = chars.length;
  let result: string | undefined;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const text = chars.slice(0, mid).join("").trimEnd() + "…" + suffix;
    if (fits(text)) {
      result = text;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return result;
}

// Keep the population legible when the sample name is long. Hosted NCF
// names may already contain both well and acquisition as delimited fields.
export function legendLabel(title: string, gate: string | undefined, fit: (label: string) => boolean) {
  const parts = title.split(" · ");
  const parent = gate ?? parts.at(-1)!;
  const fields = parts.filter((v) => v !== parent);
  const head = [...new Set(fields)].join(" · ");
  const full = head ? head + " · " + parent : parent;
  if (fit(full)) return full;
  // In compact layouts spend the last few pixels on the replicate ID
  // before keeping a filename extension. Never edit the population name.
  const stem = head.replace(/\.(fcs|ncf)$/i, "");
  if (stem && stem !== head && fit(stem + " · " + parent)) return stem + " · " + parent;
  const short = head && fitPrefix(Array.from(head), " · " + parent, fit);
  if (short) return short;
  if (fit(parent)) return parent;
  return fitPrefix(Array.from(parent), "", fit) ?? "…";
}

// Only the unmodified default drawing is equivalent to removing the overlay.
// A custom single-layer colour, opacity, point shape or size must survive OK.
export function plainOverlay(layers: OverlayLayer[], baseId: string, histogram: boolean) {
  if (layers.length !== 1 || layers[0].id !== baseId) return false;
  const row = layers[0];
  const original = addLayers([], [baseId])[0];
  return row.color === original.color && row.opacity === original.opacity &&
    (histogram || !row.marker || row.marker === "square") &&
    (row.weight === undefined || row.weight === (histogram ? 1.45 : 1.7));
}

// An overlay with no visible sources is not a valid workspace projection.
export function switchOverlayLayer(layers: OverlayLayer[], id: string) {
  const row = layers.find((layer) => layer.id === id);
  if (!row || (row.visible && !layers.some((other) => other !== row && other.visible))) return layers;
  return layers.map((l) => l === row ? { ...l, visible: !l.visible } : l);
}

// Shorten a legend as a group. If truncation erased the difference between
// samples, keep the identifying part and the population together. The last
// resort is the visible layer number used in the statistics table.
export function legendLabels(
  rows: readonly { title: string; gate?: string; star?: string }[],
  fits: (value: string) => boolean,
) {
  const labels = rows.map(({ title, gate, star = "" }) =>
    legendLabel(title, gate, text => fits(text + star)) + star);
  const repeated = labels.map((label, i) => labels.indexOf(label) !== i || labels.lastIndexOf(label) !== i);
  if (!repeated.some(Boolean)) return labels;
  const parts = rows.map(({ title, gate }) => {
    const fields = title.split(" · ");
    const parent = gate ?? fields.at(-1)!;
    const head = fields.filter(s => s !== parent).join(" · ").replace(/\.(fcs|ncf)$/i, "");
    return { head: Array.from(head), parent };
  });
  const result = labels.map((label, i) => {
    if (!repeated[i]) return label;
    const { head, parent } = parts[i];
    const star = rows[i].star ?? "";
    const peers = parts.filter((_, j) => i !== j && labels[j] === label);
    let prefix = 0, end = head.length;
    while (prefix < end && peers.every(p => p.head[prefix] === head[prefix])) prefix++;
    while (end > prefix && peers.every(p =>
      p.head.at(end - head.length - 1) === head[end - 1])) end--;
    // Keep common zeros and the rest of a short replicate or well number.
    while (prefix && /[0-9]/.test(head[prefix - 1])) prefix--;
    while (end < head.length && /[0-9]/.test(head[end])) end++;
    const suffix = " · " + parent + star;
    if (end > prefix) {
      const tail = head.slice(prefix, end).join("") + (end < head.length ? "…" : "");
      const full = head.slice(0, prefix).join("") + tail + suffix;
      if (fits(full)) return full;
      return fitPrefix(head.slice(0, prefix), tail + suffix, fits) ?? label;
    }
    return label;
  });
  if (new Set(result).size === result.length) return result;
  // Number all rows in this case so a real sample name cannot impersonate
  // a generated number. The full name stays in the legend tooltip.
  return rows.map(({ title, gate, star = "" }, i) => {
    const key = "#" + (i + 1);
    const label = legendLabel(title, gate, s => fits(key + " " + s + star));
    const numbered = key + " " + label + star;
    return fits(numbered) ? numbered : key + star;
  });
}

type LegendRect = { left: number; top: number; width: number; height: number };

// Prefer the original top right. Only move if another corner covers fewer
// gate controls. Hit testing, exports and the actual canvas use the same box.
export function placeLegend<T extends LegendRect>(
  area: LegendRect, box: T, points: readonly (readonly [number, number])[],
): T {
  const score = (rect: LegendRect) => points.reduce((n, [x, y]) =>
    n + Number(x >= rect.left - 5 && x <= rect.left + rect.width + 5 &&
      y >= rect.top - 5 && y <= rect.top + rect.height + 5), 0);
  let best = box, cost = score(box);
  if (!cost) return box;
  const left = area.left + Math.min(4, Math.max(1, area.width - box.width - 1));
  const top = area.top + Math.max(1, area.height - box.height - 4);
  for (const next of [{ ...box, left }, { ...box, top }, { ...box, left, top }]) {
    const value = score(next);
    if (value < cost) { best = next; cost = value; }
    if (!cost) break;
  }
  return best;
}

// Small native selects can't render nested spans. Keep both ends of long
// names in the option and retain the full source in its title and search.
export function menuTextWidth(value: string) {
  return Array.from(value).reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0);
}
export function compactSource(value: string, limit: number) {
  if (menuTextWidth(value) <= limit) return value;
  const text = Array.from(value.replace(/\.(?:fcs|ncf)(?= · |$)/gi, ""));
  if (menuTextWidth(text.join("")) <= limit) return text.join("");
  let tail = "", front = "";
  while (text.length && menuTextWidth(text.at(-1)! + tail) <= Math.ceil(limit * 0.6))
    tail = text.pop()! + tail;
  while (text.length && menuTextWidth(front + text[0] + "…" + tail) <= limit)
    front += text.shift();
  return front.trimEnd() + "…" + tail.trimStart();
}
