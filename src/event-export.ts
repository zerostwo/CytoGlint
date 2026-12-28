import {askConfirmation} from "./ask-confirmation.ts";
import {preferences as spacePreferences} from "./space-context.ts";
import type { Gate, Sample, ExperimentHierarchy, Workspace } from "./types.ts";
export function fcsExchangeHint(zh: boolean) {
  return zh
    ? "FCS 导出为 32 位浮点数。「原始通道」是引擎中补偿和后增益前的值。导入双精度数或大整数时可能已损失精度，请保留原件。\nFCS 无法还原工作区、审计链或合规状态。NovoExpress 合规支持模式下创建或修改的 NCF 无法导入 FCS。"
    : "FCS exports 32-bit floats. Raw means engine values before compensation and post gain. Importing doubles or large integers may have lost precision. Keep the original.\nFCS cannot restore the workspace, audit trail or compliance status. NovoExpress cannot import FCS into NCFs created or edited in Compliance Supporting Mode.";
}
export function confirmFcsExchange(zh: boolean) {
  return askConfirmation(fcsExchangeHint(zh), {
    zh, title: zh ? "导出 FCS 前请确认" : "Before exporting FCS",
    action: zh ? "继续导出" : "Export FCS"
  });
}
export type ExportFields = {
  id: string;
  date: string | null;
  keywords: Record<string, string>;
};
export type FileKind = "fcs31" | "fcs30" | "csv";
export type EventSelection = {
  sample_id: string;
  gate_id: string | null;
  expected_count: number;
  format: FileKind;
  range: "default" | "plots" | "auto";
  aliases: boolean;
  raw: boolean;
  gains?: number[];
  editable?: true;
  include_keywords?: boolean;
  include_note?: boolean;
  statistical_keywords?: Record<string, string>;
};
export type ExportScope = {
  ids: string[];
  // A hierarchy node, including the root (null), always uses batch output.
  object?: string | null;
  gate?: string;
  kind?: FileKind;
  raw?: boolean;
  // One explicit choice in the current sample's quick menu, never a saved preference.
  post?: boolean;
};
export type ExportPrefs = {
  kind: FileKind;
  range: EventSelection["range"];
  aliases: boolean;
  experiment: boolean;
  specimen: boolean;
  well: boolean;
  date: boolean;
  folders: boolean;
  first: boolean;
  fallback: boolean;
};
export const defaults: ExportPrefs = {
  kind: "fcs31",
  range: "default",
  aliases: false,
  experiment: false,
  specimen: false,
  well: false,
  date: false,
  folders: true,
  first: false,
  fallback: true,
};
export const prefsKey = "flowforge.event-export.v1";
export function loadExportPrefs(): ExportPrefs {
  try {
    const p = JSON.parse(spacePreferences.getItem(prefsKey) ?? "null");
    if (
      p &&
      ["fcs30", "fcs31", "csv"].includes(p.kind) &&
      ["default", "plots", "auto"].includes(p.range) &&
      Object.entries(defaults).every(
        ([k, v]) =>
          (k === "fallback" && p[k] == null) || typeof p[k] === typeof v,
      )
    )
      return Object.fromEntries(
        Object.entries(defaults).map(([k, v]) => [k, p[k] ?? v]),
      ) as ExportPrefs;
  } catch {}
  return defaults;
}
export function appliedGainExport(s: Sample | undefined, gate?: Gate) {
  const gains = s?.post_gain;
  if (!s || !gains || gains.length !== s.channels.length ||
      s.compensation_control || s.ordinary_control || s.spectral_control || s.control_gate_groups?.length ||
      gains.some(v => !Number.isFinite(v) || v <= 0)) return;
  const channel = gains.findIndex(v => v !== 1);
  if (channel < 0) return;
  return { sample_id: s.id, gate_id: gate?.id ?? null, channel, gains };
}
export function gainKey(s: Sample) {
  return JSON.stringify([
    s.id,
    s.sourceName ?? s.name,
    s.events,
    s.channels.map((c) => [c.name, c.label]),
  ]);
}
export function gatePath(sample: Sample, g: Gate) {
  const byId = new Map(sample.gates.map((v) => [v.id, v]));
  const path = [g.name];
  let parent = g.parent_id;
  while (parent != null && path.length <= sample.gates.length) {
    const p = byId.get(parent);
    if (!p) throw Error("Missing parent gate");
    path.unshift(p.name);
    parent = p.parent_id;
  }
  if (parent != null) throw Error("Invalid gate path");
  return path;
}
export function gateKey(s: Sample, g: Gate, single: boolean) {
  return single ? g.id : JSON.stringify(gatePath(s, g));
}
// Keep the machine key independent of its label. A single literal “A › B”
// and a child B under A must remain distinguishable in the dropdown.
export function gateOptions(samples: Sample[], single: boolean) {
  const labels = new Map<string, string>();
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const sample of samples) {
    for (const gate of sample.gates) {
      const path = gatePath(sample, gate);
      const key = single ? gate.id : JSON.stringify(path);
      if (labels.has(key)) continue;
      const label = path.map(name =>
        /[›"\\]|\s{2}|^\s|\s$|[\n\r\t]/.test(name) || ["All events", "全部事件", ""].includes(name)
          ? JSON.stringify(name)
          : name,
      ).join(" › ");
      labels.set(key, label);
      if (seen.has(label)) duplicates.add(label);
      seen.add(label);
    }
  }
  // A single sample can use gate IDs even when two paths are identical.
  if (single) {
    for (const [key, label] of labels) {
      if (!duplicates.has(label)) continue;
      let unique = label + " · " + key;
      while (seen.has(unique)) unique += " ·";
      seen.add(unique);
      labels.set(key, unique);
    }
  }
  return labels;
}

