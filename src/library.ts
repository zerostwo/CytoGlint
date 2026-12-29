import {localListing} from "./progress-store";
import {spaceFetch,spaceId} from "./space-context.ts";
import { receiveSample } from "./sample-stream";
import type { Transfer } from "./SampleTransfer";
import {libraryLabel} from "./library-labels";
import {preparationError} from "./library-preparation";
import { readProject, writeProject, loadBytes, importSelectedFiles } from "./bridge";
export const hosted =
  typeof document !== "undefined" &&
  !!document.querySelector('meta[name="flow-service"]');
import type { Workspace } from "./types";
export type Source = {
  displayTube?: Tube;
  server_well?: boolean;
  id: string;
  sample: string;
  name?: string;
  path?: string;
  sha?: string;
  metadata?: Record<string, number>;
};
export type Revision = {
  id: string;
  name: string;
  sources: Source[];
  stamp: number;
  sha: string;
  size: number;
};
export type Progress = Revision & {
  key: string;
  active: string;
  gates: number;
  plots: number;
  samples: number;
  local?: boolean;
  data?: Pick<Revision,"id"|"size"|"sha">;
};
export type Tube = {
  id: string;
  sc?: string;
  name?: string;
  channels?: string[];
  detectorGains?: (number | null)[];
  labels?: (string | null)[];
  time?: string;
  events: number;
  filtered?: number;
  dtype?: string;
  error?: string;
};
export type Entry = {
  origin?: string | null;
  folder: string;
  id: string;
  version: string;
  path: string;
  size: number;
  modified: string;
  online: number;
  digest: string;
  samples: Tube[];
  cached: boolean;
  job?: { state: string; bytes: number; code?: string; message?: string };
};
export type Edit = {
  displayName?: string;
  id: string;
  sample: string;
  rev: number;
  data: Record<string, string>;
  stamp: number;
  owner: string;
};
export type Drive = "google" | "onedrive" | "nextcloud";
export type Space = {
  used:number; quota:number; folders:string[]; legacy:boolean;
  providers:Record<Drive,{enabled:boolean; linked:boolean; server?:string}>;
};
export type Library = {
  space?:Space;
  files: Entry[];
  edits: Edit[];
  saved: Revision[];
  progress?: Progress[];
  server_compute?: boolean;
  owner: string;
  mode: string;
  connected: boolean;
  connecting: boolean;
  scan: { time: number; running: boolean; message: string };
};

