import { formatAxisTick } from "./axis-ticks.ts";
import type { Cell, Label } from "./batch-data";

export interface Formula {
  id: string;
  name: string;
  expression: string;
  format: "number" | "percent" | "text";
  decimals: number;
  grouping: boolean;
}
export interface NumericInput {
  id: string;
  name: string;
}
export const formulaLimit = 32;
export const expressionLimit = 512;

// Use the same UTF-16 offsets as a textarea. At end of input the error is
// an insertion point. A stray supplementary character takes two units.
export class FormulaExpressionError extends Error {
  readonly expression: string;
  readonly start: number;
  readonly end: number;
  constructor(message: string, expression: string, start: number, end?: number) {
    super(message);
    this.expression = expression;
    this.start = start;
    this.end = end ?? Math.min(expression.length, start + ((expression.codePointAt(start) ?? 0) > 0xffff ? 2 : 1));
  }
}

export const reference = (id: string) => "[" + id.replaceAll("\\", "\\\\").replaceAll("]", "\\]") + "]";
const english: Label = (en) => en;
type Read = (cells: Record<string, Cell>) => number | null;

// The grammar consists solely of numeric literals, bracketed column IDs, signs,
// parentheses and four arithmetic operators. No evaluation of JavaScript or arbitrary names.
export function compileExpression(
  source: string, ids: ReadonlySet<string>, l: Label = english, blocked?: ReadonlySet<string>,
) {
  let pos = 0,
    parts = 0;
  const refs = new Set<string>();
  if (typeof source !== "string" || source.length > expressionLimit)
    throw Error(l("Invalid expression.", "表达式无效。"));
  const fail = (start = pos, end?: number, message?: string) => new FormulaExpressionError(
    message ?? (l("Check the expression at character ", "请检查表达式，第 ") +
      (Array.from(source.slice(0, start)).length + 1) + l("", " 个字符")),
    source, start, end,
  );
  function take() {
    while (pos < source.length && /\s/.test(source[pos])) pos++;
    return source[pos];
  }
  function primary(depth: number): Read {
    const c = take();
    if (depth > 24 || ++parts > 128)
      throw fail(pos, undefined, l("Expression is too complex.", "表达式过于复杂。"));
    if (c === "(") {
      pos++;
      const body = sum(depth + 1);
      if (take() !== ")") throw fail();
      pos++;
      return body;
    }
    if (c === "+" || c === "-" || c === "−") {
      pos++;
      const child = primary(depth + 1);
      return (row) => {
        const v = child(row);
        return v == null ? null : c === "+" ? v : -v;
      };
    }
    if (c === "[") {
      const start = pos++;
      let key = "";
      while (pos < source.length && source[pos] !== "]") {
        if (source[pos] === "\\") {
          pos++;
          if (source[pos] !== "]" && source[pos] !== "\\") throw fail(pos - 1, pos);
        }
        key += source[pos++];
      }
      if (source[pos] !== "]" || !key) throw fail(start, Math.min(pos + 1, source.length));
      pos++;
      if (!ids.has(key))
        throw fail(start, pos, l("Unknown or unavailable numeric column ", "未知或不可用的数值列 ") + reference(key));
      if (blocked?.has(key))
        throw fail(start, pos, l("Circular reference. Choose an independent column.", "循环引用，请选择独立的列。"));
      refs.add(key);
      return (row) => {
        const value = Object.hasOwn(row, key) ? row[key] : null;
        return typeof value === "number" && Number.isFinite(value) ? value : null;
      };
    }
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i.exec(source.slice(pos));
    if (!number) throw fail();
    if (!Number.isFinite(Number(number[0]))) throw fail(pos, pos + number[0].length);
    const value = Number(number[0]);
    pos += number[0].length;
    return () => value;
  }
  function binary(left: Read, right: Read, op: string): Read {
    return (row) => {
      const a = left(row),
        b = right(row);
      if (a == null || b == null || (op === "/" && b === 0)) return null;
      const n = op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : a / b;
      return Number.isFinite(n) ? n : null;
    };
  }
  function product(depth: number): Read {
    let read = primary(depth);
    while (["*", "/", "×", "÷"].includes(take())) {
      const op = source[pos++];
      read = binary(read, primary(depth), op === "×" ? "*" : op === "÷" ? "/" : op);
    }
    return read;
  }
  function sum(depth: number): Read {
    let read = product(depth);
    while (["+", "-", "−"].includes(take())) {
      const op = source[pos++];
      read = binary(read, product(depth), op === "+" ? "+" : "-");
    }
    return read;
  }
  if (take() === "=") pos++;
  const read = sum(0);
  if (take() != null) throw fail();
  if (!refs.size) throw Error(l("Insert a statistic.", "请插入统计列。"));
  // Preserve parsed column IDs, including escaped brackets, for derived-cell provenance.
  return Object.assign(read, { refs });
}

