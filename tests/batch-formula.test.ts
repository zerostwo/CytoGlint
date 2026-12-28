import assert from "node:assert/strict";
import test from "node:test";
import {
  compileExpression, compileFormulas, expressionLimit, FormulaExpressionError,
  formulaEditPlan, formulaText, reference, type Formula,
} from "../src/batch-formula.ts";

const source = { id: "events", name: "Total" };
const formula = (id: number, expression: string, format: Formula["format"] = "number"): Formula => ({
  id: "formula" + id, name: "Field " + id, expression, format, grouping: format === "number", decimals: 3,
});
const columns = [
  formula(1, "[events] / 7"), formula(2, "[formula1] * 3"),
  formula(3, "[events] + 1"), formula(4, "[formula2] - 4"),
  formula(5, "[events] / 1000", "percent"), formula(6, "[formula5] / 3"), formula(7, "[events]", "text"),
];

test("an existing column can use a later independent calculation chain without rounding intermediates", () => {
  const before = structuredClone(columns);
  const plan = formulaEditPlan(columns, "formula1", [source]);
  assert.deepEqual(plan.available, [columns[2], columns[4], columns[5]]);
  assert.deepEqual(plan.dependents, [columns[1], columns[3]]);
  const ordered = plan.order(formula(1, "[formula6] + 8"));
  assert.deepEqual(ordered.map((c) => c.name), [5, 6, 1, 2, 3, 4, 7].map((n) => "Field " + n));
  const cells: Record<string, number | null> = { events: 4600 };
  compileFormulas(ordered, [source]).forEach((read, i) => { cells[ordered[i].id] = read(cells); });
  assert.equal(formulaText(cells.formula1, columns[0]), "161.333");
  assert.equal(cells.formula4, ((4600 / 1000 * 100) / 3 + 8) * 3 - 4);
  assert.deepEqual(columns, before);
  assert.deepEqual(plan.order(columns[0]), columns);
});

test("self, direct, indirect cycles and changing a numeric prerequisite into text are blocked", () => {
  const plan = formulaEditPlan(columns, "formula1", [source]);
  for (const n of [1, 2, 4])
    assert.throws(() => plan.order(formula(1, "[formula" + n + "]")), /Circular/);
  assert.throws(() => plan.order(formula(1, "[events]", "text")), /numeric/);
  assert.throws(() => compileFormulas(plan.order(formula(1, "[formula7]")), [source]), /unavailable/);
  // Serialized settings still require the original dependency-first format.
  assert.throws(() => compileFormulas([formula(1, "[formula2]"), columns[1]], [source]), /unavailable/);
});

test("use parsed references instead of matching a formula-like substring in a gate label", () => {
  const gate = { id: "gate:[formula1]\\P1", name: "Bracket" };
  const values = [columns[0], formula(2, reference(gate.id))];
  const plan = formulaEditPlan(values, "formula1", [source, gate]);
  assert.deepEqual(plan.dependents, []);
  assert.deepEqual(plan.available, [values[1]]);
  const ordered = plan.order(formula(1, "[formula2]"));
  assert.deepEqual(ordered.map((f) => f.id), ["formula2", "formula1"]);
  assert.doesNotThrow(() => compileFormulas(ordered, [source, gate]));
});

test("a single heat-map expression can be repaired when its old gate no longer exists", () => {
  const old = [formula(1, "[gate:removed]")];
  const plan = formulaEditPlan(old, "formula1", [source]);
  const restored = plan.order(formula(1, "[events] / 5"));
  assert.equal(compileFormulas(restored, [source], (en) => en, true)[0]({ events: 50 }), 10);
  assert.deepEqual(formulaEditPlan([], "formula1", [source]).order(columns[0]), [columns[0]]);
});

function checkRange(
  value: string, start: number, selected: string, run: () => unknown, message?: RegExp,
) {
  assert.throws(run, (e: unknown) => {
    assert(e instanceof FormulaExpressionError);
    assert.equal(e.expression, value);
    assert.equal(e.start, start);
    assert.equal(e.end, start + selected.length);
    assert.equal(value.slice(e.start, e.end), selected);
    if (message) assert.match(e.message, message);
    return true;
  });
}

test("the parser locates an operator, incomplete input, bad escape, empty reference or overflow", () => {
  const ids = new Set(["events"]);
  const prefix = "[events] +\n";
  for (const [suffix, bad] of [
    ["* 2", "*"], ["", ""], ["[]", "[]"], ["[unclosed", "[unclosed"],
    ["1e999", "1e999"], ["🧪", "🧪"], ["[a\\]b\\\\c]", "[a\\]b\\\\c]"],
  ]) {
    const value = prefix + suffix;
    checkRange(value, prefix.length, bad, () => compileExpression(value, ids));
  }
  const escape = "[events\\x]";
  checkRange(escape, 7, "\\", () => compileExpression(escape, ids), /character 8/);
  const unclosed = "([events] + 9  ";
  checkRange(unclosed, unclosed.length, "", () => compileExpression(unclosed, ids));
});

test("display positions count Unicode code points and selection uses textarea offsets", () => {
  const value = "[🧪] × 💥";
  checkRange(value, 7, "💥", () => compileExpression(value, new Set(["🧪"]), (_en, zh) => zh), /第 7 个字符/);
});

test("a blocked reference is located at the parsed token after escaped names and other fields", () => {
  const gate = { id: "gate:[formula4]\\P1", name: "Bracket" };
  const plan = formulaEditPlan(columns, "formula1", [source, gate]);
  const prefix = reference(gate.id) + " + [events] + ";
  for (const id of ["formula1", "formula2", "formula4"]) {
    const value = prefix + reference(id) + " / 2";
    checkRange(value, prefix.length, reference(id), () => plan.order(formula(1, value)), /Circular/);
    const fixed = prefix + "[events] / 2";
    assert.doesNotThrow(() => compileFormulas(plan.order(formula(1, fixed)), [source, gate]));
  }
});

test("non-numeric columns are locatable but a missing statistic has no invalid character", () => {
  const value = "[events] - [formula7]";
  checkRange(value, 11, "[formula7]", () => compileFormulas(
    [...columns, formula(8, value)], [source],
  ), /unavailable/);
  assert.throws(() => compileExpression("2+3", new Set()), (e: unknown) =>
    e instanceof Error && !(e instanceof FormulaExpressionError) && /Insert a statistic/.test(e.message));
});

test("the 512-unit expression and complexity bounds remain enforced", () => {
  const ids = new Set(["events"]);
  const full = "[events]".padEnd(expressionLimit);
  assert.equal(compileExpression(full, ids)({ events: 15 }), 15);
  assert.throws(() => compileExpression(full + " ", ids));
  assert.throws(() => compileExpression(null as unknown as string, ids));
  const deep = "(".repeat(26) + "[events]" + ")".repeat(26);
  checkRange(deep, 25, "(", () => compileExpression(deep, ids), /complex/);
});
