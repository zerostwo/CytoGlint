import type { NativeSavedField, Sample, Workspace } from "./types";
import { delimited } from "./batch-data.ts";

export type MergeSource = {
  // Original session label only. Do not use for navigation after import.
  source_id_at_merge?: string;
  sample_name: string;
  specimen?: string | null;
  events: number;
  file: string;
  date: string;
  time: string;
  start: number;
  end: number;
};
export interface SampleDetail {
  sample_id: string;
  keywords: Record<string, string>;
  detector_gains?: Record<string, number>;
  final_values?: boolean;
  notes?: string | null;
  merge_sources?: MergeSource[] | null;
}
export type DetailTab = "overview" | "instrument" | "channels" | "keywords" | "notes" | "merge";
export type StatisticBinding = { uid: string; column: string; table: string };
export type LocalNotes = { note: string; keywords: Record<string, string>; statistics?: Record<string, StatisticBinding> };
export type SourceWell = {
  file: string;
  sha: string;
  tube: Pick<
    import("./ncf-data").Acquisition,
    "id" | "name" | "group" | "well" | "events" | "filtered" | "time" | "version"
  >;
};
export type Subject = { sample: Sample; record: SampleDetail; source?: SourceWell };
type Cell = string | number | null;
export type Label = (en: string, zh: string) => string;
export type DetailRow = { cells: Cell[]; local?: string; statistic?: string; note?: boolean; tag?: string };
export type Sheet = { headers: string[]; rows: DetailRow[]; matrix: boolean };

const isObject = (a: unknown): a is Record<string, unknown> =>
  !!a && typeof a === "object" && !Array.isArray(a);