export async function api(path: string, body?: unknown, signal?: AbortSignal) {
  const raw = body instanceof Blob;
  const res = await spaceFetch(
    "/api/" + path,
    body === undefined
      ? {signal}
      : {
          method: "POST",
          signal,
          headers: {
            "X-FlowForge": "1",
            ...(!raw ? { "Content-Type": "application/json" } : {}),
          },
          body: raw ? body : JSON.stringify(body),
        },
  ).catch(error => {
    if (signal?.aborted || !(path === "library" || path.startsWith("prepare/") || path.startsWith("sample/"))) throw error;
    throw Error(document.documentElement.lang.startsWith("zh") ?
      "实验库连接中断，请检查网络后重试。" : "Library connection lost. Check your network and retry.");
  });
  if (!res.ok) {
    const problem = await res.json().catch(()=>null);
    const reason = problem?.error;
    const zh = document.documentElement.lang.startsWith("zh");
    if (res.status === 412 && problem?.code === "client_version")
      throw Error(zh ? "请在新标签页打开 CytoGlint，如有未保存内容请保留本页。" :
        "Open CytoGlint in a new tab. Keep this tab open if you have unsaved changes.");
    if (res.status === 503 && problem?.code === "maintenance")
      throw Error(zh ? "CytoGlint 正在维护，请保留本页，稍后重试。" :
        "CytoGlint is under maintenance. Keep this tab open and try again later.");
    if (res.status===403 && path.endsWith("/setup")) throw Error(zh?"请核对 CytoGlint 管理员密码":"Check your CytoGlint administrator password");
    if (res.status === 409 && reason === "integrity_failed") throw Error(preparationError(reason,zh));
    if (path.startsWith("prepare/") || path.startsWith("sample/")) {
      if (res.status === 404) throw Error(libraryLabel("记录或源文件已更新，请刷新列表。"));
      if (res.status >= 500 && res.status !== 507)
        throw Error(zh ? "服务器暂时无法读取样本，请重试或联系管理员。" :
          "Server could not read the sample. Retry or contact an administrator.");
    }
    if (reason === "progress_conflict") throw Error(zh?"另一个窗口已更改此进度，请手动另存版本。":"Autosave changed in another tab. Save a version to keep your edits.");
    if (reason === "quota") throw Error(zh?"个人空间配额不足":"Personal storage quota exceeded");
    if (reason === "duplicate") throw Error(zh?"已存在同名文件或文件夹":"This name is already in use");
    if (reason === "nonempty") throw Error(zh?"只能删除空文件夹":"Only empty folders can be deleted");
    if (reason === "linked") throw Error(zh?"已有保存版本或自动保存引用了此文件":"This file is used by a saved version or autosave");
    if (res.status === 502 && (path.startsWith("cloud/") || path.startsWith("space/import/")))
      throw Error(zh?"无法读取云盘，请检查授权或重新连接":"Could not read drive. Check access or reconnect.");
    throw new Error(
      (
        {
          401: libraryLabel("登录已过期，请在新标签页重新登录，再重试。"),
          409: libraryLabel("记录或源文件已更新，请刷新列表。"),
          413: libraryLabel("单个样本超过浏览器容量。"),
          422: libraryLabel("该采集无法安全解码，请核对通道与仪器信息。"),
          507: libraryLabel("服务器剩余空间不足。"),
        } as Record<number, string>
      )[res.status] || libraryLabel("请求失败 · ") + res.status,
    );
  }
  return res;
}
export async function libraryListing(signal?: AbortSignal): Promise<Library> {
  const response = await api("library", undefined, signal);
  const library:Library=await response.json().catch(() => { throw Error(libraryLabel("实验库响应不完整，请刷新后重试。")); });
  if(spaceId && typeof indexedDB!=="undefined"){
    const local=await localListing().catch(()=>[]);
    library.progress=[...local,...library.progress??[]].sort((a,b)=>b.stamp-a.stamp);
  }
  return library;
}
export async function sha(b: Blob) {
  const hash = await crypto.subtle.digest("SHA-256", await b.arrayBuffer());
  return Array.from(new Uint8Array(hash), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}
export async function saveVersion(name: string, sources: Source[], presentation?:import("./project-presentation").Presentation,proofs?:readonly import("./project-signatures").ProjectProof[]) {
  const data = await writeProject(presentation,proofs);
  const blob = await new Response(
    new Blob([data]).stream().pipeThrough(new CompressionStream("gzip")),
  ).blob();
  const { id } = await (await api("uploads", {})).json();
  try {
    const block = 4 * 1024 * 1024;
    for (let i = 0; i < blob.size; i += block)
      await api("uploads/" + id + "/" + i, blob.slice(i, i + block));
    await api("finish/" + id, {
      name,
      sources: sources.map(({ id, sample, sha }) => ({ id, sample, sha })),
      size: blob.size,
      sha: await sha(blob),
    });
  } catch(error) {
    if(spaceId) await api("uploads/"+id+"/cancel",{}).catch(()=>{});
    throw error;
  }
}
export async function restoreVersion(item: Revision) {
  return readProject(await versionText(item),true);
}
export async function versionText(item: Revision, signal?: AbortSignal) {
  const blob = await (await api("revision/" + item.id, undefined, signal)).blob();
  if ((await sha(blob)) !== item.sha) throw Error(libraryLabel("版本校验失败"));
  return new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).text();
}
export async function readTube(
  file: Pick<Entry,"size"|"id">,
  sample: Tube,
  job: Transfer,
  snapshotSha?: string,
) {
  if (sample.id === "fcs" && (!snapshotSha || !/^[a-f0-9]{64}$/.test(snapshotSha)))
    throw Error(libraryLabel("记录或源文件已更新，请刷新列表。"));
  const params = new URLSearchParams();
  if (sample.id !== "fcs" && typeof DecompressionStream !== "undefined") params.set("wire","planes1");
  if (snapshotSha) params.set("sha",snapshotSha);
  const wire = "?" + params.toString();
  const res = await api("sample/" + file.id + "/" + sample.id + wire, undefined, job.cancel.signal);
  const length =
    sample.id === "fcs" ? file.size : Number(res.headers.get("X-Sample-Bytes"));
  const bytes = await receiveSample(res, length, 4 * (sample.channels?.length ?? 0), state => {
    job.state = state;
    job.notify?.(state);
  }, sample.id === "fcs" ? snapshotSha : undefined, job.cancel.signal).catch(error => {
    if (job.cancel.signal.aborted) throw error;
    if (sample.id !== "fcs") {
      if (error instanceof Error && error.message === "Incomplete sample transfer")
        throw Error(libraryLabel("样本传输不完整，请重新打开。"), { cause: error });
      throw error;
    }
    throw Error(document.documentElement.lang.startsWith("zh")
      ? "FCS 传输校验失败，请检查网络，刷新实验库后重新打开样本。"
      : "FCS transfer failed verification. Check your connection, refresh Library and reopen the sample.");
  });
  job.cancel.signal.throwIfAborted();
  return bytes;
}
export async function openTube(file: Entry, sample: Tube, job: Transfer, independent = false) {
  const bytes = await readTube(file, sample, job, file.digest);
  const name = file.path.split("/").at(-1) || file.path;
  const label = sample.id === "fcs"
    ? name : (sample.name || name) + " · SD " + sample.id + " · " + name;
  // Switching records in a raw NCF must not inherit a matrix from another
  // record that has already been edited in this tab.
  try {
    if (independent) return await importSelectedFiles([new File([bytes], label)], true, false);
    return await loadBytes(label, bytes);
  } catch (error) {
    if (sample.id !== "fcs" || job.cancel.signal.aborted) throw error;
    // The engine can include arbitrary source metadata in its diagnostics.
    throw Error(document.documentElement.lang.startsWith("zh")
      ? "已校验传输，但无法导入 FCS 事件。请检查浏览器内存或重新导出单样本 FCS。"
      : "Transfer verified, but FCS events could not be imported. Check browser memory or re-export a single-sample FCS.");
  }
}

