import type { Gate, PlotState, Sample, Workspace } from "./types";
import { isLogicalGate } from "./types.ts";

type Kind = "plot" | "gate" | "logical" | "quality";
export type LeafSelection = { kind: Kind; keys: string[]; anchor: string; session?: object };
export type Leaf = { sample: Sample; plot: PlotState; gate?: undefined } |
  { sample: Sample; gate: Gate; plot?: undefined };
export type LeafRow = { sample?: Sample; plot?: PlotState; gate?: Gate };

export function leafKind({plot,gate}: LeafRow): Kind | undefined {
  return plot ? "plot" : gate ? isLogicalGate(gate) ? "logical" : "quality" in gate ? "quality" : "gate" : undefined;
}
export function leafKey({sample,plot,gate}: LeafRow) {
  return JSON.stringify([sample?.id, plot?.id ?? gate?.id]);
}

// Re-resolve every pair against the live workspace. If a row moved, disappeared,
// or became a different kind of gate, never apply a subset of the old selection.
export function resolveLeaves(w: Workspace, selected?: LeafSelection, session?: object) {
  const resolved = new Map<string,Leaf>();
  if (!selected || selected.session !== session) return resolved;
  const wanted = new Set(selected.keys);
  if (wanted.size !== selected.keys.length || !wanted.has(selected.anchor)) return resolved;
  for (const sample of w.samples) {
    const add = (item: Leaf) => {
      const key = leafKey(item);
      if (!wanted.has(key) || leafKind(item) !== selected.kind) return;
      if (resolved.has(key)) return false;
      resolved.set(key,item);
    };
    if (selected.kind === "plot") {
      for (const plot of sample.plots) if (add({ sample, plot }) === false) return new Map<string,Leaf>();
    } else {
      for (const gate of sample.gates) if (add({ sample, gate }) === false) return new Map<string,Leaf>();
    }
  }
  return resolved.size === wanted.size ? resolved : new Map<string,Leaf>();
}
