import { test } from "node:test";
import assert from "node:assert/strict";
import { dependentNames, draftFields, newFormulaName, uniqueColumnName } from "../src/batch-column-draft.ts";
import { compileFormulas, reference, type Formula } from "../src/batch-formula.ts";
import { fieldId, type ChannelField } from "../src/batch-statistics.ts";

const source = { id: "events", name: "Total events" };
const make = (n: number, expression: string): Formula => ({
  id: "formula" + n, name: "F" + n, expression, format: "number", grouping: true, decimals: 2,
});
const field = (metric: ChannelField["metric"], gate = ""): ChannelField =>
  ({ metric, parameter: "Channel ]", gate });
const en = (text: string) => text;

test("preview reads only used channel fields, additional percentiles and HPCV", () => {
  const fields = [field("median"), field("p13", "[formula1]"), field("mean"), field("median", "g2")];
  const inputs = fields.map(f => ({ id: fieldId(f), name: f.metric }));
  const read = compileFormulas([
    make(1, reference(inputs[0].id) + " + " + reference(inputs[1].id)),
    make(2, "[formula1] / [hpcv] + " + reference(inputs[3].id))
  ], [...inputs, { id: "hpcv", name: "HPCV" }]);
  assert.deepEqual(draftFields(fields, read), {
    referenced: [fields[0], fields[1], fields[3]], requests: ["hpcv", "median", "p13"],
  });
  assert.deepEqual(draftFields(fields, []), { referenced: [], requests: [] });
});

test("deletion reports indirect dependents and dependent copies, using current titles", () => {
  const copied = { id: "copy1", of: "events", name: "Duplicate" };
  const chain = [make(1,"[copy1]"), make(2,"[formula1]+1"), make(3,"[formula2] / 2")];
  const names = (ids: string[]) => dependentNames(new Set(ids), chain,
    compileFormulas(chain, [source, copied]), [copied], [source, copied, ...chain]);
  assert.deepEqual(names(["events"]), ["Duplicate", "F1", "F2", "F3"]);
  assert.deepEqual(names(["formula1", "formula2"]), ["F3"]);
  assert.deepEqual(names(["copy1","formula1","formula2","formula3"]), []);
  const escaped = { id: "gate:[formula1]\\demo", name: "Alias" };
  const escapedFormula = [make(1, "[events]"), make(2, reference(escaped.id))];
  assert.deepEqual(dependentNames(new Set(["formula1"]), escapedFormula,
    compileFormulas(escapedFormula, [source, escaped]), [], [source, escaped]), []);
});

test("automatic names avoid hidden and formatted titles and editing permits its original name", () => {
  const columns = [{ id: "sample", name: "Formula 1" }, { id: "gate", name: "Formula 2 (%)" }];
  assert.equal(newFormulaName(columns, [], "percent", en), "Formula 3");
  assert.equal(newFormulaName(columns, [{ ...make(1, "[events]"), name: "公式 1" }], "number", (_en, zh) => zh), "公式 2");
  assert(!uniqueColumnName(" FORMULA 1 ", columns));
  assert(uniqueColumnName("formula 1", columns, "sample"));
  assert(uniqueColumnName("", columns));
});
