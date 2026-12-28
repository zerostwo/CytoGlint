import { fileScope } from "./scope-tree.ts";
import type { ExperimentNode, PlotState, Sample, Workspace } from "./types";

export type ReportLevel = "sample" | "specimen" | "group" | "file";
export type BatchRequest = { level: ReportLevel; ids: string[] };
export type ReportMember = {
  sample: Sample;
  specimen?: ExperimentNode;
  group?: ExperimentNode;
  groupPath: string;
  file: string;
};
export type ReportUnit = {
  id: string; name: string; members: ReportMember[];
  project?: { level: Exclude<ReportLevel, "group">; key: string };
};
export type ReportOutput = { filename: string; units: ReportUnit[] };
export type ReportOptions = {
  level: ReportLevel;
  merge: ReportLevel;
  prefix: boolean;
  landscape: boolean;
  plots: boolean;
  plotNames: string[] | null;
  perRow: number;
  plotStats: boolean;
  gates: boolean;
  matrix: boolean;
  autoMatrix: boolean;
  gains: boolean;
  acquisition: boolean;
  // Owner fields are selected anew on each open, never persisted as display defaults.
  sampleFields?: string[];
  breaks: "none" | "specimen" | "sample";
  header: string;
  footer: string;
};
export const reportLevels: ReportLevel[] = ["sample", "specimen", "group", "file"];
export const defaultReportOptions: ReportOptions = {
  level: "sample",
  merge: "sample",
  prefix: true,
  landscape: false,
  plots: true,
  plotNames: null,
  perRow: 2,
  plotStats: true,
  gates: true,
  matrix: false,
  autoMatrix: false,
  gains: false,
  acquisition: true,
  breaks: "sample",
  header: "",
  footer: "CytoGlint",
};
export const levelName = (level: ReportLevel, zh: boolean) =>
  ({
    sample: zh ? "样本" : "Sample",
    specimen: zh ? "标本" : "Specimen",
    group: zh ? "组" : "Group",
    file: zh ? "实验文件" : "Experiment",
  })[level];

export function reportMembers(w: Workspace, zh: boolean): ReportMember[] {
  const nodes = w.experiment_hierarchy?.nodes ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const specimens = new Map<string, ExperimentNode>();
  for (const n of nodes) if (n.kind === "specimen") for (const id of n.sample_ids) specimens.set(id, n);
  const file = w.experiment_hierarchy?.name.trim() || (zh ? "当前实验" : "Current experiment");
  return w.samples.map((sample) => {
    const specimen = specimens.get(sample.id);
    let id = specimen?.parent_id;
    const parents: ExperimentNode[] = [];
    const seen = new Set<string>();
    while (id && !seen.has(id)) {
      seen.add(id);
      const n = byId.get(id);
      if (!n) break;
      if (n.kind === "group") parents.push(n);
      id = n.parent_id;
    }
    return {
      sample,
      specimen,
      group: parents[0],
      groupPath: parents
        .reverse()
        .map((n) => n.name)
        .join(" / "),
      file,
    };
  });
}

// A missing assignment is a singleton, never a synthetic group of all unassigned tubes.
export function reportUnits(level: ReportLevel, members: ReportMember[]): ReportUnit[] {
  const result = new Map<string, ReportUnit>();
  for (const member of members) {
    const target =
      level === "file"
        ? { id: "file", name: member.file }
        : level === "sample"
          ? member.sample
          : member[level];
    const id = JSON.stringify(target ? [level, target.id] : ["sample", member.sample.id]);
    let unit = result.get(id);
    if (!unit) {
      unit = { id, name: target?.name ?? member.sample.name, members: [] };
      result.set(id, unit);
    }
    unit.members.push(member);
  }
  // Keep specimens contiguous even when import order interleaved their tubes.
  if (level === "file" || level === "group")
    for (const unit of result.values())
      unit.members = reportUnits("specimen", unit.members).flatMap((s) => s.members);
  return [...result.values()];
}
// The saved report tree has no group reports. Each loaded tube appears
// exactly once as a sample report, even outside a specimen.
export function projectUnits(members: ReportMember[]): ReportUnit[] {
  if (!members.length) return [];
  const file = reportUnits("file", members)[0];
  const units: ReportUnit[] = [{ ...file, project: { level: "file", key: fileScope } }];
  for (const specimen of reportUnits("specimen", members)) {
    const node = specimen.members[0].specimen;
    if (node) units.push({ ...specimen, project: { level: "specimen", key: node.id } });
    for (const sample of reportUnits("sample", specimen.members)) {
      units.push({ ...sample, project: { level: "sample", key: sample.members[0].sample.id } });
    }
  }
  return units;
}

