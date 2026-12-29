import type { Progress } from "./sample-stream";
import type { Tube } from "./library";
import { validPlate, wells96 } from "./plate-view.ts";

// The hosted NCF reader verifies a single 8 × 12 plate. An inventory alone
// has no physical coordinates, even if its sample names look like wells.
type OpeningRecord = { row: Tube; analysis?: { well: string; spec: { plate?: string; well?: string } } };
export function openingLayout(records: readonly OpeningRecord[]) {
  const rows = records.map(({row}) => row);
  const plate = records[0]?.analysis?.spec?.plate;
  if (typeof plate !== "string" || !validPlate(plate)) return { rows };
  const wells = new Map<string, number>();
  for (const [index, {analysis}] of records.entries()) {
    if (!analysis || analysis.spec?.plate !== plate || !wells96.includes(analysis.well) ||
        wells.has(analysis.well) || (analysis.spec.well !== undefined && analysis.spec.well !== analysis.well))
      return { rows };
    wells.set(analysis.well, index);
  }
  return { rows, plate, wells };
}

export type SampleBatch = {
  // A record counts after its worker has accepted it, never on byte receipt.
  prepared: number;
  total: number;
  staged: boolean;
  layout?: ReturnType<typeof openingLayout>;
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
