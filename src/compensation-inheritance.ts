import type { ExperimentNode, Sample, Workspace } from "./types";

export type ImportLink = {
  sample_id: string;
  source_id: string;
  status: "linked" | "review";
  reason?: "gain" | "matrix" | "channel" | "source" | "unsupported" | "mixed" | "apply" | null;
  unknown: boolean;
};
export type Placement = { specimen_id?: string; parent_id?: string | null };
export type Authority = { id: string; name: string; node: ExperimentNode };
export type Receipt = { rows: ImportLink[]; size: number; initial?: WeakRef<Workspace> };

// Only explicit scopes carry a group-wide publication. A legacy tree is a
// projection of the existing controls and does not opt new samples into them.
export function publishedGroups(w?: Workspace | null) {
  const nodes = w?.explicit_experiment_hierarchy ? w.experiment_hierarchy?.nodes ?? [] : [];
  const index = new Map(nodes.map(n => [n.id, n]));
  const clients = new Map(nodes.flatMap(n => n.sample_ids.map(id => [id, n] as const)));
  const samples = new Map(w?.samples.map(s => [s.id, s]));
  const scopes = new Map<string | null, Authority | null>();
  for (const n of nodes) {
    const control = n.control;
    if (!n.scope_enabled || !control || control.kind === "spectral") continue;
    const id = control.kind === "ordinary" ? control.source_id : "specimen:" + control.specimen_id;
    const s = samples.get(id);
    scopes.set(n.parent_id, scopes.has(n.parent_id) ? null : {
      id, name: s?.display_name || s?.name || n.name, node: n,
    });
  }
  function forPlacement(input: Placement) {
    const specimen = input.specimen_id ? index.get(input.specimen_id) : undefined;
    if (input.specimen_id && (!specimen || specimen.kind !== "specimen" || specimen.control)) return;
    let id = specimen ? specimen.parent_id : input.parent_id ?? null;
    let owner: Authority | undefined;
    const seen = new Set<string>();
    while (true) {
      if (scopes.has(id)) {
        const current = scopes.get(id);
        if (!current || owner) return;
        owner = current;
      }
      if (id === null) return owner;
      const node = index.get(id);
      if (!node || node.kind !== "group" || seen.has(id)) return;
      seen.add(id);
      id = node.parent_id;
    }
  }
  function forSample(id: string) {
    const specimen = clients.get(id);
    if (specimen) return forPlacement({ specimen_id: specimen.id });
  }
  return { forPlacement, forSample, samples };
}

export function importReceipt(w: Workspace, last?: Receipt): Receipt | undefined {
  const rows = w.compensation_inheritance;
  if (!rows?.length) return last?.size === w.samples.length ? last : undefined;
  const samples = new Map(w.samples.map(s => [s.id, s]));
  if (new Set(rows.map(r => r.sample_id)).size !== rows.length ||
      rows.some(r => !samples.has(r.sample_id) || !r.source_id ||
        (r.status !== "linked" && r.status !== "review"))) return;
  const mayUndo = w.can_undo_inheritance && rows.some(r => r.status === "linked") &&
    rows.every(r => r.status !== "linked" || linkedTo(samples.get(r.sample_id)) === r.source_id);
  return { rows, size: w.samples.length, initial: mayUndo ? new WeakRef(w) : undefined };
}

export function linkedTo(s?: Sample) {
  return s?.compensation_source_id || (s?.ordinary_source && "specimen:" + s.ordinary_source.specimen_id);
}

export function reasonLabel(row: ImportLink, zh: boolean) {
  const reason = {
    gain: ["Gain or voltage differs", "增益或电压不一致"],
    channel: ["Channel mismatch", "通道不匹配"],
    matrix: ["Different file matrix", "文件自带矩阵不同"],
    source: ["Control unavailable", "对照不可用"],
    unsupported: ["Incompatible sample", "不兼容的样本"],
    mixed: ["Multiple acquisition sources", "多个采集来源"],
    apply: ["Could not apply matrix", "未能应用矩阵"],
  }[row.reason ?? "source"];
  if (row.status === "review") return reason?.[zh ? 1 : 0] ?? (zh ? "需核对" : "Review");
  if (row.unknown) return zh ? "采集增益未核实" : "Acquisition gain unverified";
  return zh ? "已自动链接" : "Linked at import";
}
