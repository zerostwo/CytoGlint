import {
  safeName,
  checkMergeKeywords,
  inspectMergeKeywords,
  checkMergeTimeline,
  planMerge,
  type CheckedMergePlan,
  type MergePlan,
} from "./fcs-merge.ts";
import type { EventSelection } from "./event-export";
import type { Label, SampleDetail } from "./sample-details";
import type { Sample, Workspace } from "./types";

type MergeIO = {
  details: (ids: string[]) => Promise<SampleDetail[]>;
  read: (q: EventSelection) => Promise<Uint8Array>;
  signal: AbortSignal;
  progress?: (index: number, total: number) => void;
};

function source(sample: Sample, specimen: string | undefined, detail: SampleDetail, l: Label) {
  if (sample.id !== detail.sample_id) throw Error(l("Sample identity changed.", "样本标识已变化。"));
  if (
    detail.merge_sources != null &&
    (!Array.isArray(detail.merge_sources) || detail.merge_sources.length)
  )
    throw Error(l("Cannot merge a previously merged sample.", "不接受已合并的样本作为输入。"));
  const tags = new Map<string, string>(),
    spelling = new Map<string, string>();
  const entries = Object.entries(detail.keywords);
  // The details API truncates its result at 2048 visible fields. At the
  // boundary there is no proof that all source parameters were returned.
  if (entries.length >= 2048)
    throw Error(l("Cannot verify all original fields.", "无法核验全部原始字段。"));
  for (const [name, value] of entries) {
    const key = name.toUpperCase();
    if (!key || tags.has(key) || typeof value !== "string" || !value)
      throw Error(l("Duplicate or invalid field", "字段重复或无效") + " · " + key);
    tags.set(key, value);
    spelling.set(key, name);
  }
  const schema = inspectMergeKeywords(tags, l);
  const channels = sample.source_original_channels ?? sample.original_channels;
  const mismatch = (key: string) =>
    Error(l("Original sample metadata mismatch", "原始样本信息不匹配") + " · " + key);
  if (sample.events !== schema.events) throw mismatch("$TOT");
  if (channels.length !== schema.parameters) throw mismatch("$PAR");
  for (let i = 0; i < channels.length; i++) {
    const c = channels[i],
      key = "$P" + (i + 1);
    if (c.name !== tags.get(key + "N")) throw mismatch(key + "N");
    if (c.label !== (tags.get(key + "S") ?? "")) throw mismatch(key + "S");
    if (c.range !== Number(tags.get(key + "R"))) throw mismatch(key + "R");
    // A raw FCS31 export stores linear float32 values. Reject nonlinear
    // source amplification rather than substituting the regenerated PnE.
    if (
      tags
        .get(key + "E")!
        .split(",")
        .some((v) => Number(v) !== 0)
    )
      throw mismatch(key + "E");
  }
  const file = sample.sourceName ?? sample.name;
  const display = sample.display_name ?? sample.name;
  const owner = specimen ?? tags.get("$SRC");
  if (!safeName(file) || file.includes("/") || !safeName(display) || (owner != null && !safeName(owner)))
    throw Error(
      l("Invalid file, sample or specimen name.", "原文件名、样本名或标本名不符合来源记录要求。"),
    );
  return { id: sample.id, file, origin: { sample: display, specimen: owner }, tags, spelling, ...schema };
}

type Source = ReturnType<typeof source>;
function verifyExport(original: Source, part: MergePlan["parts"][number], l: Label) {
  const mismatch = (key: string) =>
    Error(original.file + " · " + l("Raw export mismatch", "原始数据导出不匹配") + " · " + key);
  if (part.version !== "FCS3.1" || part.type !== "F" || !part.little)
    throw mismatch("$DATATYPE / $BYTEORD");
  if (part.events !== original.events) throw mismatch("$TOT");
  if (part.parameters !== original.parameters) throw mismatch("$PAR");
  // Match each exported dataset to its request even after chronological
  // sorting. Include the volatile acquisition identifiers, not just channels.
  for (const [key, value] of original.tags) {
    if (
      /^\$(?:BEGINDATA|ENDDATA|PAR|TOT|DATATYPE|BYTEORD|NEXTDATA|BEGINSTEXT|ENDSTEXT|BEGINANALYSIS|ENDANALYSIS|CRC)$/.test(
        key,
      ) ||
      /BEGINDATA|ENDDATA|CHECKSUM/.test(key) ||
      /^\$P\d+(?:B|DATATYPE|E|R)$/.test(key)
    )
      continue;
    if (part.tags.get(key) !== value) throw mismatch(key);
  }
  for (let n = 1; n <= original.parameters; n++) {
    const p = "$P" + n;
    if (Number(part.tags.get(p + "R")) !== Number(original.tags.get(p + "R"))) throw mismatch(p + "R");
    if (part.tags.get(p + "E") !== "0,0") throw mismatch(p + "E");
    if (part.tags.get(p + "S") !== original.tags.get(p + "S")) throw mismatch(p + "S");
    if (part.tags.get(p + "G") !== original.tags.get(p + "G")) throw mismatch(p + "G");
  }
  if (part.volume !== original.volume) throw mismatch("$VOL");
}