// Older server snapshots may lack a dye in their FCS channel label. Only
// project labels when the source digest, acquisition and full axis order agree.
// Leave archived JSON, detector names and model inputs untouched.
export function linkedSources(r: Revision, lib: Library) {
  return r.sources.map((source) => {
    if (!source.sha || source.sample === "fcs") return source;
    const file = lib.files.find(
      (f) =>
        f.id === source.id && f.digest === source.sha && f.path === source.path,
    );
    const displayTube = file?.samples.find(
      (s) => s.id === source.sample && s.name === source.name,
    );
    return { ...source, displayTube };
  });
}
export function withLinkedLabels(view: Workspace | null, sources: Source[]) {
  if (!view || !sources.some((s) => s.displayTube)) return view;
  return {
    ...view,
    samples: view.samples.map((s) => {
      const matches = sources.filter(
        (src) =>
          src.displayTube &&
          s.name ===
            src.name +
              " · SD " +
              src.sample +
              " · " +
              src.path?.split("/").at(-1),
      );
      if (
        matches.length !== 1 ||
        view.samples.filter((other) => other.name === s.name).length !== 1
      )
        return s;
      const tube = matches[0].displayTube!;
      if (
        tube.channels?.length !== s.channels.length ||
        !s.channels.every((c, i) => c.name === tube.channels?.[i])
      )
        return s;
      return {
        ...s,
        channels: s.channels.map((c, i) => {
          const label = tube.labels?.[i];
          return label && (!c.label || c.label === c.name)
            ? { ...c, label }
            : c;
        }),
      };
    }),
  };
}
