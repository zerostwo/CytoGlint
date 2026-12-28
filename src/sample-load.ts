import type { Progress } from "./sample-stream";

export type SampleBatch = {
  // A record counts after its worker has accepted it, never on byte receipt.
  prepared: number;
  total: number;
  staged: boolean;
};

export function sampleLoad(p: Progress, batch?: SampleBatch, server = false, cancelling = false) {
  const stage = cancelling ? "cancelling"
    : batch && batch.prepared === batch.total ? "finishing"
    : server ? "computing"
    : p.parsing ? "parsing"
    : !(p.size > 0) ? "preparing"
    : p.received === p.size ? "awaiting-end" : "transferring";
  // An NCF file's compressed size is not the sum of its decoded sample sizes.
  // Never combine the two units or restart a batch meter on the next sample.
  return {
    stage,
    value: batch ? batch.prepared : stage === "transferring" ? p.received : undefined,
    max: batch ? batch.total : stage === "transferring" ? p.size : 1,
    percent: !batch && stage === "transferring" ? Math.floor(p.received * 100 / p.size) : undefined,
    canCancel: !p.parsing || !!batch?.staged,
  } as const;
}
