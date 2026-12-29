import type { Gate } from "./types";

type Population = Pick<Gate, "id" | "name" | "parent_id" | "available" | "count">;

// Keep the engine's order. Search names and ancestor names, but apply by ID.
export function populationChoices(
  gates: Population[], blocked: ReadonlySet<string>, events: number,
  all: string, ungated: string, query: string,
) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const index = new Map(gates.map(g => [g.id, g]));
  const rows = [null, ...gates].map(g => {
    const name = g ? g.name || g.id : all;
    const path = [name];
    const visited = new Set([g?.id]);
    let next = g?.parent_id;
    while (next && !visited.has(next)) {
      visited.add(next);
      const parent = index.get(next);
      if (!parent) break;
      path.push(parent.name || parent.id);
      next = parent.parent_id;
    }
    const trail = path.reverse().join(" › ");
    const id = g?.id ?? null;
    const reason = g && blocked.has(g.id) ? "cycle" : g?.available === false ? "unavailable" : "";
    return { id, name, trail, depth: path.length - 1, count: g ? g.count : events, reason };
  });
  const duplicates = new Set<string>(), labels = new Set<string>();
  for (const r of rows) {
    if (labels.has(r.trail)) duplicates.add(r.trail);
    labels.add(r.trail);
  }
  return rows.map(row => {
    const suffix = duplicates.has(row.trail) ? " · " + (row.id ?? ungated) : "";
    const detail = row.trail + suffix;
    return { ...row, detail, label: row.name + suffix };
  }).filter(row => {
    const text = (row.id ? row.detail : row.detail + " " + ungated).toLocaleLowerCase();
    return terms.every(t => text.includes(t));
  });
}
