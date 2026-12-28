export type GainRequest = {
  sample_id: string;
  channel: number;
  gains: number[];
  domain?: [number,number];
  gate_id: string | null;
};
type Summary = {
  count: number;
  valid_count: number;
  mean: number | null;
  median: number | null;
  sd: number | null;
  min: number | null;
  max: number | null;
};
export type GainPreview = {
  channel: number;
  gain: number;
  domain: [number, number];
  before: Summary;
  after: Summary;
  reference: number[];
  adjusted: number[];
};

// A multiplicative adjustment keeps zero fixed. Snap the peak to the pointer
// in linear data coordinates, disallowing a crossing of zero.
export function gainFromDrag(original: number, start: number, end: number) {
  const factor = original * (end / start);
  return start && Number.isFinite(factor) && factor > 0 ? factor : undefined;
}
