import type { PlateTarget } from "./ncf-qc";
import type { Sample } from "./types";
import { makeQcEntry, type QcEntry } from "./qc-history.ts";
import { qcDefaults, qcIssue, type QcOptions } from "./smart-preview.ts";
import type { SmartReport } from "./SmartAnalysis";
import { delimited } from "./batch-data.ts";

export type QcBatchResult = { entry: QcEntry; error?: never } | { entry?: never; error: string };
type Read = (id: string, options: QcOptions) => Promise<SmartReport>;

// Derive channels, time and window size from each original acquisition. Never
// reuse channel indices from the active sample in a different panel.
export async function qcBatchRow(sample: Sample, read: Read): Promise<QcBatchResult> {
  const options = qcDefaults(sample);
  const error = qcIssue(sample, options);
  if (error) return { error };
  try {
    const report = await read(sample.id, options);
    const entry = makeQcEntry(sample, report, options, {
      id: crypto.randomUUID(), createdAt: new Date().toISOString(), note: "", operator: "", batch: "",
    });
    return { entry };
  } catch (cause) {
    if (cause instanceof Error && cause.message !== "Invalid SmartQC history" && cause.message)
      return { error: cause.message };
    return { error: "smart.diagnostic16" };
  }
}

// Include skipped and pending acquisitions instead of silently losing them
// when exporting a stopped run. Only a validated result can contribute counts.
export function batchQcCsv(samples: (Pick<Sample, "name"|"id"|"events"|"location">|PlateTarget)[], rows: QcBatchResult[], zh: boolean, describe: (error: string) => string) {
  const l = (en: string, cn: string) => zh ? cn : en;
  const header = [l("Sample ID","样本 ID"), l("Sample","样本"), l("Plate","板"), l("Well","孔位"),
    l("Status","状态"),l("Events","总事件数"), l("Good","良好事件数"),l("Flagged","标记事件数"),l("Flagged (%)","标记 (%)"),
    l("Detector limit","检测器上限"),l("Nonfinite","非有限值"),l("Signal instability","信号不稳定"),l("Time or rate","时间或速率异常"),
    l("Time channel","时间通道"),l("Events per window","每窗事件数"),l("Threshold","阈值"),l("Method","方法")];
  const plate=samples.some(s=>"wellSource" in s);
  if (plate) header.push(l("Group","分组"), "SD", "SC", l("Original name","原始名称"));
  return delimited([header, ...samples.map((sample,i)=>{
    const r = rows[i], e = r?.entry;
    const status = !r ? l("Pending","待检查") : e ? l("Preview","预览") : describe(r.error);
    return [sample.id,sample.name,sample.location?.plate??"",sample.location?.well??"",status,sample.events,
      e?.good??null,e?.flagged??null,e ? e.flagged*100/e.events : null,e?.reasons[1]??null,e?.reasons[0]??null,
      e?.reasons[2]??null,e?.options.time!=null ? e.reasons[3] : null,
      e?.options.time!=null ? e.channels[e.options.time].name : "",e?.options.window??null,e?.options.threshold??null,e?.method??"",
      ...(plate ? ("wellSource" in sample ? [sample.tube.group,sample.id,sample.tube.sc,sample.tube.name] : ["","","",""]) : [])];
  })],",");
}
