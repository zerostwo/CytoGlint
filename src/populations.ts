import type { Channel, Sample } from "./types";
import { csvCell } from "./file-audit.ts";

export const scatterKeys = ["FSC-A", "SSC-A"];
export const markers = [
  "dead",
  "CD45",
  "CD3",
  "CD4",
  "CD8",
  "NK1.1",
  "CD19",
  "CD11b",
  "F4/80",
  "Ly6G",
  "IFNg",
  "CD86",
  "CD206",
  "Arg1",
  "iNOS",
];
const names: Record<string, RegExp> = {
  CD3: /\bCD3(?:e|ε)?(?![\p{L}\d])/iu,
  CD8: /\bCD8(?:a|α)?(?![\p{L}\d])/iu,
  "FSC-A": /^FSC[ _-]?A$/i,
  "SSC-A": /^SSC[ _-]?A$/i,
  dead: /\b(?:live[\s\/-]*dead|viability|DAPI|7[- ]?AAD)\b/i,
  "NK1.1": /\bNK[ -]?1[._-]?1\b/i,
  "F4/80": /\bF4[ /-]?80\b/i,
  Ly6G: /\bLy[ -]?6G\b/i,
  IFNg: /\bIFN[ -]?(?:gamma|g\b|γ(?!\p{L}))/iu,
};
export type Mapping = Record<string, number>;
export const tumorKeys = ["FSC-A", "SSC-A", "FSC-H", "CD45"];
export function tumorPanel(s: Sample, captions: Channel[]) {
  const mapping: Mapping = {};
  for (const key of tumorKeys) {
    const hits = s.channels.flatMap((c, i) => {
      if (!available(s, i) || captions[i].label !== c.label) return [];
      const test =
        key === "CD45"
          ? /\bCD45\b/i
          : new RegExp("^" + key.replace("-", "[ _-]?") + "$", "i");
      return test.test(c.name) || test.test(c.label || "") ? [i] : [];
    });
    // Prefer height for this specific screen if area and height are both recorded.
    const height = hits.filter((i) => /[-_ ]H$/i.test(s.channels[i].name));
    if (hits.length === 1) mapping[key] = hits[0];
    else if (
      key === "CD45" &&
      hits.length === 2 &&
      height.length === 1 &&
      hits.some(
        (i) =>
          s.channels[i].name.toUpperCase() ===
          s.channels[height[0]].name.toUpperCase().replace(/H$/, "A"),
      )
    )
      mapping[key] = height[0];
  }
  return mapping;
}
export type PopulationInput = {
  tumor?: number;
  sample_id: string;
  scatter: boolean;
  parent: string | null;
  channels: Mapping;
  cuts: Record<string, number>;
};
export type Fit = {
  cut: number | null;
  manual: boolean;
  n: number;
  bounds: [number, number];
  bins: number[];
};
export type PopulationReport = {
  channels?: Channel[];
  screen?: {
    qc: {
      input: { time: number | null; window: number; threshold: number };
      good: number;
      flagged: number;
      reason_counts: number[];
    };
  };
  method: string;
  input: PopulationInput;
  sample_name: string;
  acquisition?: {
    file: string;
    sha: string;
    sd: string;
    well: string;
    name: string;
  };
  preview_token: string;
  fit_events: number;
  total: number;
  immune: number | null;
  unknown: number | null;
  outside: number | null;
  plots: number;
  fits: Record<string, Fit>;
  points: [number, number][];
  cofactor: number;
  rows: {
    id: string;
    name: string;
    parent: string | null;
    depth: number;
    count: number;
    denominator: number;
    median: number | null;
    x: string;
    y: string | null;
    classified: boolean;
    shape: { type: string; vertices?: [number, number][] };
  }[];
};
export function available(s: Sample, i: number) {
  return (
    !s.hidden_channel_indices?.includes(i) &&
    s.unavailable_channels?.[i] === undefined
  );
}
// Avoid CD4/CD45, CD3/CD38 and channel mixes. Ambiguities require a manual choice.
export function matchPanel(s: Sample, channels: Channel[]) {
  const hits = new Map<string, number[]>();
  channels.forEach(({ name, label }, i) => {
    if (!available(s, i)) return;
    const keys = [...markers, ...scatterKeys].filter((k) => {
      const re = names[k] ?? new RegExp("\\b" + k + "\\b", "i");
      return re.test(name) || re.test(label || "");
    });
    for (const k of keys)
      hits.set(k, [...(hits.get(k) ?? []), keys.length === 1 ? i : -1]);
  });
  const mapping: Mapping = {};
  const conflicts: string[] = [];
  for (const [k, v] of hits)
    if (v.length === 1 && v[0] >= 0) mapping[k] = v[0];
    else conflicts.push(k);
  return { mapping, conflicts };
}
export function populationCsv(reports: PopulationReport[]) {
  const lines = [
    [
      "sample_id",
      "sample",
      "method",
      "input_gate",
      "population",
      "parent",
      "events",
      "parent_events",
      "percent_parent",
      "median_channel",
      "median_working",
      "annotation",
      "marker_channels_zero_based",
      "cuts_working",
      "manual_cuts",
      "ncf_file",
      "ncf_sha",
      "sd",
      "well",
    ],
  ];
  for (const r of reports) {
    const start = [
      r.input.sample_id,
      r.sample_name,
      r.input.tumor ? r.method + " k=" + r.input.tumor : r.method,
      r.input.parent ?? "All",
    ];
    const end = [
      JSON.stringify(r.input.channels),
      JSON.stringify(
        Object.fromEntries(Object.entries(r.fits).map(([k, f]) => [k, f.cut])),
      ),
      JSON.stringify(r.input.cuts),
      r.acquisition?.file ?? "",
      r.acquisition?.sha ?? "",
      r.acquisition?.sd ?? "",
      r.acquisition?.well ?? "",
    ];
    const append = (
      name: string,
      parent: string,
      count: number,
      denom: number,
      x = "",
      m = "",
      type = "",
    ) =>
      lines.push([
        ...start,
        name,
        parent,
        String(count),
        String(denom),
        denom ? String((count * 100) / denom) : "",
        x,
        m,
        type,
        ...end,
      ]);
    for (const row of r.rows)
      append(
        row.name,
        r.rows.find((p) => p.id === row.parent)?.name ?? start[3],
        row.count,
        row.denominator,
        row.x,
        row.median == null ? "" : String(row.median),
        r.input.tumor
          ? row === r.rows.at(-1)
            ? "candidate"
            : "filter"
          : row.classified
            ? "candidate"
            : r.input.scatter
              ? "density"
              : "phenotype",
      );
    if (r.immune != null && r.unknown != null) {
      const { lymphoid, myeloid } = families(r);
      if (lymphoid)
        append("Lymphoid-like", "CD45+", lymphoid, r.immune, "", "", "summary");
      if (myeloid)
        append("Myeloid-like", "CD45+", myeloid, r.immune, "", "", "summary");
      append("Unknown", "CD45+", r.unknown, r.immune, "", "", "summary");
    }
    if (r.outside != null)
      append("Outside density gates", start[3], r.outside, r.total);
    if (!r.rows.length) append("Unresolved", start[3], r.total, r.total);
  }
  return (
    "\uFEFF" +
    lines
      .map((line) =>
        line
          .map((value, index) =>
            [6, 7, 8, 10].includes(index) ? value : csvCell(value),
          )
          .join(","),
      )
      .join("\r\n") +
    "\r\n"
  );
}

// Only mutually exclusive classified branches enter the family totals.
// CD4/CD8 and functional children must not count twice.
export function families(r: PopulationReport) {
  const sum = (keys: string[]) =>
    r.rows.reduce(
      (n, row) => n + (row.classified && keys.includes(row.x) ? row.count : 0),
      0,
    );
  const lymphoid = sum(["CD3", "CD19", "NK1.1"]);
  const myeloid = sum(["F4/80", "Ly6G"]);
  return { lymphoid, myeloid };
}