// The analyzer stores raw events in float32, even for integer and double input.
// This path preserves those loaded values, not the original DATA byte stream.
export async function planWorkspaceMerge(
  workspace: Workspace,
  ids: string[],
  l: Label,
  io: MergeIO,
): Promise<CheckedMergePlan> {
  const selected = [...ids],
    wanted = new Set(selected);
  const stale = () => Error(l("Invalid or changed sample selection.", "样本选择无效或已变化。"));
  io.signal.throwIfAborted();
  if (
    selected.length < 2 ||
    selected.length > 4096 ||
    wanted.size !== selected.length ||
    selected.some((id) => !id)
  )
    throw stale();
  const samples = new Map<string, Sample>(),
    specimens = new Map<string, string>();
  let total = 0,
    values = 0;
  for (const s of workspace.samples)
    if (wanted.has(s.id)) {
      if (samples.has(s.id) || !Number.isSafeInteger(s.events) || s.events <= 0) throw stale();
      const channels = s.source_original_channels ?? s.original_channels;
      if (!channels || channels.length < 2 || channels.length > 1024) throw stale();
      samples.set(s.id, s);
      total += s.events;
      values += s.events * channels.length;
    }
  if (samples.size !== selected.length) throw stale();
  if (total >= 10_000_000 || values > 100_000_000)
    throw Error(
      l(
        "Requires fewer than 10 million events and at most 100 million values.",
        "总事件必须少于 1,000 万，数值总数最多 1 亿。",
      ),
    );
  for (const node of workspace.experiment_hierarchy?.nodes ?? [])
    if (node.kind === "specimen") {
      for (const id of node.sample_ids)
        if (wanted.has(id)) {
          if (specimens.has(id)) throw stale();
          specimens.set(id, node.name);
        }
    }
  const records = await io.details([...selected]);
  io.signal.throwIfAborted();
  if (!Array.isArray(records) || records.length !== selected.length) throw stale();
  const details = new Map<string, SampleDetail>();
  for (const record of records) {
    if (
      !record ||
      !wanted.has(record.sample_id) ||
      details.has(record.sample_id) ||
      !record.keywords ||
      typeof record.keywords !== "object" ||
      Array.isArray(record.keywords)
    )
      throw stale();
    details.set(record.sample_id, record);
  }
  const inputs: Source[] = [];
  const starts = new Set<number>();
  for (const id of selected) {
    const s = samples.get(id)!;
    try {
      const item = source(s, specimens.get(id), details.get(id)!, l);
      if (inputs.length) checkMergeKeywords(inputs[0], item, l);
      if (starts.has(item.timestamp))
        throw Error(l("Duplicate acquisition start time.", "采集开始时间重复，无法确定顺序。"));
      starts.add(item.timestamp);
      inputs.push(item);
    } catch (error) {
      throw Error(id + " · " + s.name + " · " + (error instanceof Error ? error.message : String(error)));
    }
  }
  // Filenames and display names can repeat. Bind by the exact File returned
  // by planMerge so sorting never changes the association with a sample.
  const mapping = new Map<File, Source>();
  for (const item of inputs) {
    io.signal.throwIfAborted();
    const bytes = await io.read({
      sample_id: item.id,
      gate_id: null,
      expected_count: item.events,
      raw: true,
      format: "fcs31",
      aliases: false,
      range: "default",
      include_keywords: false,
      include_note: false,
    });
    io.signal.throwIfAborted();
    const payload =
      bytes.buffer instanceof ArrayBuffer
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : bytes.slice();
    const file = new File([payload], item.file, { type: "application/octet-stream" });
    mapping.set(file, item);
    io.progress?.(mapping.size, inputs.length);
  }
  const plan = await planMerge([...mapping.keys()], l, io.signal);
  io.signal.throwIfAborted();
  if (plan.events !== total || plan.parts.length !== inputs.length) throw stale();
  for (const part of plan.parts) {
    const item = mapping.get(part.file);
    if (!item) throw stale();
    verifyExport(item, part, l);
    part.sampleId = item.id;
    part.origin = item.origin;
  }
  return checkMergeTimeline(plan, l, io.signal);
}
