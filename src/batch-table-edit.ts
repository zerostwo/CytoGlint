import { compileFormulas, reference, type Formula } from "./batch-formula.ts";
import { validAliases, type Alias } from "./batch-extras.ts";
import { fieldInputs, fieldId, type ChannelField } from "./batch-statistics.ts";
import { nextField } from "./batch-grid.ts";
import type { Column, Label } from "./batch-data";

// Column IDs encode the measurement. Resolve all replacements together, so an
// edit to several columns cannot cascade or invalidate existing formulas.
export function tableFieldEdit(
  fields: ChannelField[],
  selected: ChannelField[],
  changes: ChannelField[],
  original: Column[],
  aliases: Alias[],
  formulas: Formula[],
  saved: boolean,
  l: Label,
  name?: string,
) {
  const used = new Set(fields.filter((f) => !selected.includes(f)).map(fieldId));
  const map = new Map<string, string>();
  const updated = fields.map((f) => {
    const i = selected.indexOf(f);
    if (i < 0) return f;
    const next = nextField(changes[i], used);
    map.set(fieldId(f), fieldId(next));
    return next;
  });
  const replace = (id: string) => map.get(id) ?? id;
  const columns = [...original.filter((c) => !c.id.startsWith("stat:")), ...fieldInputs(updated, saved, l)];
  const names = aliases.map((a) => ({ ...a, id: replace(a.id) }));
  if (name !== undefined && selected.length === 1) {
    const id = replace(fieldId(selected[0]));
    const i = names.findIndex((a) => a.id === id);
    if (i !== -1) names.splice(i, 1);
    if (name.trim() && name.trim() !== columns.find((c) => c.id === id)?.name)
      names.push({ id, name: name.trim() });
  }
  if (!validAliases(names, columns)) throw Error(l("Choose a unique column name.", "请使用不重复的列名。"));
  // Remap complete escaped references in one pass. A gate name can itself
  // contain brackets and backslashes. Validate the new expressions atomically.
  const refs = new Map([...map].map(([a, b]) => [reference(a), reference(b)]));
  const calculations = formulas.map((f) => ({
    ...f,
    expression: f.expression.replace(/\[(?:\\.|[^\\\]])+\]/g, (token) => refs.get(token) ?? token),
  }));
  compileFormulas(
    calculations,
    columns.filter((c) => c.digits != null),
    l,
  );
  return { replace, updated, names, calculations };
}
