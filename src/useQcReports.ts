import type { InstrumentReport } from "./instrument-qc";
import { useState } from "react";
import { restoreQcHistory, type QcEntry } from "./qc-history";

// These bindings are intentionally outside report metadata and all project
// serializers. The same reading array survives a note edit, but a re-import
// after removal has a new identity even with the same serial and date.
export type InstrumentLink =
  | { kind: "fcs"; file: File }
  | { kind: "ncf"; name: string; sd: string; tube?: string; path: string; url: string };
type LinkMap = Map<InstrumentReport["readings"], InstrumentLink>;
const empty: QcEntry[] = [];
type Session = { rows: QcEntry[]; previous?: QcEntry[]; next?: QcEntry[] };
export function useQcReports(well?: string) {
  const [all, update] = useState(() => new Map<string | undefined, Session>());
  const [open, setOpen] = useState(false);
  // Offline instrument records stay in memory, never in per-sample SmartQC
  // history, project JSON, templates or server-side saves.
  const [instruments, setRuns] = useState<InstrumentReport[]>([]);
  const [links, setLinks] = useState<LinkMap>(() => new Map());
  function setInstruments(next: InstrumentReport[]) {
    setRuns(next);
    setLinks((prev) => {
      const kept: LinkMap = new Map();
      for (const row of next) {
        const link = prev.get(row.readings);
        if (link) kept.set(row.readings, link);
      }
      return kept;
    });
  }
  function linkInstrument(row: InstrumentReport, link?: InstrumentLink) {
    setLinks((prev) => {
      const next = new Map(prev);
      if (link) next.set(row.readings, link);
      else next.delete(row.readings);
      return next;
    });
  }
  const [instrumentOpen, openInstrument] = useState(false);
  const show = (value: boolean) => {
    openInstrument(false);
    setOpen(value);
  };
  const session = all.get(well);
  const rows = session?.rows ?? empty;
  const put = (key: string | undefined, value: Session) =>
    update((current) => new Map(current).set(key, value));
  function restore(saved: unknown, key?: string) {
    try {
      put(key, { rows: restoreQcHistory(saved) });
      return 0;
    } catch {
      put(key, { rows: [] });
      return 1;
    }
  }
  return {
    rows,
    open,
    show,
    restore,
    instruments,
    setInstruments,
    instrumentLinks: links,
    linkInstrument,
    instrumentOpen,
    showInstrument: () => {
      openInstrument(true);
      setOpen(true);
    },
    previous: session?.previous,
    next: session?.next,
    reset: () => {
      update(new Map());
      setInstruments([]);
      show(false);
    },
    replace: (value: QcEntry[]) =>
      put(well, value === session?.previous ? { rows: value, next: rows } : { rows: value, previous: rows }),
  };
}
