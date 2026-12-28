import { isLogicalGate, type Gate, type LogicalExpression } from "./types.ts";

export function logicalOperands(gate: Gate): string[] {
  return isLogicalGate(gate)
    ? [gate.logic.left_id, gate.logic.right_id].filter((id): id is string => !!id)
    : [];
}

// References via an operand and references via a parent can both form cycles.
export function availableLogicalOperands(gates: Gate[], editingId?: string): Gate[] {
  if (!editingId) return gates;
  const children = new Map<string, string[]>();
  for (const gate of gates) {
    for (const id of [gate.parent_id, ...logicalOperands(gate)]) {
      if (!id) continue;
      const linked = children.get(id);
      if (linked) linked.push(gate.id);
      else children.set(id, [gate.id]);
    }
  }
  const excluded = new Set([editingId]);
  for (const id of excluded)
    for (const child of children.get(id) ?? []) excluded.add(child);
  return gates.filter(g => !excluded.has(g.id));
}

export function otherOperand(gates: Gate[], right: string, left?: string | null) {
  return left && left !== right && gates.some(g => g.id === left)
    ? left : gates.find(g => g.id !== right)?.id ?? "";
}

// The engine limits gate names to 32 UTF-16 units. Keep both brackets and
// the operator visible, and never split a surrogate pair at the boundary.
function shorten(text: string, limit: number) {
  if (text.length <= limit) return text;
  let result = "";
  for (const c of text) {
    if (result.length + c.length >= limit) break;
    result += c;
  }
  return result + "…";
}

export function logicalName(
  op: LogicalExpression["op"], left: string, right: string, taken: ReadonlySet<string>,
) {
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? "" : " " + i;
    if (op === "not") {
      const name = "NOT [" + shorten(right, 26 - suffix.length) + "]" + suffix;
      if (!taken.has(name)) return name;
    } else {
      const separator = "] " + op.toUpperCase() + " [";
      const space = 32 - separator.length - 2 - suffix.length;
      const a = Math.min(left.length, Math.max(Math.floor(space / 2), space - right.length));
      const name = "[" + shorten(left, a) + separator + shorten(right, space - a) + "]" + suffix;
      if (!taken.has(name)) return name;
    }
  }
}

// Match the engine's strict ancestor rule. A gate itself is never its own
// ancestor, even when it is also the direct parent of the other operand.
export function logicalParent(gates: Gate[], op: LogicalExpression["op"], left: string, right: string) {
  const parents = new Map(gates.map(g => [g.id, g.parent_id]));
  const ancestors = (id: string) => {
    const result = new Set<string>();
    let next = parents.get(id);
    while (next && !result.has(next)) {
      result.add(next);
      next = parents.get(next);
    }
    return result;
  };
  if (op === "not") return parents.get(right) ?? null;
  const common = ancestors(right);
  for (const id of ancestors(left)) if (common.has(id)) return id;
  return null;
}