// Resolve homonyms against the whole list, not the current search or checkbox
// selection. A report keeps its label when a same-named sibling is unchecked.
export function reportListLabels(units: ReportUnit[], level: ReportLevel, zh: boolean) {
  const labels = units.map((u) => u.project ? u.name + " · " + levelName(u.project.level, zh) : u.name);
  const counts = new Map<string, number>();
  const keys = labels.map((name) => reportNameKey(name.trim()));
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return new Map(units.map((u, i) => {
    const m = u.members[0];
    const scope = u.project?.level ?? level;
    const node = scope === "specimen" || scope === "group" ? m[scope] : undefined;
    const suffix = counts.get(keys[i])! > 1 ? " · " + (node?.id ?? m.sample.id) : "";
    return [u.id, labels[i] + suffix];
  }));
}

// A branch checkbox applies to the rows in the current search only. A specimen
// report remains a distinct document alongside its sample reports.
export function reportBranches(units: ReportUnit[], level: ReportLevel) {
  type Branch = { id: string; label?: string; rows: ReportUnit[] };
  const result = new Map<string, Branch>();
  const grouped = units.some(u => (u.project?.level ?? level) === "sample");
  for (const u of units) {
    const m = u.members[0];
    const specimen = grouped && (u.project?.level ?? level) !== "file" ? m.specimen : undefined;
    const id = specimen ? "specimen:" + specimen.id : "unit:" + u.id;
    let branch = result.get(id);
    if (!branch) {
      branch = { id, rows: [], label: specimen ? [m.groupPath, specimen.name].filter(Boolean).join(" / ") : undefined };
      result.set(id, branch);
    }
    branch.rows.push(u);
  }
  const counts = new Map<string,number>();
  for (const { label } of result.values()) {
    if (!label) continue;
    const key = reportNameKey(label);
    counts.set(key,(counts.get(key) ?? 0) + 1);
  }
  for (const branch of result.values()) {
    if (branch.label && counts.get(reportNameKey(branch.label))! > 1)
      branch.label += " · " + branch.rows[0].members[0].specimen!.id;
  }
  return [...result.values()];
}

// Match the folder reservation policy, including full-width characters and
// case expansions. Preserve the report's original spelling on the page.
const reportNameKey = (name:string) => name.normalize("NFKC").toUpperCase();

