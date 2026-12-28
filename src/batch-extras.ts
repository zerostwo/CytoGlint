// IDs are stable across locale changes, sorting and JSON round trips.
// The four built-in percentiles always come from the normal channel summary.
export type RankId = `p${number}`;
export const rankId = (value: number) => ("p" + String(value).padStart(2, "0")) as RankId;
export const validRank = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
export function rankOf(id: unknown) {
  if (typeof id !== "string" || !id.startsWith("p")) return;
  const rank = Number(id.slice(1));
  if (validRank(rank) && rankId(rank) === id) return rank;
}
export const extraRank = (id: unknown) => {
  const rank = rankOf(id);
  return rank === undefined || [5, 25, 75, 95].includes(rank) ? undefined : rank;
};
export const rankLimit = 16;

export function requestOptions(metrics: readonly string[]) {
  const distinct = new Set<number>();
  for (const id of metrics) {
    const rank = extraRank(id);
    if (rank !== undefined) distinct.add(rank);
  }
  return { percentiles: Array.from(distinct).sort((a, b) => a - b), hpcv: metrics.includes("hpcv") };
}
export type RequestOptions = ReturnType<typeof requestOptions>;

export interface Alias {
  id: string;
  name: string;
}
export function validAliases(
  aliases: unknown,
  columns: readonly { id: string; name: string }[],
): aliases is Alias[] {
  if (!Array.isArray(aliases) || aliases.length > columns.length) return false;
  const ids = new Set(columns.map((c) => c.id));
  const seen = new Set<string>();
  const names = new Map(columns.map((c) => [c.id, c.name.toLowerCase()]));
  for (const a of aliases) {
    if (
      !a ||
      !ids.has(a.id) ||
      seen.has(a.id) ||
      typeof a.name !== "string" ||
      !a.name.trim() ||
      a.name.length > 64 ||
      /[\x00-\x1F]/.test(a.name)
    )
      return false;
    seen.add(a.id);
    names.set(a.id, a.name.trim().toLowerCase());
  }
  const values = [...names.values()];
  return aliases.every((a) => values.indexOf(names.get(a.id)!) === values.lastIndexOf(names.get(a.id)!));
}
