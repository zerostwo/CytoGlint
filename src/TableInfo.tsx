import { useEffect, useMemo, useState } from "react";
import type { Snapshot } from "./ncf-data";
import type { Workspace } from "./types";
import { sampleDetails } from "./bridge";
import { batchMetadata, type BatchMetadata, type BatchMetadataInput } from "./batch-metadata";

// Read the same bounded keyword summaries as sample properties. Bind by ID,
// never by display name or return order. A missing field is valid, a failed
// request is not an empty metadata record.
export async function readTableInfo(w: Workspace, snapshot: Snapshot | undefined, current: () => boolean) {
  const metadata = new Map<Workspace["samples"][number], BatchMetadata>();
  for (let start = 0; start < w.samples.length; start += 8) {
    if (!current()) throw Error("stale");
    const ids = w.samples.slice(start, start + 8).map(s => s.id);
    const records = await sampleDetails(ids);
    if (!current()) throw Error("stale");
    const batch = batchMetadata(w, { details: records, snapshot }, ids);
    if (batch.size !== ids.length) throw Error("invalid-scope");
    for (const [sample, fields] of batch) metadata.set(sample, fields);
  }
  return { metadata };
}

export function useTableInfo(w: Workspace | undefined, snapshot: Snapshot | undefined, enabled: boolean) {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ w, snapshot, attempt }), [w, snapshot, attempt]);
  const [loaded, finish] = useState<{ request: object; info?: BatchMetadataInput }>();
  const ready = loaded?.request === request;
  useEffect(() => {
    if (!w || !enabled || ready) return;
    let current = true;
    readTableInfo(w, snapshot, () => current).then(
      info => { if (current) finish({ request, info }); },
      () => { if (current) finish({ request }); },
    );
    return () => { current = false; };
  }, [request, w, snapshot, enabled, ready]);
  const info = ready ? loaded?.info : undefined;
  const pending = !!w && enabled && !ready;
  const failed = !!w && enabled && ready && !info;
  const status = (l: (en: string, cn: string) => string) => pending
    ? <p role="status" className="bt-note">{l("Reading sample details…", "正在读取样本信息…")}</p>
    : failed && <p role="alert">{l("Source fields unavailable.", "无法读取原始信息。")}{" "}
        <button type="button" onClick={() => setAttempt(a => a+1)}>{l("Retry", "重试")}</button></p>;
  return { info, pending, status };
}
