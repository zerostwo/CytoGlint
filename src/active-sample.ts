import type { SampleDetail } from "./sample-details";

export interface AcquisitionSummary {
  volume?: number;
  seconds?: number;
  rate?: number;
  interval?: string;
  merged?: boolean;
  conflictingTotal?: boolean;
}

// Times in FCS 3.0 use sixtieths after a colon. FCS 3.1 uses decimal
// fractions. Count ticks rather than subtracting two large floats.
function clock(raw: string | undefined) {
  const m = raw?.match(/^(\d\d):(\d\d):(\d\d)(?:\.(\d{1,3})|:(\d\d))?$/);
  if (!m || +m[1] > 23 || +m[2] > 59 || +m[3] > 59 || +m[5] >= 60) return;
  const fraction = m[5] ? +m[5] * 50 : Number((m[4] ?? "").padEnd(3, "0")) * 3;
  return {
    ticks: ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 3000 + fraction,
    kind: m[5] ? "ticks" : m[4] ? "decimal" : undefined,
  };
}

// Read the engine's bounded original metadata. Never substitute edited
// keywords, a dilution setting, a plot preview count or a Time-axis span.
export function acquisitionSummary(events: number, record: SampleDetail): AcquisitionSummary {
  if (record.merge_sources?.length) return { merged: true };
  const entries = Object.entries(record.keywords);
  function read(key: string) {
    const matches = entries.filter(([k]) => k.trim().toUpperCase() === key);
    if (matches.length === 1) return matches[0][1].trim();
  }
  const value: AcquisitionSummary = {};
  const nl = read("$VOL");
  if (nl && /^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(nl)) {
    const volume = Number(nl) / 1000;
    if (Number.isFinite(volume) && volume > 0) value.volume = volume;
  }
  const start = read("$BTIM"), stop = read("$ETIM");
  const a = clock(start), b = clock(stop);
  // Only the run date is available here, so do not assume midnight rollover.
  if (a && b && b.ticks > a.ticks && (!a.kind || !b.kind || a.kind === b.kind)) {
    value.seconds = (b.ticks - a.ticks) / 3000;
    value.interval = start + " – " + stop;
    const total = read("$TOT");
    if (total && /^\+?\d+$/.test(total) && Number.isSafeInteger(events) && events >= 0 && +total === events)
      value.rate = events / value.seconds;
    else value.conflictingTotal = true;
  }
  return value;
}
