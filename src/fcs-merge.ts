// A narrow, lossless path for single-dataset list-mode FCS. Validate the complete
// schema before copying any DATA. Preserve each byte except the explicit Time axis.
type L = (en: string, zh: string) => string;
const english: L = (en) => en;
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();
const infoKey = "FLOWFORGE_MERGE_INFO";
const dataLimit = 100_000_000; // flow-core model::MAX_VALUES
const textLimit = 16 * 1024 * 1024;
const volatile = new Set([
  "$BEGINDATA",
  "$ENDDATA",
  "$DATE",
  "$BTIM",
  "$ETIM",
  "$FIL",
  "$TOT",
  "$VOL",
  "$SRC",
  "$SMNO",
  "$WELLID",
  "$PLATEID",
  "$PLATENAME",
  "$GUID",
  "$COM",
  "$OP",
  "$PROJ",
]);
function keywords(text: string, l: L) {
  const delimiter = text[0];
  const fields: string[] = [];
  const result = new Map<string, string>();
  // A number of native extensions use case-sensitive keyword lookups.
  const spelling = new Map<string, string>();
  let item = "";
  for (let i = 1; i < text.length; i++) {
    if (text[i] !== delimiter) item += text[i];
    else if (text[i + 1] === delimiter) {
      item += delimiter;
      i++;
    } else {
      fields.push(item);
      item = "";
    }
  }
  if (
    !delimiter ||
    !delimiter.charCodeAt(0) ||
    delimiter.charCodeAt(0) > 127 ||
    item ||
    !fields.length ||
    fields.length % 2
  )
    throw Error(l("Malformed FCS TEXT.", "FCS TEXT 格式无效。"));
  for (let i = 0; i < fields.length; i += 2) {
    const key = fields[i].toUpperCase();
    if (!key || !fields[i + 1] || result.has(key))
      throw Error(l("Duplicate or empty keyword", "字段重复或为空") + " · " + key);
    result.set(key, fields[i + 1]);
    spelling.set(key, fields[i]);
  }
  return { tags: result, spelling };
}
async function readHeader(file: File, l: L) {
  const head = decoder.decode(await file.slice(0, 58).arrayBuffer());
  const version = head.slice(0, 6);
  if (head.length !== 58 || !["FCS3.0", "FCS3.1"].includes(version))
    throw Error(l("Requires FCS 3.0 or 3.1.", "需要 FCS 3.0 或 3.1。"));
  const offset = (i: number) => {
    const text = head.slice(i, i + 8).trim();
    if (!/^\d*$/.test(text)) throw Error(l("Invalid FCS offsets.", "FCS 偏移无效。"));
    return Number(text);
  };
  const start = offset(10),
    end = offset(18);
  if (start < 58 || end < start || end - start + 1 > textLimit || end >= file.size)
    throw Error(l("Invalid TEXT bounds.", "TEXT 边界无效。"));
  const { tags, spelling } = keywords(decoder.decode(await file.slice(start, end + 1).arrayBuffer()), l);
  return { tags, spelling, version, offset, end };
}

function acquired(date: string, time: string, l: L) {
  const d = /^(\d{1,2})-([a-zA-Z]{3})-(\d{4})$/.exec(date);
  const t = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(time);
  const message = l(
    "Expected $DATE DD-MMM-YYYY and $BTIM HH:MM:SS[.sss].",
    "需要 $DATE 日-英文月份-年 和 $BTIM 时:分:秒[.毫秒]。",
  );
  if (!d || !t) throw Error(message);
  const month = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ").indexOf(d[2].toUpperCase());
  const stamp = new Date(
    Date.UTC(+d[3], month, +d[1], +t[1], +t[2], +t[3], Number((t[4] ?? "").padEnd(3, "0"))),
  );
  if (
    month < 0 ||
    stamp.getUTCFullYear() !== +d[3] ||
    stamp.getUTCMonth() !== month ||
    stamp.getUTCDate() !== +d[1] ||
    +t[1] > 23 ||
    +t[2] > 59 ||
    +t[3] > 59
  )
    throw Error(message);
  return stamp.valueOf();
}

// Raw workspace exports regenerate several storage fields, so validate this
// same contract against the original acquisition keywords before exporting.
export function inspectMergeKeywords(tags: Map<string, string>, l: L) {
  return inspectSchema(tags, l);
}

