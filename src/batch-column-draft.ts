import { formulaTitle, type Formula, type NumericInput } from "./batch-formula.ts";
import { fieldId, needsChannel, type ChannelField } from "./batch-statistics.ts";
import type { ColumnCopy, Label } from "./batch-data";

// Draft names must not invalidate saved aliases, including aliases of hidden
// metadata columns that cannot be used as numeric inputs.
export function uniqueColumnName(name: string, columns: NumericInput[], ownId?: string) {
  const text = name.trim().toLowerCase();
  return !text || columns.every(c => c.id === ownId || c.name.trim().toLowerCase() !== text);
}

export function newFormulaName(
  columns: NumericInput[], formulas: Formula[], format: Formula["format"], l: Label,
) {
  const used = new Set([...columns, ...formulas].map(c => c.name.trim().toLowerCase()));
  for (let n = 1; ; n++) {
    const name = l("Formula ", "公式 ") + n;
    if (!used.has(name.toLowerCase()) && !used.has((name + (format === "percent" ? " (%)" : "")).toLowerCase()))
      return name;
  }
}

// Use only the references read by the parser. A column or gate name can
// itself contain brackets. Inserting and then removing a field must not save it.
export function draftFields(fields: ChannelField[], reads: { refs: Set<string> }[]) {
  const used = new Set(reads.flatMap(read => [...read.refs]));
  const referenced = fields.filter(field => used.has(fieldId(field)));
  const requests = referenced.filter(f => needsChannel(f.metric) || f.metric === "stainIndex").map(f => f.metric);
  if (used.has("hpcv")) requests.push("hpcv");
  return { referenced, requests: [...new Set(requests)].sort() };
}

// Calculations are stored in dependency order. Include indirect references,
// even if the intermediate column is hidden or is also selected for deletion.
export function dependentNames(
  selected: Set<string>, formulas: Formula[], reads: { refs: Set<string> }[], copies: ColumnCopy[], columns: NumericInput[],
) {
  if (!selected.size) return [];
  const blocked = new Set(selected);
  const names: string[] = [];
  const add = (item: NumericInput) => {
    if (blocked.has(item.id)) return;
    blocked.add(item.id);
    names.push(columns.find(c => c.id === item.id)?.name ?? item.name);
  };
  for (const copy of copies) if (blocked.has(copy.of)) add({ id: copy.id, name: copy.id });
  reads.forEach(({ refs }, i) => {
    if ([...refs].some(id => blocked.has(id)))
      add({ id: formulas[i].id, name: formulaTitle(formulas[i]) });
  });
  return names;
}
