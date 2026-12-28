import {spaceFetch} from "./space-context.ts";
import type { Acquisition, Snapshot } from "./ncf-data";
import { checkExternalQc, type QcEntry } from "./qc-history.ts";
import { qcDefaults } from "./smart-preview.ts";
import type { QcBatchResult } from "./qc-batch.ts";

export interface PlateTarget {
  wellSource: { key: string; sha: string; sd: string };
  name: string;
  tube: Acquisition;
  events: number;
  id: string;
  location: { plate: string; well: string };
}

export function plateTargets(plate: Snapshot): PlateTarget[] {
  if (!plate.library?.compute || new Set(plate.samples.map(t => t.id)).size !== plate.samples.length) return [];
  const key = plate.library.key;
  return plate.samples.map(t => ({
    wellSource: { key, sha: plate.sha, sd: t.id },
    tube: t, events: t.events, id: t.id,
    name: t.displayName || t.name,
    location: { plate: t.spec?.plate ?? "", well: t.well },
  }));
}

type Summary = Omit<QcEntry, "id" | "sampleId" | "sampleName" | "sourceName" | "imported" | "operator" | "note" | "batch" | "createdAt">;
type Reply = { source: { id: string; sha: string; sample: string }; summary: Summary };

export function verifiedWellEntry(target: PlateTarget, data: unknown): QcEntry {
  const { source, summary } = data as Reply;
  const { key, sha, sd } = target.wellSource;
  const t = target.tube;
  if (source?.id !== key || source?.sha !== sha || source?.sample !== sd ||
      t.id !== sd || !summary || summary.events !== t.events ||
      summary.channels.length !== t.channels.length ||
      summary.channels.some((c,i) => c.name !== t.channels[i])) throw Error("Source mismatch");
  const entry: QcEntry = {
    ...summary, id: crypto.randomUUID(), createdAt: new Date().toISOString(),
    operator: "", batch: "", note: "", imported: true, sampleId: "ncf:" + sha + ":sd:" + sd,
    sampleName: [t.well,t.group,target.name,"SD "+sd].filter(Boolean).join(" · "),
    sourceName: [t.spec?.plate,t.well,t.name,"SD " + sd].filter(Boolean).join(" · "),
  };
  checkExternalQc(entry);
  const defaults = qcDefaults({ original_channels: entry.channels, events: t.events });
  const options = entry.options;
  if (options.window !== defaults.window || options.threshold !== defaults.threshold ||
      options.time !== defaults.time || options.channels.length !== defaults.channels.length ||
      !options.channels.every((i,j) => i === defaults.channels[j])) throw Error("Settings mismatch");
  return entry;
}

export type PlateResult = QcBatchResult & { retry?: boolean };

// Only acquisition identifiers leave the tab. The operation does not read or
// change the current worker's session, sequence number, revision or active SD.
export async function checkPlateWell(target: PlateTarget, signal: AbortSignal, zh: boolean): Promise<PlateResult> {
  const l = (en:string, cn:string) => zh ? cn : en;
  if (target.events < 400) return { error: "smart.smallSample" };
  const invalid = l("Source or QC result mismatch","原始数据或质控结果不一致");
  try {
    const res = await spaceFetch("/api/compute/qc-preview", {
      method:"POST", headers:{"Content-Type":"application/json","X-FlowForge":"1"},
      body:JSON.stringify(target.wellSource), signal,
    });
    if (!res.ok) {
      if (res.status === 413) return { error:l("Well exceeds analysis limit","超出单孔计算容量") };
      if (res.status === 422) return { error:l("Could not check this acquisition","无法核对该孔原始事件") };
      return { retry:true, error: res.status === 429 ? l("Server busy","计算服务忙")
        : res.status === 409 ? l("Source changed. Reopen the file.","原文件已更新，请重新打开")
        : res.status === 401 || res.status === 403 ? l("Sign in again","请重新登录")
        : l("Service unavailable","计算服务暂不可用") };
    }
    const body = await res.json();
    try { return { entry: verifiedWellEntry(target,body) } }
    catch { return { error:invalid, retry:true } }
  } catch {
    return { error:l("Connection interrupted","连接中断"), retry:true };
  }
}