// Merged files deliberately omit the individual acquisition date and start.
// Only the read-only history view may take these from the first recorded input.
function inspectSchema(tags: Map<string, string>, l: L, history?: { date: string; time: string }) {
  const fail = (key: string) =>
    Error(l("Missing or unsupported field", "缺失或不支持的字段") + " · " + key);
  function required(key: string) {
    const v = tags.get(key)?.trim();
    if (!v || /^(unknown|null|n\/?a|none|undefined|-)$/i.test(v)) throw fail(key);
    return v;
  }
  const positive = (key: string, integer = false) => {
    const v = required(key),
      n = Number(v);
    if (
      !/^[0-9]+(?:\.[0-9]+)?(?:e[+-]?\d+)?$/i.test(v) ||
      !Number.isFinite(n) ||
      n <= 0 ||
      (integer && !Number.isSafeInteger(n))
    )
      throw fail(key);
    return n;
  };
  if (!history && tags.has(infoKey))
    throw Error(l("Cannot merge a previously merged sample.", "不接受已合并的样本作为输入。"));
  if (
    tags.has("$UNICODE") ||
    ["$NEXTDATA", "$BEGINSTEXT", "$ENDSTEXT", "$BEGINANALYSIS", "$ENDANALYSIS"].some(
      (k) => tags.has(k) && !/^0+$/.test(required(k)),
    )
  )
    throw Error(l("Use a single dataset without supplemental segments.", "仅支持不含额外段的单数据集。"));
  if (required("$MODE") !== "L") throw fail("$MODE");
  const type = required("$DATATYPE"),
    order = required("$BYTEORD").replaceAll(" ", "");
  if (!["F", "D", "I"].includes(type)) throw fail("$DATATYPE");
  const little = ["1,2,3,4", "1,2,3,4,5,6,7,8"].includes(order);
  if (!little && !["4,3,2,1", "8,7,6,5,4,3,2,1"].includes(order)) throw fail("$BYTEORD");
  const model = required("$CYT"),
    serial = required("$CYTSN");
  for (const field of ["$CYT", "$CYTSN", "OPTICAL_CONFIGURATION"]) {
    if (
      /^(?:0+|unknown|unavailable|not (?:known|specified|available|recorded)|未知|未提供|未记录|—|–|\?)$/i.test(
        required(field),
      )
    )
      throw fail(field);
  }
  // Additional explicit acquisition metadata. Never infer the mode from volume
  // or infer optical equivalence from strings such as FITC-A and PE-A.
  // NCFLConfig declares detector and pulse names, not complete optical hardware.

  const mode = required("ABSOLUTE_COUNT_MODE").toLowerCase();
  if (!["on", "off", "1", "0", "true", "false"].includes(mode)) throw fail("ABSOLUTE_COUNT_MODE");
  const absolute = ["on", "1", "true"].includes(mode);
  const volume = absolute || tags.has("$VOL") ? positive("$VOL", true) : null;
  const date = history?.date ?? required("$DATE"),
    time = history?.time ?? required("$BTIM"),
    timestamp = acquired(date, time, l);
  const events = positive("$TOT", true),
    parameters = positive("$PAR", true),
    step = positive("$TIMESTEP");
  if (parameters < 2 || parameters > 1024 || events * parameters > dataLimit) throw fail("$PAR / $TOT");
  let row = 0,
    clock = -1,
    width = 0,
    range = 0,
    timeKey = "";
  // A CytoGlint export with aliases swaps the original name into $PnS.
  // Only the history reader may consult a unique secondary Time label.
  const allowTimeLabel = !!history && !Array.from({ length: parameters }, (_, i) => i + 1).some(
    (n) => tags.get("$P" + n + "N")?.trim().toUpperCase() === "TIME",
  );
  const names = new Set<string>();
  for (let n = 1; n <= parameters; n++) {
    const key = "$P" + n;
    const name = required(key + "N").toUpperCase(),
      bits = positive(key + "B", true),
      limit = positive(key + "R");
    if (names.has(name)) throw fail(key + "N");
    names.add(name);
    if (
      (type === "F" && bits !== 32) ||
      (type === "D" && bits !== 64) ||
      (type === "I" && (![8, 16, 32].includes(bits) || limit > 2 ** bits || !Number.isInteger(limit)))
    )
      throw fail(key + "B/R");
    if (tags.has(key + "DATATYPE") && required(key + "DATATYPE") !== type) throw fail(key + "DATATYPE");
    const a = required(key + "E")
      .split(",")
      .map((v) => v.trim());
    if (a.length !== 2 || a.some((v) => !v || !Number.isFinite(Number(v)) || Number(v) < 0))
      throw fail(key + "E");
    if (name === "TIME" || (allowTimeLabel && tags.get(key + "S")?.trim().toUpperCase() === "TIME")) {
      if (clock >= 0) throw fail("Time");
      if (a.some((v) => Number(v) !== 0) || (tags.has(key + "G") && positive(key + "G") !== 1))
        throw fail(key + "E/G");
      clock = row;
      width = bits / 8;
      range = limit;
      timeKey = key;
    }
    row += bits / 8;
  }
  if (clock < 0) throw fail("Time");
  return {
    model,
    serial,
    absolute,
    volume,
    date,
    time,
    timestamp,
    events,
    parameters,
    step,
    clock,
    width,
    range,
    timeKey,
    type,
    little,
    row,
  };
}

