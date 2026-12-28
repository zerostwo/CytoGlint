import { annotationColumn } from "./annotation-fields.ts";
import { tableData, type BatchSource, type Label } from "./batch-data.ts";
import { requestOptions, rankLimit } from "./batch-extras.ts";
import type { TableSettings } from "./batch-settings";
import type { localViews } from "./batch-views";
import { linkedView, tableColumns, tableRequests, tableSelection } from "./report-tables.ts";
import { checkKey, emptyNote, maxKeys } from "./sample-annotations.ts";
import type { LocalNotes, StatisticBinding, Subject } from "./sample-details";
import type { Sample } from "./types";

type Catalog = {
  source: BatchSource;
  storage?: Pick<Awaited<ReturnType<typeof localViews>>, "views" | "validate">;
  read: (key: string) => Promise<BatchSource>;
};
type Statistic = StatisticBinding & { name: string; cells: Map<string, string> };
export type StatisticGroup = { uid: string; table: string; columns: Statistic[] };
export type Selection = { field: Statistic; alias: string };

function project(source: BatchSource, s: TableSettings, uid: string, table: string, l: Label) {
  const { columns, rows } = tableData(
    { source, l, fields: s.fields, copies: s.copies, ranks: s.ranks },
    s.mode,
    s.metric,
    s.formulas,
  );
  if (source.saved || new Set(rows.map((r) => r.sample.id)).size !== rows.length)
    throw Error("ambiguous-source");
  const byId = new Map(tableColumns(columns, s.aliases ?? [], s.copies ?? [], 2).map((c) => [c.id, c]));
  const visible = s.shown.map((id) => byId.get(id)!);
  if (visible.some((c) => !c)) throw Error("missing-column");
  const { selected } = tableSelection(rows, visible, { ...s, summary: false }, false, l);
  const group: StatisticGroup = { uid, table, columns: [] };
  for (const c of visible) {
    // Text fields (including working notes and all other keywords) are never inputs.
    const origin = s.copies?.find((copy) => copy.id === c.id)?.of ?? c.id;
    if (annotationColumn(origin) || c.id.length > 4096) continue;
    if (c.digits == null && (!c.formula || c.formula.format === "text")) continue;
    const cells = new Map<string, string>();
    for (const row of selected) {
      const value = row.cells[c.id];
      if (typeof value === "number" && Number.isFinite(value)) cells.set(row.sample.id, String(value));
    }
    group.columns.push({ uid, table, column: c.id, name: c.name, cells });
  }
  return group;
}

// Use the report registry's workspace-local cache. Count-only views require no
// channel reads. Never bind a legacy unnamed identity by display name or index.
export async function readStatisticGroups(catalog: Catalog, l: Label, wanted?: Set<string>) {
  const { storage, source } = catalog;
  if (source.saved || !storage) return { groups: [], failed: true };
  let failed = false;
  const views = storage.views.flatMap((view) => {
    const { uid, name, settings } = view;
    if (
      !uid ||
      (wanted && !wanted.has(uid)) ||
      settings.type !== "table" ||
      !["samples", "gates"].includes(settings.mode) ||
      linkedView(storage.views, uid) !== view
    )
      return [];
    try {
      const s = storage.validate(view);
      if (s.type !== "table" || (s.mode !== "samples" && s.mode !== "gates")) return [];
      return [{ uid, name, s, metrics: tableRequests(s) }];
    } catch {
      failed = true;
      return [];
    }
  });
  // One population pass supplies all compatible views, including different
  // percentiles or HPCV. Larger requests retain the engine's per-read limit.
  const combined = requestOptions(views.flatMap((v) => v.metrics));
  const shared =
    combined.percentiles.length <= rankLimit && views.some((v) => v.metrics.length)
      ? catalog.read(JSON.stringify(combined))
      : undefined;
  const groups = await Promise.all(
    views.map(async ({ uid, name, s, metrics }) => {
      try {
        const data = metrics.length
          ? await (shared ?? catalog.read(JSON.stringify(requestOptions(metrics))))
          : source;
        return project(data, s, uid, name, l);
      } catch {
        failed = true;
        return;
      }
    }),
  );
  const valid = groups.filter((g) => !!g);
  if (wanted && valid.length !== wanted.size) failed = true;
  return { groups: valid, failed };
}

