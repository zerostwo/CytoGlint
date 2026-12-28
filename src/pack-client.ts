import type { Original, buildPack } from "./project-pack";

type Save = {kind: "save"; data: string | Blob; originals: Original[]; base?: Blob; files?: Map<string,Blob>};
type Load = {kind: "open"; file: Blob; end: number; hash: string};
export type PackJob = Save | Load;

export function packJob(job: Save): ReturnType<typeof buildPack>;
export function packJob(job: Load): Promise<string>;
export function packJob(job: PackJob) {
  const worker = new Worker(new URL("./project-pack.worker.ts", import.meta.url), {type: "module"});
  return new Promise<string | Awaited<ReturnType<typeof buildPack>>>((resolve, reject) => {
    worker.onmessage = ({data}) => data.error ? reject(Error(data.error)) : resolve(data.result);
    worker.onerror = e => reject(Error(e.message || "Project worker failed"));
    worker.onmessageerror = () => reject(Error("Could not transfer project"));
    worker.postMessage(job);
  }).finally(() => worker.terminate());
}
