export interface QcReasonReport {
  events: number;
  reason_ranges: [number, number, number][];
}

// Ranges are half-open original acquisition ordinals, independent of plot sampling.
export function qcReasonAt(report: QcReasonReport, ordinal: number): number {
  if (!Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= report.events) {
    throw new Error('QC event index is outside the original sample');
  }
  let lo = 0, hi = report.reason_ranges.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const [start, end, reason] = report.reason_ranges[mid];
    if (ordinal < start) hi = mid;
    else if (ordinal >= end) lo = mid + 1;
    else return reason;
  }
  return 0;
}

export function qcCsvParts(report: QcReasonReport): string[] {
  if (!Number.isSafeInteger(report.events) || report.events < 0) throw new Error('Invalid QC event count');
  let previousEnd = 0;
  for (const [start, end, reason] of report.reason_ranges) {
    if (![start, end, reason].every(Number.isSafeInteger) || start < previousEnd || start < 0 || end <= start || end > report.events || reason < 1 || reason > 15) {
      throw new Error('Invalid QC reason ranges');
    }
    previousEnd = end;
  }
  const parts = ['event_index_0based,qc_mask,qc_reason,nonfinite,detector_upper_range,signal_window,time_rate\r\n'];
  let rangeIndex = 0;
  let rows: string[] = [];
  for (let event = 0; event < report.events; event++) {
    while (rangeIndex < report.reason_ranges.length && event >= report.reason_ranges[rangeIndex][1]) rangeIndex++;
    const range = report.reason_ranges[rangeIndex];
    const reason = range && event >= range[0] ? range[2] : 0;
    rows.push(`${event},${reason === 0 ? 1 : 0},${reason},${reason & 1},${(reason >> 1) & 1},${(reason >> 2) & 1},${(reason >> 3) & 1}\r\n`);
    // Avoid retaining millions of separate per-row strings for large samples.
    if (rows.length === 4096) { parts.push(rows.join('')); rows = []; }
  }
  if (rows.length) parts.push(rows.join(''));
  return parts;
}
