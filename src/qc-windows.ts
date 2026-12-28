import type { QcReasonReport } from "./smart-qc-export";

export type WindowSummary = {
  start: number;
  end: number;
  channels: {channel:number; flagged:boolean; quantiles?: [number,number,number]}[];
  rate: number | null;
  rate_flag: boolean;
};

export type WindowMetric = "flags" | "rate" | number;

// Both lists use original, zero-based, half-open event ranges. A single
// reason run can cross many windows. A combined mask still counts only once.
export function summarizeWindows(windows: WindowSummary[], ranges?: QcReasonReport["reason_ranges"]) {
  let cursor = 0;
  return windows.map((w, index) => {
    let flagged = 0, bits = 0, first: number | undefined;
    if (ranges) {
      while (cursor < ranges.length && ranges[cursor][1] <= w.start) cursor++;
      for (let j = cursor; j < ranges.length && ranges[j][0] < w.end; ++j) {
        const [start, end, reason] = ranges[j];
        const a = Math.max(w.start, start), b = Math.min(w.end, end);
        if (a < b && reason) {
          first ??= a;
          flagged += b - a;
          bits |= reason;
        }
      }
    }
    const unstable = w.rate_flag || w.channels.some(c => c.flagged);
    return {window:w, index, unstable, first, bits, flagged:ranges ? flagged : undefined,
      marked:unstable || flagged > 0};
  });
}

export function windowAt(windows: WindowSummary[], ordinal: number) {
  if (!Number.isFinite(ordinal)) return -1;
  let lo = 0, hi = windows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (windows[mid].end <= ordinal) lo = mid + 1;
    else hi = mid;
  }
  return lo < windows.length && windows[lo].start <= ordinal ? lo : -1;
}

export function windowSeries(rows: ReturnType<typeof summarizeWindows>, metric: WindowMetric, events:number) {
  const extent = (at:number) => Math.round(100000 * at / events) / 100;
  let max = -Infinity, min = Infinity;
  const values = rows.map(({window:w,unstable}) => {
    if (metric === "flags") return {signal:unstable};
    if (metric === "rate") return {value:w.rate, signal:w.rate_flag};
    const channel = w.channels.find(c=>c.channel === metric);
    return {value:channel?.quantiles?.[1], signal:channel?.flagged};
  });
  for (const {value} of values) if (value!=null && Number.isFinite(value)) {
    max = Math.max(max,value);
    min = Math.min(min,value);
  }
  // A constant trace stays at the midline. Missing rates break the trace.
  const paths = ["","",""];
  let trace = "", connected = false;
  function glyph(i:number) {
    const {window:w, marked} = rows[i];
    const {value,signal} = values[i];
    const x = extent(w.start), end = extent(w.end);
    const state = signal ? 2 : marked ? 1 : 0;
    const top = metric === "flags" ? [15,9,1][state] : 34;
    const y = value == null || !Number.isFinite(value) ? null :
      max === min ? 16 : Math.round(300-280*(value-min)/(max-min))/10;
    return {x,end,state,top,y};
  }
  for(let i=0;i<rows.length;i++) {
    const {x,end,state,top,y} = glyph(i);
    paths[state] += "M"+x+" "+top+"H"+end+"V40H"+x+"Z";
    if(y == null) {connected=false;continue;}
    trace += (connected ? "V"+y : "M"+x+" "+y)+"H"+end;
    connected = true;
  }
  return {paths,trace,values,glyph,min,max};
}
