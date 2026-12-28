import type { Gate } from "./types";

// An explicit selection belongs to the current sample. Unlike a plot edit,
// a Gating-ML export can include rows from different plots or logic gates.
// Keep the whole selection on a member hit. A different gate targets itself.
export function gateTargets(
  gates: readonly Gate[],
  current: string | null | undefined,
  picked?: readonly string[],
  hit?: string,
): Gate[] {
  const ids = hit && !picked?.includes(hit) ? [hit] : picked ?? (current ? [current] : []);
  if (!ids.length) return [];
  const wanted = new Set(ids);
  if (wanted.size !== ids.length) return [];
  const targets: Gate[] = [];
  for (const gate of gates) {
    if (!wanted.has(gate.id)) continue;
    targets.push(gate);
  }
  if (targets.length !== ids.length || new Set(targets.map(g => g.id)).size !== ids.length) return [];
  return targets;
}
