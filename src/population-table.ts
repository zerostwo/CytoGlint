import type { Gate, Sample, Statistic } from "./types";

const fields = [
  "count",
  "valid_count",
  "mean",
  "median",
  "sd",
  "cv",
  "robust_sd",
  "robust_cv",
  "p05",
  "p25",
  "p75",
  "p95",
  "min",
  "max",
  "geometric_mean",
] as const;

// Quote text (including multiline channel labels), neutralize spreadsheet formulas
// and keep numeric cells numeric. Missing measurements must never turn into zeros.
function cell(value: string | number | boolean | null | undefined) {
  if (typeof value !== "string") return value == null ? "" : String(value);
  const text = /^\s*[=+@-]/.test(value) ? "'" + value : value;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function populationCsv(
  sample: Sample,
  scope: Gate | undefined,
  statistics: Statistic[],
) {
  const parent = sample.gates.find((g) => g.id === scope?.parent_id);
  const extra = statistics.some((s) => s.ncf_156)
    ? (["mean", "cv", "robust_sd", "robust_cv", "p05", "p10", "p20", "p25",
        "p75", "p80", "p84", "p90", "p95"] as const) : [];
  const header = [
    "sample_id",
    "sample",
    "total_events",
    "layer",
    "compensated",
    "gate_id",
    "population",
    "parent_id",
    "parent",
    "parent_events",
    "population_events",
    "percent_parent",
    "percent_total",
    "channel_index_0",
    "channel",
    "label",
    "available",
    "unavailable_reason",
    ...fields.map((k) => (k === "cv" || k === "robust_cv" ? k + "_ratio" : k)),
    ...extra.map((k) => "ncf_156_" + k + (k.endsWith("cv") ? "_ratio" : "")),
  ];
  const rows = statistics.map((s, i) =>
    [
      sample.id,
      sample.name,
      sample.events,
      "current",
      sample.compensated,
      scope?.id,
      scope?.name ?? "All events",
      parent?.id,
      parent?.name ?? "All events",
      parent ? parent.count : sample.events,
      scope ? scope.count : sample.events,
      scope?.percent_parent,
      scope?.percent_total,
      i,
      s.channel,
      sample.channels[i]?.label,
      s.available !== false,
      s.unavailable_reason,
      ...fields.map((key) => (s.available === false ? null : s[key])),
      ...extra.map((key) => (s.available === false ? null : s.ncf_156?.[key])),
    ]
      .map(cell)
      .join(","),
  );
  return "\uFEFF" + [header.join(","), ...rows].join("\r\n") + "\r\n";
}

// A plot cannot use a gate that depends on itself, including logical operands.
export function dependentGates(gates: Gate[], plotId: string) {
  const blocked = new Set<string>();
  const children = new Map<string, string[]>();
  for (const g of gates) {
    if (g.owner_plot_id === plotId) blocked.add(g.id);
    for (const id of [g.parent_id, g.logic?.left_id, g.logic?.right_id]) {
      if (!id) continue;
      if (!children.has(id)) children.set(id, []);
      children.get(id)!.push(g.id);
    }
  }
  for (const id of blocked)
    for (const child of children.get(id) ?? []) blocked.add(child);
  return blocked;
}

export function gateRows(samples: Sample[]) {
  return samples.flatMap((sample) => {
    const byId = new Map(sample.gates.map((g) => [g.id, g]));
    return sample.gates.map((gate) => {
      const parent = gate.parent_id ? byId.get(gate.parent_id) : undefined;
      return {
        sample,
        gate,
        parent,
        denominator: gate.parent_id ? parent?.count : sample.events,
      };
    });
  });
}
export function gateTableCsv(samples: Sample[]) {
  const rows = gateRows(samples).map(({ sample, gate, parent, denominator }) =>
    [
      sample.id,
      sample.name,
      sample.location?.plate,
      sample.location?.well,
      sample.events,
      sample.compensated,
      gate.id,
      gate.name,
      gate.parent_id,
      parent?.name ?? "All events",
      denominator,
      gate.count,
      gate.percent_parent,
      gate.percent_total,
      gate.available !== false,
      gate.unavailable_reason,
    ]
      .map(cell)
      .join(","),
  );
  return (
    "\uFEFFsample_id,sample,plate,well,total_events,compensated,gate_id,gate,parent_id,parent,parent_events,events,percent_parent,percent_total,available,reason\r\n" +
    rows.join("\r\n") +
    "\r\n"
  );
}