function clean(v: unknown): Cell {
  if (typeof v === "string") return v.trim() ? v : null;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
const decoded = <T>(f?: NativeSavedField<T>) => (f?.status === "decoded" ? f.value : undefined);
const keys = <T>(map?: Record<string, T>) => Object.keys(map ?? {});
const at = <T>(map: Record<string, T> | undefined, k: string) =>
  map && Object.hasOwn(map, k) ? map[k] : undefined;
export function tag(r: SampleDetail, key: string) {
  const exact = at(r.keywords, key);
  if (exact !== undefined) return exact;
  const matches = keys(r.keywords).filter((k) => k.toUpperCase() === key);
  return matches.length === 1 ? r.keywords[matches[0]] : undefined;
}
function historicalId(part: MergeSource) {
  const id = part.source_id_at_merge;
  return typeof id === "string" && /^s[1-9][0-9]{0,15}$/.test(id) ? id : null;
}
function validMerge(record: SampleDetail, total: number) {
  const inputs = record.merge_sources;
  if (inputs == null || (Array.isArray(inputs) && inputs.length === 0)) return true;
  if (!Array.isArray(inputs) || inputs.length < 2) return false;
  let count = 0;
  for (const row of inputs) {
    if (
      !row ||
      ![row.sample_name, row.file, row.date, row.time].every((v) => typeof v === "string") ||
      (row.specimen != null && typeof row.specimen !== "string") ||
      !Number.isSafeInteger(row.events) ||
      row.events <= 0 ||
      row.start !== count + 1 ||
      row.end !== count + row.events
    )
      return false;
    count += row.events;
  }
  return count === total;
}
// Never bind by ordinal, active sample, label, or well. Reject partial responses.
export function bindSubjects(
  workspace: Workspace,
  ids: string[],
  records: SampleDetail[],
  source?: SourceWell,
): Subject[] {
  if (
    !ids.length ||
    new Set(ids).size !== ids.length ||
    !Array.isArray(records) ||
    records.length !== ids.length
  )
    throw Error("invalid-scope");
  const samples = new Map(workspace.samples.map((s) => [s.id, s]));
  const byId = new Map(records.map((r) => [r.sample_id, r]));
  return ids.map((id) => {
    const sample = samples.get(id),
      record = byId.get(id);
    if (
      !sample ||
      !record ||
      !isObject(record.keywords) ||
      Object.values(record.keywords).some((v) => typeof v !== "string") ||
      (record.notes != null && typeof record.notes !== "string") ||
      !validMerge(record, sample.events)
    )
      throw Error("invalid-scope");
    if (source) {
      const { tube } = source;
      if (
        ids.length !== 1 ||
        id !== workspace.active_id ||
        sample.location?.well !== tube.well ||
        sample.events !== tube.events
      )
        throw Error("invalid-source-well");
      return { sample, record, source };
    }
    return { sample, record };
  });
}

export function buildDetails(
  tab: DetailTab,
  subjects: Subject[],
  workspace: Workspace,
  local: Map<string, LocalNotes>,
  l: Label,
): Sheet {
  const sampleHeader = [l("Sample ID", "样本 ID"), l("Sample", "样本")];
  const rows: DetailRow[] = [];
  if (tab === "merge") {
    const showIds = subjects.some(({ record }) => record.merge_sources?.some(historicalId));
    for (const { sample: s, record: r } of subjects) {
      for (const [index, part] of (r.merge_sources ?? []).entries())
        rows.push({
          cells: [
            s.id,
            s.name,
            index + 1,
            part.file,
            clean(part.specimen),
            clean(part.sample_name),
            clean(part.date),
            clean(part.time),
            part.events,
            part.start,
            part.end,
            ...(showIds ? [historicalId(part)] : []),
          ],
        });
    }
    return {
      headers: [
        ...sampleHeader,
        "#",
        l("Source file", "源文件"),
        l("Specimen", "原标本"),
        l("Sample", "原样本"),
        l("Date", "日期"),
        l("Start time", "起始时间"),
        l("Events", "事件数"),
        l("First event", "首事件"),
        l("Last event", "末事件"),
        ...(showIds ? [l("Source ID at merge", "合并时来源 ID")] : []),
      ],
      rows,
      matrix: false,
    };
  }
  if (tab === "channels") {
    for (const { sample: s } of subjects) {
      const base = s.original_channels;
      const file = s.source_original_channels ?? base;
      const restored = JSON.stringify(file) !== JSON.stringify(base);
      const arrays = [
        { channels: base, label: restored ? l("Restored basis", "还原基底") : l("Source", "原始") },
      ];
      if (restored) arrays.unshift({ channels: file, label: l("Source", "原始") });
      if (JSON.stringify(base) !== JSON.stringify(s.channels))
        arrays.push({ channels: s.channels, label: l("Current", "当前") });
      for (const { channels, label } of arrays) {
        channels.forEach((c, i) => {
          // NativeAcquisition is validated against base_data(), not an
          // exported file's aliases or the current compensated parameters.
          const detector =
            channels === base ? at(s.native_acquisition?.detector_channels, c.name) : undefined;
          rows.push({
            cells: [s.id, s.name, label, i + 1, c.name, clean(c.label), clean(c.range), clean(detector)],
          });
        });
      }
    }
    return {
      headers: [
        ...sampleHeader,
        l("Layer", "数据层"),
        "#",
        l("Parameter", "参数"),
        l("Label", "标记"),
        l("Range", "范围"),
        l("Detector", "检测器"),
      ],
      rows,
      matrix: false,
    };
  }
  function add(
    label: string,
    resolver: (s: Sample, r: SampleDetail) => unknown,
    meta?: Omit<DetailRow, "cells">,
  ) {
    rows.push({
      ...meta,
      cells: [label, ...subjects.map(({ sample, record }) => clean(resolver(sample, record)))],
    });
  }
  const original = (name: string, key: string) => add(name, (_, r) => tag(r, key), { tag: key });
  const yes = (v: boolean) => (v ? l("Yes", "是") : l("No", "否"));
  const source = subjects.length === 1 ? subjects[0].source : undefined;
  if (source && (tab === "overview" || tab === "instrument")) {
    add(l("NCF file", "NCF 文件"), () => source.file);
    add(l("Source name", "原始名称"), () => source.tube.name);
    add(l("Source group", "来源分组"), () => source.tube.group);
    add("SD", () => source.tube.id);
    add(l("Acquisition time", "采集时间"), () => source.tube.time);
    add(l("Filtered events excluded", "已排除过滤事件数"), () => source.tube.filtered);
    add("NovoExpress", () => source.tube.version);
  }
  if (tab === "overview") {
    const tree = workspace.experiment_hierarchy;
    const specimen = (id: string) =>
      tree?.nodes.find((n) => n.kind === "specimen" && n.sample_ids.includes(id));
    if (!source) {
      add(l("Source name", "原始名称"), (s) => s.sourceName ?? s.name);
      add(l("Experiment", "实验"), () => tree?.name);
      add(l("Group", "分组"), (s) => {
        const owner = specimen(s.id)?.parent_id;
        return tree?.nodes.find((n) => n.id === owner)?.name;
      });
      add(l("Specimen", "标本"), (s) => specimen(s.id)?.name);
    }
    add(l("Plate", "孔板"), (s) => s.location?.plate);
    add(l("Well", "孔位"), (s) => s.location?.well);
    add(l("Location source", "孔位来源"), (s) =>
      !s.location
        ? null
        : s.manual_location
          ? l("Manual", "手动指定")
          : s.manual_location === false
            ? l("Imported", "已导入")
            : null,
    );
    add(l("Loaded events", "已载入事件数"), (s) => s.events);
    add(
      l("Source parameters", "源参数数量"),
      (s) => (s.source_original_channels ?? s.original_channels).length,
    );
    add(l("Current parameters", "当前参数数量"), (s) => s.channels.length);
    add(l("Plots", "图数"), (s) => s.plots.length);
    add(l("Gates", "门数"), (s) => s.gates.length);
    add(l("Compensated", "已补偿"), (s) => yes(s.compensated));
    const methods = {
      compensation: l("Compensation", "补偿"),
      ls: l("Least squares", "最小二乘"),
      wls: l("Weighted least squares", "加权最小二乘"),
      wls_event: l("Per-event WLS", "逐事件加权最小二乘"),
      unmixed: l("Unmixed", "已解混"),
    };
    add(l("Processing method", "处理方式"), (s) =>
      s.compensation_state ? methods[s.compensation_state.method] : null,
    );
    if (!source) {
      add(l("Merged inputs", "合并来源数"), (_, r) => r.merge_sources?.length || null);
      original(l("File", "文件名"), "$FIL");
      original(l("Acquisition date", "采集日期"), "$DATE");
      original(l("Start time", "开始时间"), "$BTIM");
      original(l("End time", "结束时间"), "$ETIM");
    }
    original(l("Cytometer", "流式细胞仪"), "$CYT");
    original(l("Serial number", "序列号"), "$CYTSN");
    original(l("Operator", "操作员"), "$OP");
  } else if (tab === "instrument") {
    for (const [key, en, zh] of [
      ["$CYT", "Cytometer", "流式细胞仪"],
      ["$CYTSN", "Serial number", "序列号"],
      ["OPTICAL_CONFIGURATION", "Optical configuration", "光路配置"],
      ["$DATE", "Acquisition date", "采集日期"],
      ["$BTIM", "Start time", "开始时间"],
      ["$ETIM", "End time", "结束时间"],
      ["$OP", "Operator", "操作员"],
      ["$TOT", "Recorded events", "记录事件数"],
      ["$PAR", "Recorded parameters", "记录参数数"],
      ["$VOL", "Volume", "体积"],
      ["$TIMESTEP", "Time step", "时间步长"],
      ["$TR", "Threshold", "阈值"],
      ["$MODE", "Mode", "采集模式"],
      ["$DATATYPE", "Data type", "数据类型"],
      ["$BYTEORD", "Byte order", "字节序"],
    ])
      original(l(en, zh), key);
    add(l("Linear gain", "线性增益"), (s) => {
      const v = decoded(s.native_acquisition?.linear_gain);
      return v == null ? null : yes(v);
    });
    for (const [key, en, zh] of [
      ["channel_gains", "Gain", "增益"],
      ["height_qc", "Height QC", "高度质控"],
      ["area_qc", "Area QC", "面积质控"],
      ["laser_powers", "Laser power", "激光功率"],
      ["laser_power_percentages", "Laser setting (raw)", "激光设置（原值）"],
    ] as const) {
      const map = (s: Sample) => decoded(s.native_acquisition?.[key]);
      const fields = new Set(subjects.flatMap((x) => keys(map(x.sample))));
      for (const id of fields) add(l(en, zh) + " · " + id, (s) => at(map(s), id));
    }
  } else if (tab === "keywords") {
    const names = new Set(subjects.flatMap(({ record }) => keys(record.keywords)));
    const edits = new Set(subjects.flatMap(({ sample }) => keys(local.get(sample.id)?.keywords)));
    for (const k of Array.from(edits).sort()) add(k, (s) => at(local.get(s.id)?.keywords, k), { local: k });
    const statistics = new Set(subjects.flatMap(({ sample }) => keys(local.get(sample.id)?.statistics)));
    for (const k of Array.from(statistics).sort()) add(k, (s) => {
      const ref = at(local.get(s.id)?.statistics, k);
      const active = at(s.annotations?.statistics,k);
      if (!ref || ref.uid !== active?.uid || ref.column !== active.column) return;
      const v = at(s.statistical_keywords,k);
      return v?.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined;
    }, { statistic: k });
    for (const k of Array.from(names).sort()) add(k, (_, r) => at(r.keywords, k), { tag: k });
  } else if (tab === "notes") {
    // Some imports expose the FCS comment as a fallback note. Don't
    // present it twice as if it were two independent records.
    const separate = (r: SampleDetail) =>
      r.notes !== tag(r, "$COM") || ["SAMPLE_NOTES", "SAMPLE NOTES", "NOTES"].some((k) => !!tag(r, k));
    if (subjects.some(({ record: r }) => r.notes && separate(r)))
      add(l("Sample notes", "样本备注"), (_, r) => (separate(r) ? r.notes : null));
    original(l("FCS comment", "FCS 注释"), "$COM");
    add(l("Working note", "工作备注"), (s) => local.get(s.id)?.note, { note: true });
  }
  return {
    matrix: true,
    headers: [l("Field", "字段"), ...subjects.map(({ sample: s }) => s.name + " · " + s.id)],
    rows,
  };
}

export function detailExport(sheet: Sheet, sep: "," | "\t", l: Label) {
  if (!sheet.matrix) return delimited([sheet.headers, ...sheet.rows.map((row) => row.cells)], sep);
  return delimited(
    [
      [sheet.headers[0], l("Source", "来源"), ...sheet.headers.slice(1)],
      ...sheet.rows.map((r) => [
        r.cells[0],
        r.note || r.local ? l("Working copy", "工作副本") : r.statistic ? l("Statistics", "统计") : (r.tag ?? l("Sample", "样本")),
        ...r.cells.slice(1),
      ]),
    ],
    sep,
  );
}

// Long form keeps heterogeneous parameters and merge records attached to
// their own sample ID. Build one sample at a time to avoid a wide sparse join.
export function allDetailExport(
  subjects: Subject[],
  workspace: Workspace,
  notes: Map<string, LocalNotes>,
  tabs: readonly [DetailTab, string, string][],
  sep: "," | "\t",
  l: Label,
) {
  const rows: Cell[][] = [
    [
      l("Sample ID", "样本 ID"),
      l("Sample", "样本"),
      l("Section", "类别"),
      l("Row", "行"),
      l("Field", "字段"),
      l("Source", "来源"),
      l("Value", "值"),
    ],
  ];
  for (const owner of subjects)
    for (const [key, en, cn] of tabs) {
      const view = buildDetails(key, [owner], workspace, notes, l);
      for (const [i, row] of view.rows.entries()) {
        const label = [owner.sample.id, owner.sample.name, l(en, cn), i + 1];
        if (view.matrix)
          rows.push([
            ...label,
            row.cells[0],
            row.local || row.note ? l("Working copy", "工作副本") : row.statistic ? l("Statistics", "统计") : (row.tag ?? l("Sample", "样本")),
            row.cells[1],
          ]);
        else
          for (let j = 2; j < view.headers.length; j++)
            rows.push([...label, view.headers[j], l("Sample", "样本"), row.cells[j]]);
      }
    }
  return delimited(rows, sep);
}
