import { plateNames, tableData, type BatchSource, type Label } from "./batch-data.ts";
import { newTableColumns } from "./new-table-columns.ts";
import { validAliases } from "./batch-extras.ts";
import { columnPrefs, metadataColumn } from "./batch-grid.ts";
import { tableDefaults, type TableDefaults } from "./table-defaults.ts";
import { heatDefault } from "./batch-heat.ts";
import { defaults } from "./heat-map.ts";
import type { BatchSettings } from "./batch-settings.ts";
import { newViewId, validName, type View } from "./batch-views.ts";

export function initialViewSettings(
  type: BatchSettings["type"],
  source: BatchSource,
  l: Label,
  preferences?: { session: object; configured?: TableDefaults },
): BatchSettings {
  if (type === "heat") {
    const plate = plateNames(source.samples)[0];
    if (!plate) throw Error(l("Assign plate and well positions first.", "请先设置孔板与孔位。"));
    return {
      type,
      plate,
      layout: heatDefault(source.samples, plate),
      splitWells: true,
      stats: [{ ...defaults, metric: "events", gate: "" }],
      index: 0,
      labels: false,
      values: false,
      actual: false,
    };
  }
  // A named tree view is saved before it opens. Resolve the same metadata
  // defaults as a new sample table once, without changing any existing view.
  const { columns: schema } = tableData({ source, l }, "samples", "count");
  const columns = newTableColumns(schema, source, "samples");
  const session = preferences && columnPrefs(preferences.session, source, "samples").value;
  const metadata = session ?? tableDefaults(columns, source.saved, preferences?.configured);
  const available = new Set(columns.map(c => c.id));
  const aliases = metadata.aliases.filter(a => available.has(a.id));
  const visible = new Set(metadata.visible);
  const shown = columns.filter(c => metadataColumn(c.id) ? visible.has(c.id) : !c.hidden).map(c => c.id);
  return {
    type,
    mode: "samples",
    metric: "count",
    shown: shown.length ? shown : ["events"],
    ...(aliases.length && validAliases(aliases, columns) ? { aliases } : {}),
    plate: "",
    query: "",
    gate: "",
    only: false,
    excluded: [],
    ...(!source.saved ? { autoAdd: true } : {}),
  };
}

export type ViewMutation =
  | { kind: "rename" | "delete"; view: View }
  | { kind: "create" | "duplicate" | "import"; settings: BatchSettings };

// A display name can be reused after deletion. Never retarget a pending
// operation or a report to an unrelated object that inherited its name.
export function changeViews(views: View[], change: ViewMutation, rawName: string, l: Label) {
  const index = "view" in change ? views.indexOf(change.view) : -1;
  if ("view" in change && index === -1) throw Error(l("Select this view again.", "请重新选择该视图。"));
  const next = views.slice();
  if (change.kind === "delete") {
    next.splice(index, 1);
    return { next, selected: undefined };
  }
  const name = rawName.trim().normalize("NFC");
  if (!validName(name, views, index))
    throw Error(l("Use a unique name of 1–64 characters.", "名称须唯一，限 1–64 个字符。"));
  const selected =
    "view" in change ? { ...change.view, name } : { name, uid: newViewId(), settings: change.settings };
  if (index === -1) next.push(selected);
  else next[index] = selected;
  return { next, selected };
}
