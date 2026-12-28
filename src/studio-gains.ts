import { parameterGain } from "./ordinary-gain-check.ts";
import type { SampleDetail } from "./sample-details";
import type { Sample } from "./types";

// Only retain the bounded, original parameter fields needed by this table.
// The engine can reuse an ID in a different project or acquisition.
export function gainRecord(id: string, records: SampleDetail[]): SampleDetail {
  const [row] = records;
  if (records.length !== 1 || row?.sample_id !== id || !row.keywords) throw Error("Invalid sample scope");
  const keywords = Object.fromEntries(Object.entries(row.keywords).filter(([k]) => /^\$P\d+[NGV]$/i.test(k)));
  return {sample_id: id, keywords};
}

export function studioGain(sample: Sample, record: SampleDetail | null | undefined, zh: boolean, sourceWell = false) {
  const l = (en: string, cn: string) => zh ? cn : en;
  const lookup = parameterGain(sample, sourceWell ? undefined : record ?? undefined);
  const names = new Set<string>(), ambiguous = new Set<string>();
  for (const {name} of sample.channels) {
    if (names.has(name)) ambiguous.add(name);
    names.add(name);
  }
  const tags = new Set(Object.keys(record?.keywords ?? {}).map(k => k.toUpperCase()));
  const source = new Map<string, number>();
  (sample.source_original_channels ?? sample.original_channels).forEach(({name}, i) =>
    source.set(name, source.has(name) ? 0 : i + 1));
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
      const tag = p ? "$P" + p + "G" : "$PnG";
      const state = sample.native_acquisition?.channel_gains.status;
      const parts = [name, data.gain != null ? detector + " " + data.gain :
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
