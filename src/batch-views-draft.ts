import type { BatchSource, Label } from "./batch-data";
import type { TableSettings } from "./batch-settings";
import { followsTableScope, localViews, nextName } from "./batch-views.ts";
import { changeViews } from "./batch-views-tree.ts";
import { sourceLayout } from "./project-views.ts";

// Initial metadata, the complete roster, highlights and temporary searches
// are provided by the window. Only applied row / column edits create a view.
// Inspect the final configuration so deleting the last added column or
// restoring all rows is equivalent to never having made the change.
export function configuredTable(s: TableSettings) {
  return !!(s.fields?.length || s.formulas?.length || s.copies?.length || s.ranks?.length ||
    s.removed?.length || s.autoAdd === false || s.series);
}

export function tableOrigin(source: BatchSource, scope?: string) {
  return JSON.stringify([source.id, source.saved, scope, sourceLayout(source)]);
}

type TableBinding = {
  session: object;
  id: string;
  saved: boolean;
  scope?: string;
  layout: string[];
  schema: string[];
  window: number;
  draft: number;
};

// Only extend an open table along the same ordered prefix as saved views.
// Replacing, reordering or removing a sample must invalidate the old window,
// even on undo to the exact roster that originally opened it.
export function tableBinding(
  source: BatchSource, session: object, scope?: string, previous?: TableBinding,
): TableBinding {
  const entries = sourceLayout(source);
  const layout = entries.map(entry => JSON.stringify(entry));
  const schema = source.samples.map((s, i) =>
    JSON.stringify([s.id, entries[i][4], s.populations.map(g => [g.id, g.name])]));
  const length = previous?.layout.length ?? 0;
  const sameSource = previous?.session === session && previous.id === source.id && previous.saved === source.saved;
  const same = sameSource && previous.scope === scope && length === layout.length;
  const sameSchema = sameSource && previous.schema.every((item, i) => item === schema[i]);
  const sameLayout = sameSource && previous.layout.every((item, i) => item === layout[i]);
  const appended = sameLayout && sameSchema && !source.saved && source.id === "workspace" &&
    length > 0 && length < layout.length && new Set(source.samples.map(s => s.id)).size === layout.length &&
    followsTableScope(scope, { scope:previous.scope, length });
  return {
    session, scope, id:source.id, saved:source.saved, layout, schema,
    window: (previous?.window ?? 0) + Number(!appended && !(same && sameSchema)),
    draft: (previous?.draft ?? 0) + Number(!appended && !(same && sameLayout)),
  };
}

export async function appendDraft(
  source: BatchSource,
  session: object,
  scope: string | undefined,
  settings: TableSettings,
  proposed: string,
  l: Label,
  current: () => boolean,
) {
  if (!configuredTable(settings)) return;
  // Resolve the next available name at commit time, not at window creation.
  // In particular, never update a namesake created while a draft was docked.
  const storage = await localViews(source, "table", session, scope, l);
  const name = proposed.trim() || nextName(storage.views, l("Statistics table", "统计表"));
  const { next, selected } = changeViews(storage.views, { kind: "create", settings }, name, l);
  if (!selected) return;
  storage.validate(selected);
  await storage.commit(next, current);
  return selected;
}
