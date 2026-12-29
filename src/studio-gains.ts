import { parameterGain } from "./ordinary-gain-check.ts";
import type { Entry, Source, Tube } from "./library";
import type { SampleDetail } from "./sample-details";
import type { Sample } from "./types";

// A raw well can also be added individually, outside the experiment navigator.
export function linkedGainTube(file: Entry | undefined, origins: Source[],
  loaded: ReadonlyMap<string,string>, sampleId?: string) {
  if (!file?.digest || !sampleId) return;
  const matches = origins.filter(o => o.id === file.id && o.sha === file.digest && o.sample !== "fcs" &&
    loaded.get(o.id + "/" + o.sample) === sampleId);
  if (matches.length !== 1) return;
  const rows = file.samples.filter(t => t.id === matches[0].sample);
  if (rows.length === 1 && !rows[0].error) return rows[0];
}

// Only retain the bounded, original parameter fields needed by this table.
// The engine can reuse an ID in a different project or acquisition.
export function gainRecord(id: string, records: SampleDetail[]): SampleDetail {
  const [row] = records;
  if (records.length !== 1 || row?.sample_id !== id || !row.keywords) throw Error("Invalid sample scope");
  const keywords = Object.fromEntries(Object.entries(row.keywords).filter(([k]) => /^\$P\d+[NEGV]$/i.test(k)));
  return {sample_id: id, keywords, detector_gains: row.detector_gains, final_values: row.final_values};
}

export function studioGain(sample: Sample, record: SampleDetail | null | undefined, zh: boolean,
  sourceWell = false, tube?: Tube) {
  const l = (en: string, cn: string) => zh ? cn : en;
  const lookup = parameterGain(sample, sourceWell || record?.sample_id !== sample.id ? undefined : record);
  const names = new Set<string>(), ambiguous = new Set<string>();
  for (const {name} of sample.channels) {
    if (names.has(name)) ambiguous.add(name);
    names.add(name);
  }
  const tags = new Map<string, string | undefined>();
  for (const [key, v] of Object.entries(record?.keywords ?? {})) {
    const k = key.toUpperCase();
    tags.set(k, tags.has(k) ? undefined : v);
  }
  const source = new Map<string, number>();
  const original = sample.source_original_channels ?? sample.original_channels;
  original.forEach(({name}, i) => source.set(name, source.has(name) ? 0 : i + 1));
  const gains = sourceWell && tube?.sc && tube.events === sample.events &&
    tube.detectorGains?.length === original.length && tube.channels?.length === original.length &&
    original.every((c, i) => c.name === tube.channels![i]) ? tube.detectorGains : undefined;
  // Native instrument settings are decoded by the engine. A voltage keyword
  // on its own (or a legacy status table) cannot establish a detector gain.
  const native = sample.native_acquisition;
  const provenance = native?.provenance as {kind?:string} | undefined;
  const readings = !sourceWell && provenance?.kind === "fcs_native_acquisition_v1" &&
    native?.channel_gains.status === "decoded" && record?.sample_id === sample.id && record.detector_gains;
  const detector = l("Detector gain", "检测器增益");
  const amplifier = l("Amplifier gain", "放大器增益");
  const voltage = l("Detector voltage", "检测器电压");
  return (channels: {index: number}[]) => {
    if (!channels.length) return {value: "—", title: l("Unavailable channel", "通道不可用")};
    const lines: string[] = [];
    const values = channels.map(({index}) => {
      const {name} = sample.channels[index];
      if (ambiguous.has(name)) {
        lines.push(name + " · " + l("Ambiguous channel", "同名通道无法核对"));
        return;
      }
      const data = lookup(name);
      const p = source.get(name);
      // In old NCF workspaces, the effective map does not preserve the
      // original gain/voltage flags. Require the verified well index instead.
      const saved = readings && data.detector && Object.hasOwn(readings, data.detector) ?
        readings[data.detector] : p && gains?.[p - 1];
      data.gain = saved && Number.isFinite(saved) && saved > 0 ? saved : undefined;
      const mode = "$P" + p + "E";
      const scale = tags.get(mode)?.split(",");
      // Final-value exports can write a neutral PnG=1 after post gain or
      // unmixing. A log-amplified source also has no usable linear gain.
      if ((record?.final_values && data.amplifier === 1) ||
          (tags.has(mode) && (scale?.length !== 2 || !scale.every(s => s.trim() && Number(s) === 0))))
        data.amplifier = undefined;
      const tag = p ? "$P" + p + "G" : "$PnG";
      const state = sample.native_acquisition?.channel_gains.status;
      const parts = [name, data.gain != null ? detector + " " + data.gain + (sourceWell ? " · NCF _pmtGain" : " · #NCPnG") :
        state === "invalid" ? l("Detector gain could not be decoded", "检测器增益解析失败") :
        l("No verified detector gain", "无可核实的检测器增益")];
      if (sourceWell) {
        lines.push(parts.join(" · "));
        return data.gain == null ? undefined : String(data.gain);
      }
      if (data.amplifier != null) parts.push(tag + " " + amplifier + " " + data.amplifier);
      else if (record === null) parts.push(l("Cannot read FCS keywords", "无法读取 FCS 关键字"));
      else if (record === undefined) parts.push(l("Reading keywords…", "正在读取关键字…"));
      else if (tags.has(tag)) parts.push(tag + l(" invalid or unmatched", " 无效或无法匹配"));
      else parts.push(tag + l(" unavailable", " 不可用"));
      if (data.voltage != null) parts.push("$P" + p + "V " + voltage + " " + data.voltage);
      lines.push(parts.join(" · "));
      // An amplifier gain always has its own prefix, even if the numeric values coincide.
      if (data.gain != null) return String(data.gain);
      if (data.amplifier != null) return "G " + data.amplifier;
    });
    // A single value must apply to every available pulse of this row.
    const mixed = new Set(values).size > 1;
    const value = mixed ? l("Varies", "分通道") : values[0] ?? (!sourceWell && record === undefined ? "…" : "—");
    return {value, title: lines.join("\n")};
  };
}
