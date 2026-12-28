import { createContext, useContext, useMemo, useState } from "react";
import { aliasValues, reconcileAliases, restoreAliases, type ChannelAliases } from "./channel-aliases";
import type { Sample, Workspace } from "./types";

const none: ChannelAliases = new Map();
export const AliasContext = createContext(none);
export const useChannelAliases = () => useContext(AliasContext);

// Only use these channels for drawing and captions. Detector matching, gate
// coordinates and the data sent to the analysis engine keep the original sample.
export function displayChannels(state: ChannelAliases, sample: Sample) {
  const values = aliasValues(state, sample);
  return values.size ? sample.channels.map((c, i) =>
    values.has(i) ? { ...c, label: values.get(i)! } : c) : sample.channels;
}
export function useDisplayChannels(sample: Sample) {
  const state = useChannelAliases();
  return useMemo(() => displayChannels(state, sample), [state, sample]);
}

type History = { current: ChannelAliases; previous?: ChannelAliases; next?: ChannelAliases };
type Sessions = Map<string | undefined, History>;
export function useAliasSessions(workspace: Workspace | null, well?: string) {
  const [sessions, update] = useState<Sessions>(() => new Map());
  const session = sessions.get(well);
  const current = useMemo(() => workspace && session
    ? reconcileAliases(workspace, session.current) : none, [workspace, session]);
  function install(key: string | undefined, entry: History) {
    update(old => new Map(old).set(key, entry));
  }
  function restore(owner: Workspace, raw: unknown, key?: string) {
    try {
      install(key, { current: restoreAliases(owner, raw) });
      return 0;
    } catch {
      install(key, { current: none });
      return 1;
    }
  }
  // A sample whose identity changed cannot be the target of undo/redo.
  const valid = (value?: ChannelAliases) => workspace && session?.current === current && value &&
    reconcileAliases(workspace, value) === value ? value : undefined;
  const previous = valid(session?.previous), next = valid(session?.next);
  return {
    current, previous, next, restore, reset: () => update(new Map()),
    commit: (value: ChannelAliases) => install(well, value === previous
      ? { current: value, next: current }
      : { current: value, previous: current }),
  };
}
