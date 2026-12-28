import { buildPack, inspectPack, restorePack } from "./project-pack";
import type { PackJob } from "./pack-client";

self.onmessage = async (event: MessageEvent<PackJob>) => {
  try {
    const job = event.data;
    if (job.kind === "save") {
      const text = typeof job.data === "string" ? job.data : await job.data.text();
      self.postMessage({ result: await buildPack(text, job.originals, job.base, job.files) });
    } else {
      const rev = await inspectPack(job.file, job.end);
      if (rev.hash !== job.hash) throw Error("Project index changed");
      self.postMessage({ result: await restorePack(job.file, rev) });
    }
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : String(e) });
  }
};
