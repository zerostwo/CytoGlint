import { useState } from "react";

// Local IDs restart in each acquisition. Resolve the visible map synchronously
// during render so even the first paint of a newly selected well is isolated.
export function useStyleMap<T>(well?: string) {
  type Values = Map<string, T>;
  const [byWell, set] = useState(() => new Map<string | undefined, Values>());
  const [empty] = useState(() => new Map<string, T>());
  return {
    values: byWell.get(well) ?? empty,
    update: (edit: (old: Values) => Values) =>
      set((old) => new Map(old).set(well, edit(old.get(well) ?? empty))),
    // Can run before the well switch is committed, so always use the explicit
    // destination. Undefined targets a standalone project.
    restore: (target: string | undefined, next: Values) =>
      set((old) => {
        const copy = new Map(old);
        if (next.size) copy.set(target, next);
        else copy.delete(target);
        return copy;
      }),
    reset: () => set(new Map()),
  };
}
