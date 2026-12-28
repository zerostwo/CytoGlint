import { scatterParameter } from "./axis-channel.ts";
import type { Channel, Gate, PlotState, Sample } from "./types";
import type { NewPlotFamily } from "./new-plot-preferences";

type Panel = Pick<Sample, "channels" | "plots" | "gates" | "hidden_channel_indices" | "unavailable_channels">;
const pulse = /[-_ ](?:A|H|AREA|HEIGHT)$/i;
const lineage = new Set([
  "CD45", "CD3", "CD4", "CD8", "CD19", "CD20", "CD14", "CD16", "CD56",
  "CD11B", "CD11C", "NK1.1", "NKP46", "F4/80", "LY6G",
]);

// Use full names only. Substrings such as CD4 in CD45, CD45 in CD45RA,
// mixed stains and arbitrary functional readouts aren't identity evidence.
function parameter(channel: Channel) {
  const name = channel.name.trim().toUpperCase();
  const scatter = /^(FSC|SSC)[-_ ]?(A|AREA|H|HEIGHT)$/.exec(name);
  if (scatter) return scatter[1] + "-" + scatter[2][0];
  if (scatterParameter(name) || /^(?:TIME|EVENT|COUNT|WIDTH|REF-L)|[-_ ](?:W|WIDTH)$/.test(name)) return;
  const base = name.replace(pulse, "");
  const label = channel.label?.trim().toUpperCase().replace(pulse, "");
  let marker = label || base;
  if (label && label !== base) {
    if (lineage.has(base) || /^CD[- ]?\d/.test(base)) return;
    // Some FCS writers include the detector on either end of the stain.
    if (label.startsWith(base) && /^[-_ /:·]/.test(label.slice(base.length)))
      marker = label.slice(base.length).replace(/^[-_ /:·]+/, "");
    else if (label.endsWith(base) && /[-_ /:·]$/.test(label.slice(0, -base.length)))
      marker = label.slice(0, -base.length).replace(/[-_ /:·]+$/, "");
  }
  marker = marker.replace(/^CD[- ]+/, "CD");
  return lineage.has(marker) ? marker : undefined;
}

/** Suggest display channels for this branch only. Never inspect events or infer gates. */
export function nextGateAxes(
  sample: Panel, gate: Gate, owner: PlotState, preferred: NewPlotFamily,
): [number, number] | undefined {
  if (owner.kind === "histogram" || owner.kind === "spectrum") return;
  const keys = sample.channels.map((c, i) =>
    sample.hidden_channel_indices?.includes(i) || sample.unavailable_channels?.[i] != null
      ? undefined : parameter(c));
  const source = [keys[owner.settings.x], keys[owner.settings.y]];
  if (!source[0] || !source[1]) return;
  const scatter = source.includes("FSC-A") && source.includes("SSC-A");
  const singlets = source.includes("FSC-A") && source.includes("FSC-H");
  if (!scatter && !singlets && !source.some(key => key && lineage.has(key))) return;

  // Avoid repeating a marker in the ancestor chain or in a second child
  // of this gate. A sibling branch is free to use the same channels.
  const used = new Set<string>();
  const remember = (plot?: PlotState) => {
    if (!plot || plot.kind === "histogram" || plot.kind === "spectrum") return;
    const { x, y } = plot.settings;
    if (keys[x]) used.add(keys[x]);
    if (keys[y]) used.add(keys[y]);
  };
  const seen = new Set<string>();
  let current: Gate | undefined = gate;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const { owner_plot_id, parent_id }: Gate = current;
    remember(sample.plots.find(p => p.id === owner_plot_id));
    current = sample.gates.find(g => g.id === parent_id);
  }
  for (const p of sample.plots) if (p.population_gate_id === gate.id) remember(p);

  function unique(key: string) {
    const hits = keys.flatMap((k,i) => k === key ? [i] : []);
    if (hits.length === 1) return hits[0];
    // An A/H pair from the same detector is one choice of marker.
    // Different detectors or duplicate measurements are ambiguous.
    if (hits.length !== 2) return;
    const [a, b] = hits.map(i => sample.channels[i].name.trim().toUpperCase());
    if (a.replace(pulse, "") !== b.replace(pulse, "")) return;
    const family = (s: string) => pulse.exec(s)?.[0][1];
    if (!family(a) || !family(b) || family(a) === family(b)) return;
    return hits[family(a) === (preferred === "area" ? "A" : "H") ? 0 : 1];
  }
  const fsc = unique("FSC-A"), height = unique("FSC-H");
  if (scatter && fsc !== undefined && height !== undefined && !used.has("FSC-H"))
    return [fsc, height];
  const side = unique("SSC-A") ?? fsc;
  if (side === undefined) return;
  for (const key of new Set(["CD45", ...keys])) {
    if (!key || !lineage.has(key) || used.has(key)) continue;
    const marker = unique(key);
    if (marker !== undefined) return [marker, side];
  }
}