async function inspect(file: File, l: L) {
  return inspectDataset(file, await readHeader(file, l), l);
}

function inspectDataset(
  file: File,
  { tags, spelling, version, offset, end }: Awaited<ReturnType<typeof readHeader>>,
  l: L,
  history?: { date: string; time: string },
) {
  if (offset(42) || offset(50))
    throw Error(l("Use a single dataset without supplemental segments.", "仅支持不含额外段的单数据集。"));
  const schema = inspectSchema(tags, l, history);
  const { row, events } = schema;
  const fail = (key: string) =>
    Error(l("Missing or unsupported field", "缺失或不支持的字段") + " · " + key);
  const dataOffset = (key: string, pos: number) => {
    const header = offset(pos),
      text = tags.has(key) ? Number(tags.get(key)?.trim() || NaN) : 0;
    if (!Number.isSafeInteger(text) || text < 0 || (header && text && header !== text)) throw fail(key);
    return header || text;
  };
  const start = dataOffset("$BEGINDATA", 26),
    stop = dataOffset("$ENDDATA", 34);
  if (start <= end || stop >= file.size || stop - start + 1 !== row * events)
    throw fail("$BEGINDATA / $ENDDATA");
  return { file, tags, spelling, version, start, ...schema };
}
type Input = Awaited<ReturnType<typeof inspect>> & {
  sampleId?: string;
  origin?: { sample: string; specimen?: string };
};
type Comparable = Pick<Input, "tags" | "spelling" | "volume">;
export function checkMergeKeywords(first: Comparable, part: Comparable, l: L) {
  for (const key of new Set([...part.tags.keys(), ...first.tags.keys()])) {
    if (
      !volatile.has(key) &&
      (first.tags.get(key) !== part.tags.get(key) || first.spelling.get(key) !== part.spelling.get(key))
    )
      throw Error(l("Incompatible metadata", "元数据不兼容") + " · " + key);
  }
  if ((part.volume == null) !== (first.volume == null))
    throw Error(l("Inconsistent $VOL.", "$VOL 信息不一致。"));
}

export async function planMerge(files: File[], l: L = english, signal?: AbortSignal) {
  if (files.length < 2) throw Error(l("Select at least two FCS files.", "请至少选择两个 FCS 文件。"));
  const parts: Input[] = [];
  let events = 0;
  for (const f of files) {
    signal?.throwIfAborted();
    try {
      const part = await inspect(f, l);
      const first = parts[0];
      if (first) {
        if (first.version !== part.version) throw Error(l("FCS versions differ.", "FCS 版本不同。"));
        checkMergeKeywords(first, part, l);
      }
      if (parts.some((p) => p.timestamp === part.timestamp))
        throw Error(l("Duplicate acquisition start time.", "采集开始时间重复，无法确定顺序。"));
      events += part.events;
      if (events >= 10_000_000 || events * part.parameters > dataLimit)
        throw Error(
          l(
            "Requires fewer than 10 million events and at most 100 million values.",
            "总事件必须少于 1,000 万，数值总数最多 1 亿。",
          ),
        );
      parts.push(part);
    } catch (e) {
      throw Error(f.name + " · " + (e instanceof Error ? e.message : String(e)));
    }
  }
  parts.sort((a, b) => a.timestamp - b.timestamp);
  return { parts, events };
}
export type MergePlan = Awaited<ReturnType<typeof planMerge>>;
export function mergeSourceId(value: unknown) {
  return typeof value === "string" && /^s[1-9][0-9]{0,15}$/.test(value) ? value : undefined;
}
export interface MergeInfo {
  version: 1;
  name: string;
  events: number;
  gapSeconds: 30;
  step: number;
  instrument: string;
  serial: string;
  absoluteCount: boolean;
  inputs: {
    file: string;
    specimen?: string;
    sample?: string;
    /** Historical workspace identity, never a link to the current workspace. */
    sourceIdAtMerge?: string;
    date: string;
    time: string;
    events: number;
    start: number;
    end: number;
    offsetTicks: number;
  }[];
}