export function exportScope(
  sample: Sample,
  gate: string,
  single: boolean,
  allowFallback: boolean,
) {
  const all = {
    id: null,
    count: sample.events,
    error: "",
    fallback: false,
    reason: "",
  };
  if (!gate) return all;
  const found = sample.gates.filter((g) => gateKey(sample, g, single) === gate);
  const skip = (error: string) => ({ ...all, count: 0, error });
  if (found.length > 1) return skip("ambiguous");
  if (!found.length)
    return allowFallback && !single
      ? { ...all, fallback: true, reason: "missing" }
      : skip("missing");
  const g = found[0];
  if (
    g.available === false ||
    g.count == null ||
    !Number.isSafeInteger(g.count) ||
    g.count < 0 ||
    g.count > sample.events
  )
    return skip("unavailable");
  if (!g.count)
    return allowFallback
      ? { ...all, fallback: true, reason: "empty" }
      : skip("empty");
  return { ...all, id: g.id, count: g.count };
}
function limit(s: string, n: number) {
  let out = "",
    bytes = 0;
  for (const cp of s) {
    bytes += new TextEncoder().encode(cp).length;
    if (bytes > n) break;
    out += cp;
  }
  return out;
}
export function safePart(value: string, max = 90) {
  const name =
    limit(
      value
        .normalize("NFC")
        .replace(/[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, "_")
        .replace(/^[. ]+/g, ""),
      max - 1,
    ).replace(/[. ]+$/g, "") || "sample";
  return /^(?:aux|con|prn|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)
    ? "_" + name
    : name;
}
export type NameField = { name: string; working: boolean; statistic?: boolean };
export function statisticalValues(s: Sample) {
  const names = Object.keys(s.annotations?.statistics ?? {});
  if (!names.length) return;
  const values: Record<string, string> = Object.create(null);
  for (const key of names) {
    const v = s.statistical_keywords?.[key];
    if (!v?.trim() || !Number.isFinite(Number(v))) return;
    values[key] = v;
  }
  return values;
}
export const keywordId = (k: NameField) =>
  (k.statistic ? "stat:" : k.working ? "work:" : "source:") + k.name;

// Keep only the last detailed export in this immutable workspace. A project
// reload creates a different object even when every sample ID and label matches.
// Quick commands carry an explicit gate or layer and never read or write this.
type ExportChoices = { gate: string; raw: boolean; post: boolean; fields: string[] };
type LastExport = { signature: string; aliases: object; choices: ExportChoices };
const recent = new WeakMap<Workspace, LastExport>();

export function detailedExport(source: ExportScope) {
  return !!source.kind && !source.raw && source.post === undefined && source.gate === undefined;
}

function exportSignature(workspace: Workspace, source: ExportScope) {
  const byId = new Map(workspace.samples.map((s) => [s.id, s]));
  if (!source.ids.length || new Set(source.ids).size !== source.ids.length ||
      source.ids.some((id) => !byId.has(id))) return;
  return JSON.stringify({
    object: source.object,
    kind: source.kind,
    active: workspace.active_id,
    samples: source.ids.map((id) => {
      const s = byId.get(id)!;
      return [id, s.name, s.sourceName, s.events, s.original_channels, s.source_original_channels,
        s.channels, s.post_gain, s.gates];
    }),
  });
}

export function lastExport(workspace: Workspace, source: ExportScope, aliases: object) {
  if (!detailedExport(source)) return;
  const saved = recent.get(workspace);
  if (!saved || saved.aliases !== aliases || saved.signature !== exportSignature(workspace, source)) return;
  return saved.choices;
}

export function rememberExport(
  workspace: Workspace,
  source: ExportScope,
  aliases: object,
  choices: ExportChoices | undefined,
) {
  if (!detailedExport(source)) return;
  const signature = choices && exportSignature(workspace, source);
  if (!signature || !choices) {
    recent.delete(workspace);
    return;
  }
  // Allowlist only effective selections. No custom paths, field values, notes,
  // file handles, editable originals or authorization to expand a population.
  recent.set(workspace, {
    signature,
    aliases,
    choices: { gate: choices.gate, raw: choices.raw, post: !choices.raw && choices.post, fields: [...choices.fields] },
  });
}

export function restoredNameFields(options: NameField[], ids: string[]) {
  const index = new Map(options.map((field) => [keywordId(field), field]));
  const resolved = ids.flatMap((id) => index.get(id) ?? []);
  return resolved.length === ids.length && new Set(ids).size === ids.length ? resolved : [];
}

// Only the highlighted entries move. Treat adjacent highlights as a single block.
export function shiftNameFields(
  items: NameField[],
  selected: string[],
  direction: -1 | 1,
) {
  const picked = new Set(selected);
  const next = [...items];
  for (
    let i = direction < 0 ? 1 : next.length - 2;
    i >= 0 && i < next.length;
    i -= direction
  ) {
    const j = i + direction;
    if (picked.has(keywordId(next[i])) && !picked.has(keywordId(next[j])))
      [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

// Keep the picker counts and file-name substitution on the same source-specific
// lookup. Whitespace-only values and unavailable statistics are omitted.
function nameValues(s: Sample, fields?: ExportFields) {
  return {
    source: fields?.keywords,
    work: s.annotations?.keywords,
    stat: statisticalValues(s),
  };
}
export function keywordCoverage(samples: Sample[], info: ExportFields[]) {
  const fields = new Map(info.map((v) => [v.id, v]));
  const counts = new Map<string, number>();
  for (const s of samples) {
    for (const [kind, data] of Object.entries(
      nameValues(s, fields.get(s.id)),
    )) {
      for (const [name, value] of Object.entries(data ?? {})) {
        if (!value.trim()) continue;
        const id = kind + ":" + name;
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
  }
  return counts;
}
export function nameFields(
  samples: Sample[],
  info: ExportFields[],
): NameField[] {
  const source = new Set(info.flatMap((f) => Object.keys(f.keywords)));
  const working = new Set(
    samples.flatMap((s) =>
      Object.entries(s.annotations?.keywords ?? {})
        .filter(([, value]) => value.trim())
        .map(([name]) => name),
    ),
  );
  const stats = new Set(
    samples.flatMap((s) => Object.keys(statisticalValues(s) ?? {})),
  );
  return [
    ...[...stats]
      .sort()
      .map((name) => ({ name, working: false, statistic: true })),
    ...[...working].sort().map((name) => ({ name, working: true })),
    ...[...source].sort().map((name) => ({ name, working: false })),
  ];
}
export function eventPaths(
  samples: Sample[],
  hierarchy: ExperimentHierarchy | undefined,
  info: ExportFields[],
  prefs: ExportPrefs,
  keywords: (string | NameField)[],
  custom: string,
  batch = samples.length > 1,
) {
  const used = new Set<string>(),
    enc = new TextEncoder();
  const folders = new Map<string, string>();
  const availableName = (
    dir: string,
    stem: string,
    ext: string,
    bytes: number,
  ) => {
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? "" : "_" + n;
      const path = dir + safePart(stem, bytes - suffix.length) + suffix + ext;
      const key = path.toLowerCase();
      if (!used.has(key)) {
        used.add(key);
        return path;
      }
    }
  };
  const branches = samples.map((s) => {
    const specimen = hierarchy?.nodes.find(
      (n) => n.kind === "specimen" && n.sample_ids.includes(s.id),
    );
    const nodes = [];
    const visited = new Set<string>();
    let node = specimen;
    while (node && !visited.has(node.id)) {
      visited.add(node.id);
      nodes.unshift(node);
      const parent = node.parent_id;
      node = hierarchy?.nodes.find(
        (n) => n.id === parent && n.kind === "group",
      );
    }
    return { nodes, specimen };
  });
  const depth = branches.reduce((d, b) => Math.max(d, b.nodes.length), 1);
  const width = Math.floor(148 / Math.min(depth, 16)) - 1;
  return samples.map((s, i) => {
    const { nodes, specimen } = branches[i];
    const fields = info.find((t) => t.id === s.id);
    const values = keywords.length ? nameValues(s, fields) : undefined;
    const parts = keywords
      .map((k) => {
        const field = typeof k === "string" ? { name: k, working: false } : k;
        const data = field.statistic
          ? values?.stat
          : field.working
            ? values?.work
            : values?.source;
        return data && Object.hasOwn(data, field.name)
          ? data[field.name].trim()
          : "";
      })
      .filter(Boolean);
    const file = [
      prefs.experiment && hierarchy?.name,
      prefs.specimen && specimen?.name,
      s.name.replace(/\.(fcs|csv)$/i, ""),
      prefs.date && fields?.date,
      prefs.well && s.location?.well,
    ]
      .filter(Boolean)
      .join("_");
    const name =
      custom.trim() && !batch
        ? custom.trim().replace(/\.(fcs|csv)$/i, "")
        : (prefs.first ? [...parts, file] : [file, ...parts])
            .filter(Boolean)
            .join("_");
    let dir = "";
    if (prefs.folders && batch) {
      // Reserve enough space for the filename and avoid merging siblings
      // whose labels collapse to the same sanitized name.
      for (const node of nodes.slice(-16)) {
        const key = JSON.stringify([dir, node.id]);
        if (!folders.has(key))
          folders.set(key, availableName(dir, node.name, "", width) + "/");
        dir = folders.get(key)!;
      }
    }
    const ext = prefs.kind === "csv" ? ".csv" : ".fcs";
    return availableName(dir, name, ext, 255 - enc.encode(dir + ext).length);
  });
}

// Rows omitted by the user or gate filter must not reserve a filename.
// Retain reservations for files already written in a folder export. Their
// names are final, but they no longer contribute to the pending keyword list.
export function eventNamePlan(
  rows: { sample: Sample; saved: boolean; included: boolean }[],
  hierarchy: ExperimentHierarchy | undefined,
  info: ExportFields[],
  prefs: ExportPrefs,
  keywords: NameField[],
  custom: string,
  batch: boolean,
) {
  const outputs = rows.filter((r) => r.included || r.saved);
  const paths = new Map<string, string>();
  const pending: Sample[] = [];
  const names = eventPaths(outputs.map((r) => r.sample), hierarchy, info, prefs, keywords, custom, batch);
  outputs.forEach(({ sample, saved }, index) => {
    if (saved) return;
    paths.set(sample.id, names[index]);
    pending.push(sample);
  });
  return { paths, coverage: keywordCoverage(pending, info) };
}
