import type {PlotState,PlotSettings,Sample} from './types';
import { parameterTransform } from "./axis-channel.ts";
import { analysisOptions } from "./analysis-options.ts";
import { pulseOf } from './auto-control-import.ts';

type VisibilitySample=Pick<Sample,'channels'|'native_parameter_visibility'|'hidden_channel_indices'> & Partial<Pick<Sample,'original_channels'>>;

/** Saved display flags never remove an event column or change its numeric index.
 * Legacy/minimal views without original-channel metadata remain selectable when
 * they carry no visibility contract; explicit indexed/named flags still apply. */
function matrixParameterVisible(sample:VisibilitySample,index:number):boolean {
  if(index<0||index>=sample.channels.length)return false;
  if(index<(sample.original_channels?.length??0)||sample.native_parameter_visibility==null)return true;
  const flags=sample.native_parameter_visibility[sample.channels[index].name];
  return !!flags&&flags.available&&!flags.skip;
}
export function parameterVisible(sample:VisibilitySample,index:number):boolean {
  if(index<0||index>=sample.channels.length)return false;
  if(index<(sample.original_channels?.length??0))return true;
  return sample.hidden_channel_indices!==undefined?!sample.hidden_channel_indices.includes(index):matrixParameterVisible(sample,index);
}
export function parameterChoices(sample:VisibilitySample,retained:readonly number[]=[]){
  return sample.channels.map((channel,index)=>({channel,index,visible:parameterVisible(sample,index)})).filter(item=>item.visible||retained.includes(item.index));
}
/** Position is into the COMPLETE matrix, while clipboard row/column is into this list. */
export function visibleMatrixPositions(sample:VisibilitySample,indices:readonly number[]){
  return indices.map((index,position)=>({index,position})).filter(item=>matrixParameterVisible(sample,item.index));
}

// Group by the recorded signal name only. Marker labels and display aliases
// may contain "Time"/"Area" or refer to another detector altogether.
type Family = "height" | "area" | "width" | "time" | "other";
const groupOrder = [
  ["height", "scatter"],
  ["height", "fluorescence"],
  ["area", "scatter"],
  ["area", "fluorescence"],
  ["width", ""],
  ["time", ""],
  ["other", "scatter"],
  ["other", "fluorescence"],
  ["other", ""],
] as const;
function groupKey(raw: string) {
  const name = raw.trim().toUpperCase();
  if (/^TIME(?:$|[\s(_-])/.test(name)) return "time";
  if (/^(?:WIDTH|EVENT[-_\s]?WIDTH)(?:$|[-_\s(])|[-_\s](?:WIDTH|W)$/.test(name)) return "width";
  if (/^(?:COUNT|CHANNELS|EVENT#|PRESSURE|WEIGHT|REF-L)/.test(name)) return "other";
  const scatter = /^(?:(?:FS|SS)(?:$|[-_\s])|FSC|SSC|BSSC|VSSC|LIGHTLOSS)/.test(name);
  const pulse = pulseOf(name);
  if (scatter) return (pulse ?? "other") + "-scatter";
  if (pulse) return pulse + "-fluorescence";
  if (/^(?:(?:FL|[RBVYUG]L|BV|BUV|AF)\d+|FITC|APC|PE|DAPI|PERCP)(?:$|[-_\s])/.test(name))
    return "other-fluorescence";
  return "other";
}

export function parameterGroups(sample: VisibilitySample, retained: readonly number[] = [], zh = false) {
  const items = parameterChoices(sample, retained);
  const grouped = new Map<string, typeof items>();
  for (const item of items) {
    const key = groupKey(item.channel.name);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(item);
  }
  const families: Record<Family, string> = zh
    ? { height: "高度", area: "面积", width: "宽度", time: "时间", other: "其他" }
    : { height: "Height", area: "Area", width: "Width", time: "Time", other: "Other" };
  const signals = zh
    ? { scatter: "散射光", fluorescence: "荧光" }
    : { scatter: "Scatter", fluorescence: "Fluorescence" };
  return groupOrder.flatMap(([family, signal]) => {
    const id = signal ? family + "-" + signal : family;
    const rows = grouped.get(id);
    if (!rows) return [];
    const heading = signal ? signals[signal] : families[family];
    const label = signal && family !== "other" ? families[family] + " · " + heading : heading;
    return [{ id, family, familyLabel: families[family], heading, label, items: rows }];
  });
}

// Count is a histogram's binned event frequency, never a channel index.
// Return a single settings + kind patch so dependency review and undo stay atomic.
export function axisParameterChange(
  plot: PlotState,
  axis: "x" | "y",
  value: number | "count",
  sample?: Pick<Sample, "channels">,
): { kind?: "histogram" | "scatter"; settings: PlotSettings } | undefined {
  if (plot.kind === "spectrum") return;
  const { settings, allowed_kinds } = plot;
  const counts = plot.kind === "histogram" && axis === "y";
  if (value === "count") {
    if (axis !== "y" || counts || (allowed_kinds && !allowed_kinds.includes("histogram"))) return;
    return { kind: "histogram", settings };
  }
  if (!Number.isSafeInteger(value) || value < 0) return;
  if (counts && allowed_kinds && !allowed_kinds.includes("scatter")) return;
  if (!counts && settings[axis] === value) return;
  const channel = sample?.channels[value];
  const transform = channel && parameterTransform(channel.name, analysisOptions().fluorescenceScale);
  const next = { ...settings, [axis]: value };
  if (transform) next[`${axis}_transform`] = transform;
  return counts ? { kind: "scatter", settings: next } : { settings: next };
}