// One acquisition-ordered projection for both previews and the persisted history.
// Time offsets require a separate DATA check and must never be guessed here.
export function mergeSources(plan: MergePlan) {
  let end = 0;
  return plan.parts.map((part) => {
    const start = end + 1;
    end += part.events;
    return {
      file: part.file.name,
      ...(mergeSourceId(part.sampleId) ? { sourceIdAtMerge: part.sampleId } : {}),
      specimen: part.origin ? part.origin.specimen : part.tags.get("$SRC"),
      sample: part.origin ? part.origin.sample : part.tags.get("$SMNO"),
      date: part.date,
      time: part.time,
      events: part.events,
      start,
      end,
    };
  });
}

// Mirror the provenance accepted by sample_details.rs. Do not silently lose
// a name on reopen or embed an operating-system path in the merged metadata.
export function safeName(value: string | undefined): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return (
    !!trimmed &&
    encoder.encode(value).length <= 512 &&
    !/[\u0000-\u001f\u007f-\u009f\\]/.test(value) &&
    !/^[/{\[<]|:\/\/| \/|\.\.\//.test(trimmed) &&
    !trimmed.split(/\s+/).some((s) => s.length > 180 && /^[\x00-\x7f]+$/.test(s))
  );
}

// Keep standalone file export available for names that the project cannot display.
export function mergeHistoryError(info: MergeInfo, l: L = english) {
  const valid =
    info.inputs.length >= 2 &&
    info.inputs.length <= 4096 &&
    encoder.encode(JSON.stringify(info)).length <= 1_048_576 &&
    info.inputs.every(
      (item) =>
        safeName(item.file) &&
        !item.file.includes("/") &&
        [item.sample, item.specimen].every((value) => value == null || safeName(value)),
    );
  return valid
    ? ""
    : l(
        "Download only. The project cannot retain these source names or history.",
        "仅支持下载。项目无法完整保留源文件名或合并记录。",
      );
}
function prefix(tags: Map<string, string>, version: string, bytes: number, l: L) {
  // Use a delimiter absent from the metadata to avoid ambiguities at field boundaries.
  const delimiter = ["|", "~", "^", "!", ";", "\u001f"].find((ch) =>
    [...tags].every(([k, v]) => !k.includes(ch) && !v.includes(ch)),
  );
  if (!delimiter) throw Error(l("Could not encode the merged metadata.", "合并元数据无法安全编码。"));
  tags.set("$BEGINDATA", "0000000000");
  tags.set("$ENDDATA", "0000000000");
  const text = () =>
    encoder.encode(delimiter + [...tags].map((pair) => pair.join(delimiter)).join(delimiter) + delimiter);
  const length = text().length;
  if (length > textLimit)
    throw Error(l("Metadata exceeds the FCS reader limit.", "元数据超过 FCS 读取限制。"));
  const begin = 58 + length,
    end = begin + bytes - 1;
  tags.set("$BEGINDATA", String(begin).padStart(10, "0"));
  tags.set("$ENDDATA", String(end).padStart(10, "0"));
  const offsets = [58, begin - 1, end > 99999999 ? 0 : begin, end > 99999999 ? 0 : end, 0, 0];
  return [encoder.encode(version + "    " + offsets.map((n) => String(n).padStart(8)).join("")), text()];
}

function readTime(view: DataView, t: number, schema: Input) {
  const { type, little, width } = schema;
  if (type === "F") return view.getFloat32(t, little);
  if (type === "D") return view.getFloat64(t, little);
  if (width === 4) return view.getUint32(t, little);
  if (width === 2) return view.getUint16(t, little);
  return view.getUint8(t);
}

function validGap(last: number, next: number, step: number) {
  return (
    Math.abs((next - last) * step - 30) <= 1e-5 &&
    Math.abs((Math.fround(next) - Math.fround(last)) * step - 30) <= 1e-5
  );
}

type MergeSpan = {
  firstTick: number;
  lastTick: number;
  originalFirst: number;
  originalLast: number;
  offsetTicks: number;
};
export type CheckedMergePlan = MergePlan & { timeline: MergeSpan[] };

// Rehearse exactly the writer's conversions and analyzer precision before
// enabling Merge. Only the current 4 MiB slice is needed during the check.
async function scanMerge(
  plan: MergePlan,
  l: L,
  onChunk?: (buffer: ArrayBuffer, done: number) => void,
  signal?: AbortSignal,
) {
  const first = plan.parts[0];
  const { step, clock, row, width, type, little } = first;
  const timeline: MergeSpan[] = [];
  let last = 0,
    emitted = 0,
    volume = 0;
  const perChunk = Math.max(1, Math.floor((4 * 1024 * 1024) / row));
  const invalid = l("Invalid or unrepresentable Time value.", "Time 无效或超出可表示的精度。");
  for (const part of plan.parts) {
    const problem = (event: number, reason = invalid) =>
      Error(
        (part.sampleId ? part.sampleId + " · " : "") + part.file.name +
          " · " + l("Event ", "事件 ") + event + " · " + reason,
      );
    let firstTick = 0,
      originalFirst = 0,
      offset = 0,
      previous = -1,
      stored = -1;
    volume += part.volume ?? 0;
    for (let start = 0; start < part.events; start += perChunk) {
      signal?.throwIfAborted();
      const count = Math.min(perChunk, part.events - start);
      const at = part.start + start * row;
      const buffer = await part.file.slice(at, at + count * row).arrayBuffer();
      signal?.throwIfAborted();
      const view = new DataView(buffer);
      for (let j = 0; j < count; j++) {
        const t = clock + j * row;
        const read = () => readTime(view, t, first);
        const before = read();
        if (!Number.isFinite(before) || before < 0 || before >= part.range)
          throw problem(start + j + 1);
        if (before < previous)
          throw problem(start + j + 1, l("Time decreased.", "Time 倒退。"));
        const beginning = start + j === 0;
        if (beginning && emitted) offset = last + 30 / step - before;
        const after = before + offset;
        if (type === "I") {
          const ticks = Math.round(after);
          if (Math.abs(ticks - after) > 1e-6 || ticks < 0 || ticks >= 2 ** (width * 8))
            throw problem(start + j + 1);
          if (width === 4) view.setUint32(t, ticks, little);
          else if (width === 2) view.setUint16(t, ticks, little);
          else view.setUint8(t, ticks);
        } else if (type === "F") view.setFloat32(t, after, little);
        else view.setFloat64(t, after, little);
        const value = read();
        if (
          !Number.isFinite(value * step) ||
          !Number.isFinite(before * step) ||
          !Number.isFinite(Math.fround(value)) ||
          // The active analyzer stores even integer and double inputs in f32.
          (before > previous && Math.fround(stored) >= Math.fround(value)) ||
          (beginning && emitted && !validGap(last, value, step))
        )
          throw problem(start + j + 1);
        if (beginning) {
          originalFirst = before;
          firstTick = value;
        }
        previous = before;
        stored = value;
        last = value;
      }
      emitted += count;
      onChunk?.(buffer, emitted);
    }
    timeline.push({ firstTick, lastTick: last, originalFirst, originalLast: previous, offsetTicks: offset });
  }
  return { timeline, emitted, last, volume };
}

export async function checkMergeTimeline(
  plan: MergePlan,
  l: L = english,
  signal?: AbortSignal,
): Promise<CheckedMergePlan> {
  const { timeline } = await scanMerge(plan, l, undefined, signal);
  return { ...plan, timeline };
}

export async function mergeFcs(
  plan: MergePlan,
  name: string,
  l: L = english,
  onProgress?: (done: number) => void,
) {
  const first = plan.parts[0];
  const { step, row } = first;
  const info: MergeInfo = {
    version: 1,
    name,
    events: plan.events,
    gapSeconds: 30,
    step,
    instrument: first.model,
    serial: first.serial,
    absoluteCount: first.absolute,
    inputs: [],
  };
  const sources = mergeSources(plan);
  const chunks: BlobPart[] = [];
  const { timeline, emitted, last, volume } = await scanMerge(plan, l, (buffer, done) => {
    chunks.push(new Blob([buffer]));
    onProgress?.(done);
  });
  info.inputs = sources.map((source, i) => ({ ...source, offsetTicks: timeline[i].offsetTicks }));
  const tags = new Map(first.tags);
  for (const key of volatile) tags.delete(key);
  tags.set("$FIL", name);
  tags.set("$TOT", String(emitted));
  let sourceInfo = JSON.stringify(info);
  if (first.sampleId) {
    // Optional identifiers must not make otherwise valid legacy history too large.
    if (encoder.encode(sourceInfo).length > 1_048_576) {
      for (const source of info.inputs) delete source.sourceIdAtMerge;
      sourceInfo = JSON.stringify(info);
    }
    const issue = mergeHistoryError(info, l);
    if (issue) throw Error(issue);
  }
  tags.set(infoKey, sourceInfo);
  tags.set(first.timeKey + "R", String(Math.max(first.range, Math.floor(last) + 1)));
  if (!Number.isSafeInteger(volume)) throw Error(l("Invalid total volume.", "合计体积无效。"));
  if (volume) tags.set("$VOL", String(volume));
  const outputTags = new Map([...tags].map(([key, v]) => [first.spelling.get(key) ?? key, v] as const));
  const file = new File([...prefix(outputTags, first.version, row * emitted, l), ...chunks], name, {
    type: "application/octet-stream",
  });
  return { file, info };
}

export async function readMergeHistory(file: File, l: L = english) {
  const header = await readHeader(file, l);
  const { tags } = header;
  const raw = tags.get(infoKey);
  const invalid = Error(
    l(
      "Choose at least two source files, or one merged FCS with merge information.",
      "请选择至少两个源文件，或一个含合并说明的 FCS。",
    ),
  );
  if (!raw) throw invalid;
  const mismatch = Error(l("Inconsistent FCS merge history.", "FCS 合并来源记录不一致。"));
  let info: MergeInfo;
  try {
    info = JSON.parse(raw);
  } catch {
    throw invalid;
  }
  if (
    info?.version !== 1 ||
    info.events !== Number(tags.get("$TOT")) ||
    typeof info.name !== "string" ||
    !info.name.trim() ||
    info.name !== tags.get("$FIL") ||
    !Number.isFinite(info.step) ||
    info.events >= 10_000_000 ||
    info.gapSeconds !== 30 ||
    typeof info.instrument !== "string" ||
    typeof info.serial !== "string" ||
    typeof info.absoluteCount !== "boolean" ||
    !Array.isArray(info.inputs) ||
    info.inputs.length < 2
  )
    throw mismatch;
  let n = 0;
  let previous = -Infinity;
  for (const part of info.inputs) {
    if (
      !part ||
      ![part.file, part.date, part.time].every((v) => typeof v === "string" && v.trim()) ||
      !Number.isFinite(part.offsetTicks) ||
      ![part.specimen, part.sample].every((v) => v == null || typeof v === "string") ||
      !Number.isSafeInteger(part.events) ||
      part.events <= 0 ||
      part.start !== n + 1 ||
      part.end !== n + part.events
    )
      throw mismatch;
    const timestamp = acquired(part.date, part.time, l);
    if (timestamp <= previous) throw mismatch;
    previous = timestamp;
    n += part.events;
  }
  const schema = inspectDataset(file, header, l, info.inputs[0]);
  if (
    n !== info.events ||
    schema.model !== info.instrument ||
    schema.serial !== info.serial ||
    schema.step !== info.step ||
    schema.absolute !== info.absoluteCount
  )
    throw mismatch;
  // Check the advertised gap against the actual adjacent events. Cache short
  // ranges for densely packed inputs without materializing the full DATA block.
  // Event deletion remaps the retained ranges but keeps original Time values
  // and offsets. A nonzero first offset or a wider boundary can therefore be
  // legitimate. Neither proves that the original 30-second gap is still visible.
  let gapVerified = info.inputs[0].offsetTicks === 0;
  let view: DataView | undefined;
  let base = 0;
  for (let i = 1; i < info.inputs.length; i++) {
    const at = schema.start + (info.inputs[i].start - 2) * schema.row + schema.clock;
    const end = at + schema.row + schema.width;
    if (!view || end > base + view.byteLength) {
      base = at;
      view = new DataView(await file.slice(base, base + 65536).arrayBuffer());
    }
    const last = readTime(view, at - base, schema);
    const next = readTime(view, at - base + schema.row, schema);
    const seconds = (next - last) * schema.step;
    if (!Number.isFinite(seconds) || last < 0 || next >= schema.range || seconds < 30 - 1e-5)
      throw mismatch;
    if (!validGap(last, next, schema.step)) gapVerified = false;
  }
  return { info, gapVerified };
}

// Return the embedded record unchanged. Display code must use readMergeHistory
// so a recorded interval cannot be mistaken for a checked interval.
export async function readMergeInfo(file: File, l: L = english) {
  return (await readMergeHistory(file, l)).info;
}