export function reportTimestamp(date: Date) {
  const two = (n: number) => String(n).padStart(2, "0");
  return (
    date.getFullYear() +
    two(date.getMonth() + 1) +
    two(date.getDate()) +
    "_" +
    two(date.getHours()) +
    two(date.getMinutes()) +
    two(date.getSeconds())
  );
}
export function singleReportName(name: string, date = new Date()) {
  return stem(name) + "_" + reportTimestamp(date) + ".pdf";
}
function stem(raw: string) {
  // Compatibility slash, colon and dot variants can otherwise pass the
  // filename preview and then invalidate the entire directory transfer.
  const normalized = raw.normalize("NFC");
  const compatible = normalized.normalize("NFKC");
  const clean = (/[<>:"/\\|?*]|^[. ]/.test(compatible) ? compatible : normalized)
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/gu, "_")
    .replace(/^[. ]+|[. ]+$/g, "");
  const reserved = /^(?:AUX|CON|PRN|NUL|COM\d|LPT\d|CONIN\$|CONOUT\$|CLOCK\$) *\./.test(reportNameKey(clean));
  let stem = reserved ? "_" : "",
    size = stem.length;
  const utf8 = new TextEncoder();
  for (const c of clean) {
    size += utf8.encode(c).length;
    if (size > 105) break;
    stem += c;
  }
  return stem || "Report";
}
// Apply the same collision policy to both live reports and original well PDFs.
// Keep the acquisition IDs and page membership independent of the filename.
export function distinctReportFiles<T extends {filename: string}>(files:T[]):T[] {
  const seen = new Set<string>(), next = new Map<string,number>();
  return files.map(file => {
    const base = file.filename.slice(0,-4);
    const key = reportNameKey(base);
    let filename = file.filename;
    let n = next.get(key) ?? 1;
    while (seen.has(reportNameKey(filename))) filename = base + "_" + ++n + ".pdf";
    next.set(key,n);
    seen.add(reportNameKey(filename));
    return filename === file.filename ? file : {...file,filename};
  });
}

export function planReports(units: ReportUnit[], opts: ReportOptions, stamp: string): ReportOutput[] {
  const destination = (unit: ReportUnit) => {
    const level = unit.project?.level ?? opts.level;
    const m = unit.members[0];
    if (reportLevels.indexOf(opts.merge) <= reportLevels.indexOf(level)) return unit;
    // A group-less specimen remains a unit. Its first tube must not acquire
    // its other reports merely because they share no group.
    const target = opts.merge === "group" && unit.project && !m.group ? "specimen" : opts.merge;
    return reportUnits(target, [m])[0];
  };
  const merged = new Map<string, ReportUnit[]>();
  for (const unit of units) {
    const id = destination(unit).id;
    const list = merged.get(id) ?? [];
    list.push(unit);
    merged.set(id, list);
  }
  return distinctReportFiles([...merged.values()].map((items) => {
    const first = items[0].members[0];
    const target = destination(items[0]);
    const label = target.name;
    const prefix = opts.merge === "sample" && (items[0].project?.level ?? opts.level) === "sample" && opts.prefix && first.specimen?.name;
    const base = (prefix ? stem(prefix) + "_" : "") + stem(label) + "_" + stamp;
    return { filename:base+".pdf", units:items };
  }));
}

export function reportView(w: Workspace, sample: Sample, plot: PlotState) {
  if (!plot.visible || plot.kind === "spectrum") return;
  if (
    plot.population_gate_id &&
    !sample.gates.some((g) => g.id === plot.population_gate_id && g.available !== false)
  )
    return;
  const views = w.plot_views.filter((v) => v.id === plot.id && v.sample_id === sample.id);
  if (views.length !== 1) return;
  const { data } = views[0];
  if (
    data.available === false ||
    (data.sample_id != null && data.sample_id !== sample.id) ||
    (data.plot_id != null && data.plot_id !== plot.id)
  )
    return;
  return views[0];
}

// Store layout preferences only. Titles, names, selected subjects and report
// contents must stay within their original workspace.
export const defaultsKey = "flowforge.report-batch.defaults.v1";
export function visualDefaults(input: unknown) {
  const opt = { ...defaultReportOptions };
  if (input && typeof input === "object") {
    const raw = input as Record<string, unknown>;
    for (const key of [
      "landscape",
      "plots",
      "plotStats",
      "gates",
      "matrix",
      "autoMatrix",
      "gains",
      "acquisition",
      "prefix",
    ] as const) {
      if (typeof raw[key] === "boolean") opt[key] = raw[key];
    }
    if (typeof raw.perRow === "number" && [1, 2, 3, 4].includes(raw.perRow)) opt.perRow = raw.perRow;
  }
  return opt;
}
