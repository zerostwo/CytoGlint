import type { Sample } from "./types.ts";
import type { EventSelection, FileKind } from "./event-export.ts";

type EditableRow = {
  s: Sample;
  g?: number[];
  path?: string;
  scope: { id: string | null; count: number; reason?: string };
};

type EditableOptions = {
  format: FileKind;
  raw: boolean;
  range?: EventSelection["range"];
  aliases: boolean;
  post: boolean;
  gate: string;
  fallback?: boolean;
  includeKeywords?: boolean;
  includeStatistics?: boolean;
  includeNote?: boolean;
};

// An editable FCS includes original detector values. Require an affirmative
// capability from the engine and consent for the exact export, never a preference.
export function editableFcsPlan(rows: EditableRow[], options: EditableOptions) {
  const ids = new Set<string>();
  let needsGain = false;
  for (const { s, g, scope } of rows) {
    if (
      !s.editable_fcs_available ||
      !Number.isSafeInteger(scope.count) ||
      scope.count <= 0 ||
      scope.count > s.events ||
      (options.post &&
        g &&
        (g.length !== s.channels.length ||
          g.some((v) => !Number.isFinite(v) || v <= 0))) ||
      (s.compensation_state && s.compensation_state.method !== "compensation")
    )
      continue;
    if (s.compensation_state?.method === "compensation") ids.add(s.id);
    else if (g?.some((gain) => gain !== 1)) {
      if (options.post) ids.add(s.id);
      else needsGain = true;
    }
  }
  // Each original value is a four-byte float, regardless of the detector scale.
  // Block an oversized batch up front, before writing any files to a folder.
  const oversized = new Set(
    rows
      .filter(
        ({ s, scope }) =>
          ids.has(s.id) &&
          scope.count * s.channels.length * 4 > 128 * 1024 ** 2,
      )
      .map(({ s }) => s.id),
  );
  const reason =
    options.format !== "fcs31"
      ? "format"
      : options.raw
        ? "raw"
        : options.aliases
          ? "aliases"
          : oversized.size
            ? "size"
            : ids.size
              ? ""
              : needsGain
                ? "gain"
                : "selection";
  if (reason) ids.clear();
  const key = reason
    ? ""
    : JSON.stringify([
        options,
        rows.map(({ s, g, scope, path }) => [
          s.id,
          s.events,
          path,
          scope.id,
          scope.count,
          scope.reason,
          ids.has(s.id),
          g,
        ]),
      ]);
  return { ids, reason, key, oversized };
}

export function editableFcsHint(reason: string, zh: boolean) {
  switch (reason) {
    case "format":
      return zh ? "请选择 FCS 3.1" : "Choose FCS 3.1";
    case "raw":
      return zh ? "请选择当前分析层" : "Choose current values";
    case "aliases":
      return zh ? "请保留原通道名" : "Keep original channel names";
    case "gain":
      return zh ? "请勾选后增益" : "Include post gain";
    case "size":
      return zh
        ? "每个文件最多附带 128 MiB 原始值，请减少所选事件。"
        : "Limit of 128 MiB of raw values per file. Select fewer events.";
    case "selection":
      return zh ? "需普通补偿或后增益" : "Requires compensation or post gain";
    default:
      return zh
        ? "附带所选事件的原始值和调整参数，可在 CytoGlint 中重调。"
        : "Includes raw values for exported events and settings for editing in CytoGlint.";
  }
}

export const editableFcsTitle = (zh: boolean) =>
  zh
    ? "仅附带导出事件的原始值和已选参数。重新打开时，补偿矩阵独立可调，样本间的链接不会保留。"
    : "Includes raw values only for exported events. The compensation matrix reopens independently. Sample links are omitted.";

export const editableFcsErrors: Record<string, string> = {
  "Editable FCS needs ordinary original channels and a matrix or post gain":
    "可编辑 FCS 需要普通原始通道，以及补偿矩阵或后增益。",
  "Editable FCS requires FCS 3.1, current values and original parameter names":
    "可编辑 FCS 需要 FCS 3.1、当前分析层和原通道名。",
  "Editable FCS exceeds size limit":
    "可编辑 FCS 超出文件大小限制，请减少导出事件或取消附带原始值。",
  "Editable FCS is too large":
    "可编辑 FCS 过大，请减少导出事件或取消附带原始值。",
};
