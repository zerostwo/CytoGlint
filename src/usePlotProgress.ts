import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

// The worker lock disables controls across the workspace. Only controls that
// were enabled before this edit should keep their normal appearance. Existing
// disabled choices, hidden buttons and non-studio surfaces stay untouched.
export function usePlotProgress(grid: RefObject<HTMLElement | null>) {
  const [pending, update] = useState<{id: string; controls: HTMLElement[]}>();
  // Pointer moves for the same preview must not rescan the workbench.
  const owner = useRef<string | undefined>(undefined);
  const set = useCallback((id?: string) => {
    if (owner.current === id) return;
    owner.current = id;
    if (id === undefined) return update(undefined);
    const root = grid.current?.closest(".ff-studio");
    const controls = Array.from(root?.querySelectorAll<HTMLElement>(
      "button:enabled,input:enabled,select:enabled",
    ) ?? []).filter(node => getComputedStyle(node).opacity === "1");
    update({ id, controls });
  }, [grid]);

  useLayoutEffect(() => {
    if (!pending) return;
    const changed = pending.controls.filter(node => node.matches(":disabled"));
    for (const node of changed) node.setAttribute("data-plot-wait", "");
    return () => {
      for (const node of changed) node.removeAttribute("data-plot-wait");
    };
  }, [pending]);

  return [pending?.id, set] as const;
}
