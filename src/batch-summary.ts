import type { Cell, Label } from "./batch-data";

export function describe(values: Cell[]) {
  const sorted = values
    .filter((x): x is number => typeof x === "number" && Number.isFinite(x))
    .sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return [0, null, null, null, null, null];
  const max = sorted[n - 1],
    min = sorted[0],
    scale = Math.max(Math.abs(min), Math.abs(max)) || 1;
  // Normalize before summing or squaring so extreme but finite values are usable.
  let sum = 0,
    correction = 0;
  for (const x of sorted) {
    const value = x / scale,
      next = sum + value;
    correction += Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum;
    sum = next;
  }
  const mean = (sum + correction) / n;
  const squares = sorted.reduce((total, v) => total + (v / scale - mean) ** 2, 0);
  const sd = Math.sqrt(squares / (n - 1)) * scale;
  const i = Math.floor(n / 2);
  const middleSum = sorted[i - 1] + sorted[i];
  const median =
    n % 2 ? sorted[i] : Number.isFinite(middleSum) ? middleSum / 2 : sorted[i - 1] / 2 + sorted[i] / 2;
  return [n, mean * scale, median, Number.isFinite(sd) ? sd : null, min, max];
}

export function summaryRows(
  selected: { cells: Record<string, Cell> }[],
  columns: { id: string; digits?: number; formula?: { format: string } }[],
  l: Label,
) {
  if (!selected.length) return [];
  const values = columns.map((c) =>
    c.digits != null || (c.formula && c.formula.format !== "text")
      ? describe(selected.map((r) => r.cells[c.id]))
      : null,
  );
  if (!values.some(Boolean)) return [];
  return [
    l("Valid N", "有效 N"),
    l("Mean", "均值"),
    l("Median", "中位数"),
    l("SD (n−1)", "标准差 (n−1)"),
    l("Min", "最小值"),
    l("Max", "最大值"),
  ].map((title, i) => ({ title, cells: values.map((v) => v?.[i] ?? null) }));
}