export const formulaTitle = (f: Formula) => f.name + (f.format === "percent" ? " (%)" : "");
export function compileFormulas(
  formulas: readonly Formula[],
  inputs: NumericInput[],
  l: Label = english,
  heat = false,
) {
  const invalid = Error(l("Invalid formula settings.", "公式配置无效。"));
  if (!Array.isArray(formulas) || formulas.length > (heat ? 1 : formulaLimit)) throw invalid;
  const allowed = new Set(inputs.map((c) => c.id));
  const names = new Set<string>();
  const used = new Set<string>();
  return formulas.map((f: Formula) => {
    if (
      !f ||
      typeof f.id !== "string" ||
      !/^formula[1-9]\d{0,3}$/.test(f.id) ||
      used.has(f.id) ||
      typeof f.name !== "string" ||
      !f.name.trim() ||
      f.name.length > 64 ||
      /[\x00-\x1F]/.test(f.name) ||
      !["number", "percent", "text"].includes(f.format) ||
      (heat && f.format === "text") ||
      !Number.isInteger(f.decimals) ||
      f.decimals < 0 ||
      f.decimals > 8 ||
      typeof f.grouping !== "boolean" ||
      (f.grouping && f.format !== "number")
    )
      throw invalid;
    if (names.has(f.name.trim().toLowerCase()))
      throw Error(l("Choose a unique column name.", "请使用不重复的列名。"));
    const read = compileExpression(f.expression, allowed, l);
    // Referencing only earlier numeric columns makes cycles impossible and
    // preserves column identity when the user reorders or renames a header.
    used.add(f.id);
    names.add(f.name.trim().toLowerCase());
    if (f.format !== "text") allowed.add(f.id);
    const evaluate = (cells: Record<string, Cell>) => {
      const result = read(cells);
      if (result === null) return null;
      const value = f.format === "percent" ? result * 100 : result;
      return Number.isFinite(value) ? value : null;
    };
    return Object.assign(evaluate, { refs: read.refs });
  });
}

// Saved tables store calculations in dependency order. Editing an earlier
// formula may introduce a later prerequisite without moving any headers.
export function formulaEditPlan(
  formulas: readonly Formula[],
  id: string,
  inputs: NumericInput[],
  l: Label = english,
) {
  const index = formulas.findIndex((f) => f.id === id);
  const ids = new Set([...inputs, ...formulas].map((c) => c.id));
  ids.add(id);
  const blocked = new Set([id]);
  // Only later expressions can depend on the existing column. Its old
  // expression may itself need repair, e.g. a heat map lost a gate.
  const later = index < 0 ? [] : formulas.slice(index + 1);
  const dependencies = later.map((f) => {
    const { refs } = compileExpression(f.expression, ids, l);
    if ([...refs].some((key) => blocked.has(key))) blocked.add(f.id);
    return refs;
  });
  const dependents = formulas.filter((f) => f.id !== id && blocked.has(f.id));
  const available = formulas.filter((f) => f.format !== "text" && !blocked.has(f.id));
  function order(draft: Formula) {
    const { refs } = compileExpression(draft.expression, ids, l, blocked);
    if (dependents.length && draft.format === "text")
      throw Error(l("Other formulas require this numeric column.", "其他公式需要此列为数值。"));
    if (index < 0) return [...formulas, draft];
    // Walk backwards through the existing valid order to collect just the
    // prerequisites that now have to run before the edited calculation.
    const needed = new Set(refs);
    for (let i = later.length - 1; i >= 0; i--) {
      if (needed.has(later[i].id)) for (const key of dependencies[i]) needed.add(key);
    }
    return [
      ...formulas.slice(0, index),
      ...later.filter((f) => needed.has(f.id)),
      draft,
      ...later.filter((f) => !needed.has(f.id)),
    ];
  }
  return { available, dependents, order };
}

const formats = new Map<string, Intl.NumberFormat>();
export function formulaText(value: number | null, f: Formula) {
  if (value == null || !Number.isFinite(value)) return "—";
  // Text has no decimal-place control. Preserve a nonzero result that its
  // compact six-place display would otherwise replace with 0 or -0.
  if (f.format === "text" && value !== 0 && Math.abs(value) < 0.0000005)
    return formatAxisTick(value, 6);
  const key = f.format + f.decimals + f.grouping;
  let fmt = formats.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat("en-US", {
      useGrouping: f.grouping,
      minimumFractionDigits: f.format === "text" ? 0 : f.decimals,
      maximumFractionDigits: f.format === "text" ? 6 : f.decimals,
    });
    formats.set(key, fmt);
  }
  return fmt.format(value) + (f.format === "percent" ? "%" : "");
}
