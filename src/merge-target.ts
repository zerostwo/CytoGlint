import { importLocations, planFcs, MAX_FOLDER_DEPTH, type Destination } from "./import-fcs.ts";
import type { Workspace, Sample } from "./types";
import type { Label } from "./batch-data";
const normalized = (value: string) => value.normalize("NFC").trim().toUpperCase();
const base = (value: string) => normalized(value).replace(/\.FCS$/, "");

export function mergedName(name: string, samples: Sample[], l: Label) {
  const stem = name
    .trim()
    .replace(/\.fcs$/i, "")
    .trim();
  const file = stem + ".fcs";
  const invalid =
    !stem ||
    stem === "." ||
    stem === ".." ||
    /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/.test(stem) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(stem) ||
    stem.endsWith(".") ||
    new TextEncoder().encode(file).length > 180;
  const duplicate = samples.some((s) =>
    [s.name, s.sourceName, s.display_name].some((n) => n && base(n) === base(file)),
  );
  return {
    file,
    error: invalid
      ? l("Enter a valid sample name.", "请输入有效的样本名。")
      : duplicate
        ? l("Choose a distinct name.", "请使用不同的名称。")
        : "",
  };
}

export function nextMergedName(samples: Sample[], l: Label) {
  const prefix = l("Merged", "合并样本");
  let name = prefix;
  for (let n = 2; mergedName(name, samples, l).error; n++) name = prefix + " " + n;
  return name;
}

export function mergeDestinations(w: Workspace) {
  const { nodes, path } = importLocations(w);
  const choices = nodes.flatMap((n) => {
    const names = path(n);
    return !n.control && names ? [{ node: n, path: names.join(" / "), depth: names.length }] : [];
  });
  return {
    groups: choices.filter((r) => r.node.kind === "group" && r.depth < MAX_FOLDER_DEPTH),
    specimens: choices.filter((r) => r.node.kind === "specimen" && r.depth <= MAX_FOLDER_DEPTH),
  };
}

export type MergeTarget = Destination & { flat?: boolean };
export function initialMergeTarget(w: Workspace, ids: string[], l: Label): MergeTarget {
  const { specimens } = mergeDestinations(w);
  const relevant = new Set(ids.length ? ids : [w.active_id]);
  const common = specimens.find(
    ({ node }) => node.sample_ids.filter((id) => relevant.has(id)).length === relevant.size,
  );
  const sources = specimens.filter(({ node }) => node.sample_ids.some((id) => relevant.has(id)));
  const parent = sources[0]?.node.parent_id ?? null;
  const same = sources.every(({ node }) => node.parent_id === parent);
  const group = same ? parent : null;
  const used = new Set(
    specimens.filter(({ node }) => node.parent_id === group).map(({ node }) => normalized(node.name)),
  );
  const prefix = l("Merged samples", "合并样本");
  let name = prefix;
  for (let n = 2; used.has(normalized(name)); n++) name = prefix + " " + n;
  return {
    ...(w.explicit_experiment_hierarchy === false ? { flat: true } : {}),
    parent: group,
    specimen: common?.node.id ?? null,
    name,
    organize: false,
  };
}

// Only one explicit destination. Do not allow an unavailable choice to turn
// into an import to the currently active specimen, or an implicit rename.
export function mergePlacement(w: Workspace, target: MergeTarget, l: Label, file?: File) {
  if (target.flat) {
    const flat = w.explicit_experiment_hierarchy === false;
    return {
      flat,
      error: flat ? "" : l("Choose an available destination.", "请选择可用的目标位置。"),
      input: undefined,
    };
  }
  const entries = file ? [{ file, path: file.name, folders: [] }] : [];
  const plan = planFcs(w, entries, new Set([0]), {
    ...target,
    name: target.name.trim(),
    organize: false,
  });
  let error = "";
  if (plan.issue === "control") error = l("Choose a non-control specimen.", "请选择非对照标本。");
  else if (plan.issue === "name") error = l("Enter a valid specimen name.", "请输入有效的标本名。");
  else if (
    plan.issue ||
    !(target.specimen === null
      ? target.parent === null || mergeDestinations(w).groups.some((g) => g.node.id === target.parent)
      : mergeDestinations(w).specimens.some((s) => s.node.id === target.specimen))
  )
    error = l("Choose an available destination.", "请选择可用的目标位置。");
  else if (target.specimen === null) {
    const name = target.name.trim();
    if (Array.from(name).length > 32)
      error = l("Use up to 32 characters for the specimen.", "标本名最多 32 个字符。");
    else if (
      plan.renamed ||
      w.experiment_hierarchy?.nodes.some(
        (n) =>
          n.kind === "specimen" &&
          n.parent_id === target.parent &&
          normalized(n.name) === normalized(name),
      )
    )
      error = l(
        "Specimen already exists. Choose it above or rename.",
        "标本已存在，请选择已有标本或改名。",
      );
  }
  return { error, input: !error && file ? plan.input : undefined };
}

export function mergeSourceError(workspace: Workspace, ids: string[], l: Label) {
  if (ids.length < 2) return l("Select two or more samples.", "请至少选择两个样本。");
  const set = new Set(ids);
  const rows = workspace.samples.filter((s) => set.has(s.id));
  if (
    set.size !== ids.length ||
    rows.length !== ids.length ||
    new Set(rows.map((s) => s.id)).size !== ids.length
  )
    return l("The sample selection changed. Reopen Merge.", "样本选择已改变，请重新打开合并窗口。");

  const controls = new Set(
    workspace.experiment_hierarchy?.nodes.filter((n) => n.control).flatMap((n) => n.sample_ids),
  );
  for (const s of rows) {
    const error =
      s.compensation_control || s.ordinary_control || s.spectral_control || controls.has(s.id)
        ? l("Control sample", "对照样本")
        : !Number.isSafeInteger(s.events) || s.events < 1
          ? l("No events", "无事件")
          : "";
    if (error) return s.name + " · " + error;
  }
  return "";
}
