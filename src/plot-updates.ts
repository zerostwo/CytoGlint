import type { PlotData, Workspace } from "./types";

// Only the engine may reuse a drawing. Decode on the receiving side of the
// worker boundary so unchanged point arrays are neither transferred nor redrawn.
export function plotUpdates() {
  let previous = new Map<string, PlotData>();
  return (view: Workspace, accept = true) => {
    const next = new Map<string, PlotData>();
    for (const item of view.plot_views) {
      if ("reuse_plot" in item.data) {
        const old = previous.get(item.id);
        if (!old || old.sample_id !== item.sample_id)
          throw Error("Missing previous plot data");
        const flags = "membership" in item.data ? item.data.membership : undefined;
        if (flags === undefined) {
          item.data = old;
        } else {
          if (typeof flags !== "string" || flags.length !== old.points.length || /[^01]/.test(flags))
            throw Error("Invalid plot membership update");
          // Preserve immutable snapshots held by previews, React and exports.
          let changed = false;
          const points = old.points.map((point, i): [number, number, boolean] => {
            const member = flags[i] === "1";
            if (member === point[2]) return point;
            changed = true;
            return [point[0], point[1], member];
          });
          item.data = changed ? { ...old, points } : old;
        }
      }
      next.set(item.id, item.data);
    }
    if (view.active_plot_id && view.plot && "reuse_plot" in view.plot) {
      const active = next.get(view.active_plot_id);
      if (!active || active.sample_id !== view.active_id)
        throw Error("Missing active plot data");
      view.plot = active;
    }
    // Drafts always resolve against the last accepted view, including after Esc.
    if (accept) previous = next;
  };
}
