import { useCallback, useMemo, useRef, useState } from "react";
import type { Workspace } from "./types";
import { wellSession, cachedWells, analyzePopulation } from "./bridge";
import { archiveFits, restoreFits, inFitSession, newFitLink, type FitEntry } from "./fit-archive";
import { acceptedFit, fitKey } from "./fit-save";
import { reviewFit, type FitInput, type FitResult, type StoredFit } from "./fit-record";

export function useFits(workspace: Workspace | null | undefined, well?: string) {
  // A cached NCF acquisition can reuse the same internal sample and gate IDs as
  // another well. Only restore its fits for that exact, still-open engine.
  const session = well ? wellSession(well) : undefined;
  const [all, setAll] = useState<FitEntry[]>([]);
  const [selected, select] = useState<string | null>(null);
  const [initial, setInitial] = useState<FitInput>();
  const [error, fail] = useState("");
  const current = useRef(new Map<string, string>());
  const serial = useRef(0);
  const revision = useRef(0);
  const nextId = () => String(++serial.current);
  const records = useMemo(() => {
    const samples = new Map(workspace?.samples.map((s) => [s.id, s]));
    return all
      .filter((e) => inFitSession(e, session, well) && samples.has(e.input.sample_id))
      .map((e) => reviewFit(e, samples.get(e.input.sample_id)));
  }, [all, session, well, workspace]);
  const begin = (row?: StoredFit) => {
    current.current = new Map();
    if (row) current.current.set(fitKey(row.input), row.id);
    setInitial(row?.input);
    fail("");
    select(null);
  };
  const restore = async (raw: unknown, target: Workspace, targetWell?: string, accepted?: (rows: StoredFit[]) => void) => {
    const key = ++revision.current;
    const targetSession = targetWell ? wellSession(targetWell) : undefined;
    const active = () =>
      key === revision.current &&
      (!targetWell || (!!targetSession && targetSession === wellSession(targetWell)));
    begin();
    // Reopening a replacement project must not leave old values in any consumer while it recalculates.
    setAll((previous) => previous.filter((e) => !inFitSession(e, targetSession, targetWell)));
    const { records: restored, failed } = await restoreFits(raw, target, analyzePopulation, active);
    if (!active()) return failed + restored.length;
    for (const row of restored) serial.current = Math.max(serial.current, Number(row.id));
    setAll((previous) => [
      ...previous,
      ...restored.map((row) => ({ ...row, session: targetSession, well: targetWell })),
    ]);
    accepted?.(restored);
    return failed;
  };
  const update = useCallback(
    (row: StoredFit) => {
      const linkId = row.linkId ?? newFitLink();
      setAll((previous) => {
        const i = previous.findIndex((e) => inFitSession(e, session, well) && e.id === row.id);
        const entry = { ...row, session, well, linkId: previous[i]?.linkId ?? linkId };
        if (i < 0) return [...previous, entry];
        return previous.map((e, index) => (i === index ? entry : e));
      });
    },
    [session, well],
  );
  // Preview requests stay local to the editor. Return the accepted record
  // synchronously so placement uses this exact fit, even on the first click.
  const record = (input: FitInput, result: FitResult) => {
    const key = fitKey(input);
    const id = current.current.get(key);
    const previous = id ? records.find((row) => row.id === id) : undefined;
    try {
      const entry = acceptedFit(workspace?.samples.find((s) => s.id === input.sample_id), input, result, previous, nextId);
      update(entry);
      current.current.delete(key);
      current.current.set(key, entry.id);
      fail("");
      return entry;
    } catch (e) {
      fail(String(e));
      return undefined;
    }
  };
  const forgetClosed = () => {
    revision.current++;
    const live = new Set(cachedWells().map(wellSession));
    setAll((previous) => previous.filter((e) => e.session && live.has(e.session)));
    begin();
  };
  const rename = (id: string, name: string) =>
    setAll((previous) =>
      previous.map((e) => (inFitSession(e, session, well) && e.id === id ? { ...e, name } : e)),
    );
  const duplicate = (id: string) => {
    const newId = nextId(),
      linkId = newFitLink();
    setAll((previous) => {
      const from = previous.find((e) => inFitSession(e, session, well) && e.id === id);
      return from
        ? [
            ...previous,
            {
              ...from,
              id: newId,
              groupId: linkId,
              linkId,
              name: from.name.slice(0, 54) + " (" + newId + ")",
            },
          ]
        : previous;
    });
    select(newId);
  };
  const remove = (id: string) =>
    setAll((previous) => previous.filter((e) => !inFitSession(e, session, well) || e.id !== id));
  const show = () => select(Array.from(current.current.values()).at(-1) ?? "");
  return {
    initial,
    begin,
    record,
    records,
    archive: () => archiveFits(records),
    restore,
    selected,
    select,
    show,
    duplicate,
    rename,
    remove,
    nextId,
    update,
    error,
    forgetClosed,
    reset: () => {
      revision.current++;
      setAll([]);
      begin();
    },
  };
}
export type FitStore = ReturnType<typeof useFits>;
