import { gateForRow } from "./gate-transfer.ts";
import { cdMarker, partitionLabel } from "./partition-gates.ts";
import { isGeometricGate, type Gate, type GeometricGate, type Sample } from "./types.ts";

// The engine derives member IDs and names independently. Previous names are
// ordered by Q1…Q4 / M1…M2 regardless of the order displayed in the manager.
export type PartitionRename = {
  sample_id: string;
  plot_id: string;
  channels: number[];
  markers: string[];
  previous: string[];
};

function conflict(sample: Sample, members: Gate[], names: string[], zh: boolean) {
  const key = (name: string) => name.trim().replaceAll("−", "-").toUpperCase();
  const targets = new Set(names.map(key));
  const other = sample.gates.find((gate) => !members.includes(gate) && targets.has(key(gate.name)));
  if (other) return (zh ? "门名称已存在" : "Gate name already in use") + " · " + other.name;
  if (members.some((g) => g.can_rename === false))
    return zh ? "标准对照门不能改名" : "Standard control gates cannot be renamed";
}

function planGroup(sample: Sample, gate: GeometricGate, x: string, y: string | undefined, zh: boolean) {
  // Reuse the exact partition checks used for copying, including half-open
  // limits, shared owner, parent, axes, tilted rays and channel availability.
  const copy = gateForRow(sample, gate);
  if (!copy?.partition || !gate.owner_plot_id) return;
  const quadrant = copy.partition.kind === "quadrant";
  if (quadrant && !y) return;
  const size = quadrant ? 4 : 2;
  const prefix = gate.id.slice(0, -1);
  const members: Gate[] = [];
  const names: string[] = [];
  for (let i = 1; i <= size; i++) {
    const peer = sample.gates.find((g) => g.id === prefix + i);
    if (!peer || !isGeometricGate(peer)) return;
    const name = partitionLabel(peer.shape, x, y);
    if (!name) return;
    members.push(peer);
    names.push(name);
  }
  const payload: PartitionRename = {
    sample_id: sample.id,
    plot_id: gate.owner_plot_id,
    channels: quadrant ? [gate.x, gate.y] : [gate.x],
    markers: quadrant && y ? [x, y] : [x],
    previous: members.map((g) => g.name),
  };
  const issue =
    conflict(sample, members, names, zh) ??
    (names.every((name, i) => name === payload.previous[i])
      ? zh
        ? "整组已按 CD 标记命名"
        : "These gates already have CD names"
      : undefined);
  return {
    label: (zh ? "整组按 CD 命名" : "Name group with CD") + " · " + size,
    title: issue ?? names.join(" · "),
    disabled: !!issue,
    payload,
  };
}

export function partitionNaming(
  sample: Sample,
  gate: GeometricGate,
  captions: Sample["channels"],
  zh: boolean,
) {
  const x = cdMarker(captions[gate.x]?.label);
  const y = cdMarker(captions[gate.y]?.label);
  const name = partitionLabel(gate.shape, x, y);
  if (!name || !x) return;
  return {
    name,
    issue: conflict(sample, [gate], [name], zh),
    group: planGroup(sample, gate, x, y, zh),
  };
}
