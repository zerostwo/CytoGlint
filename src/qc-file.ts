import type { InstrumentReport } from "./instrument-qc";

function calendar(raw: string) {
  const d = /^(\d{1,2})-([A-Z]{3})-(\d{4})$/i.exec(raw);
  const month =
    d && "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ").indexOf(d[2].toUpperCase()) + 1;
  const date = d && month ? [d[3], String(month).padStart(2, "0"), d[1].padStart(2, "0")].join("-") : raw;
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) return;
  const time = Date.parse(date + "T00:00:00Z");
  if (Number.isFinite(time) && new Date(time).toISOString().startsWith(date)) return date;
}

// Compare local clock fields only. A CSV report can omit seconds or give
// a test time different from acquisition. Never infer a persistent file link.
export function compareQcFile(
  report: Pick<InstrumentReport, "serial" | "tested" | "source"> & { dataFile?: string },
  file: string,
  keywords: Record<string, string>,
) {
  const value = (name: string) =>
    Object.entries(keywords)
      .find(([k]) => k.toUpperCase() === name)?.[1]
      .trim() ?? "";
  const serial = value("$CYTSN"),
    raw = value("$DATE"),
    time = value("$BTIM");
  const date = calendar(raw);
  const clock = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:[.:]\d+)?$/.test(time) ? time.slice(0, 8) : undefined;
  const [day, hour] = report.tested.split(" ");
  const base = (s: string) => s.split(/[\\/]/).pop() ?? "";
  const source = report.dataFile || report.source;
  const expected = /\.fcs$/i.test(source) ? base(source) : "";
  const original = base(value("$FIL"));
  const different = !!(
    (expected && (expected !== file || (original && original !== expected))) ||
    (serial && serial !== report.serial) ||
    (date && date !== day) ||
    (clock && hour && hour !== clock)
  );
  const state = different ? "different" : serial && date && clock && hour ? "same" : "unknown";
  return { state, serial, tested: [date ?? raw, time].filter(Boolean).join(" "), expected, original };
}