export function statisticValues(samples: Pick<Sample, "id" | "annotations">[], groups: StatisticGroup[]) {
  const sources = new Map(groups.map((g) => [g.uid, new Map(g.columns.map((c) => [c.column, c.cells]))]));
  const values = new Map<string, Record<string, string>>();
  let failed = false;
  for (const { id, annotations } of samples) {
    const row: Record<string, string> = Object.create(null);
    for (const [key, ref] of Object.entries(annotations?.statistics ?? {})) {
      const cells = sources.get(ref.uid)?.get(ref.column);
      if (!cells) failed = true;
      const v = cells?.get(id);
      if (v !== undefined) row[key] = v;
    }
    if (Object.keys(row).length) values.set(id, row);
  }
  return { values, failed };
}

export class StatisticNameError extends Error {
  readonly field: Statistic;
  readonly keyword: string;
  readonly reason: "duplicate" | "existing" | "invalid";

  constructor(field: Statistic, keyword: string, reason: StatisticNameError["reason"]) {
    super("invalid-key");
    this.field = field;
    this.keyword = keyword;
    this.reason = reason;
  }
}

// All selected owners get the same references, even if some rows are currently
// filtered out. Values remain absent until their own sample has a verified cell.
export function addStatistics(draft: Map<string, LocalNotes>, subjects: Subject[], picks: Selection[]) {
  const existing = subjects.flatMap(({ sample, record }) => {
    const local = draft.get(sample.id);
    return [
      ...Object.keys(record.keywords),
      ...Object.keys(local?.keywords ?? {}),
      ...Object.keys(local?.statistics ?? {}),
    ];
  });
  const names = new Set(existing.map(k => k.toUpperCase()));
  const selected = new Set<string>();
  const additions: Record<string, StatisticBinding> = {};
  for (const { field, alias } of picks) {
    const raw = alias.trim() || field.name;
    const key = checkKey(raw, []);
    if (!key) throw new StatisticNameError(field, raw, "invalid");
    const normalized = key.toUpperCase();
    if (names.has(normalized)) throw new StatisticNameError(field, key, "existing");
    if (selected.has(normalized)) throw new StatisticNameError(field, key, "duplicate");
    selected.add(normalized);
    additions[key] = { uid: field.uid, column: field.column, table: field.table };
  }
  const next = new Map(draft);
  for (const { sample } of subjects) {
    const prev = draft.get(sample.id) ?? emptyNote();
    const statistics = { ...prev.statistics, ...additions };
    if (Object.keys(statistics).length + Object.keys(prev.keywords).length > maxKeys) throw Error("too-many");
    next.set(sample.id, { ...prev, statistics });
  }
  return next;
}

// A name can be bound to different table columns in different samples. Only
// selected samples that already own this exact binding name are eligible.
export function statisticOwners(draft: Map<string, LocalNotes>, subjects: Subject[], key: string) {
  return subjects.flatMap(({ sample }) => {
    const refs = draft.get(sample.id)?.statistics;
    return refs && Object.hasOwn(refs, key) ? [{ id: sample.id, ref: refs[key] }] : [];
  });
}

export function sameSource(a: StatisticBinding, b: StatisticBinding) {
  return a.uid === b.uid && a.column === b.column;
}

export function rebindStatistic(
  draft: Map<string, LocalNotes>,
  subjects: Subject[],
  key: string,
  field: Statistic,
  groups: StatisticGroup[],
) {
  // A saved view can be deleted and recreated while the picker is open.
  // Require the actual option from this catalog revision, not a matching label.
  const group = groups.find((g) => g.uid === field.uid);
  const owners = statisticOwners(draft, subjects, key);
  if (
    !group ||
    !group.columns.includes(field) ||
    group.table !== field.table ||
    !owners.some(({ id }) => field.cells.has(id)) ||
    checkKey(key, []) !== key
  )
    throw Error("unavailable");
  const next = new Map(draft);
  for (const { id, ref } of owners) {
    if (sameSource(ref, field)) continue;
    const prev = draft.get(id)!;
    next.set(id, {
      ...prev,
      statistics: {
        ...prev.statistics,
        [key]: { uid: field.uid, column: field.column, table: field.table },
      },
    });
  }
  return next;
}
