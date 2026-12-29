import type { Gate, Sample } from "./types";

// Keep the engine's percentage, including draft values and unavailable data.
// Never treat a missing parent as the all-events population.
export function scopeSummary(
  sample: Pick<Sample, "events" | "gates">,
  gate: Gate | undefined,
  zh: boolean,
  format: (n: number | null | undefined, available: boolean | undefined, precision: number, suffix?: string) => string,
) {
  const total = (zh ? "全部事件 " : "All events ") + format(sample.events, true, 0);
  if (!gate) return { count: total, fraction: "", total: "" };
  const count = (gate.name || gate.id) + " · " + format(gate.count, gate.available, 0);
  const rate = format(gate.percent_parent, gate.available, 2, "%");
  if (gate.parent_id == null) return {
    count, fraction: zh ? "占全部 " + rate : rate + " of all", total
  };
  const parent = sample.gates.find(g => g.id === gate.parent_id);
  const name = parent ? parent.name || parent.id : (zh ? "未知" : "Unknown");
  const denominator = format(parent?.count, !!parent && parent.available !== false, 0);
  const label = name + " (" + denominator + ")";
  return { count, fraction: zh ? "占父群 " + label + " 的 " + rate : rate + " of parent " + label, total };
}
