import test from "node:test";
import assert from "node:assert/strict";
import type { BatchSource, BatchSample } from "../src/batch-data.ts";
import { fieldId } from "../src/batch-statistics.ts";
import { loadSettings, saveSettings, type TableSettings } from "../src/batch-settings.ts";
import type { View } from "../src/batch-views.ts";
import type { Subject, LocalNotes } from "../src/sample-details.ts";
import {
  addStatistics,
  StatisticNameError,
  readStatisticGroups,
  rebindStatistic,
  statisticOwners,
  statisticValues,
} from "../src/statistic-keywords.ts";

const l = (en: string) => en;
const sample = (id: string, events: number, count: number | null, mean?: number): BatchSample => ({
  id,
  name: "Control",
  events,
  group: "A",
  plate: "",
  well: "",
  time: "",
  annotations: { note: "123", keywords: { X: "99" } },
  populations: [
    { id: "", name: "", parentId: null, count: events, reason: null, measurements: [] },
    {
      id: "g" + id,
      name: "P1",
      parentId: null,
      count,
      reason: count === null ? "missing" : null,
      measurements: [{ parameter: "A", plot: "", axis: "", mean }],
    },
  ],
});
const source: BatchSource = {
  id: "workspace",
  saved: false,
  samples: [sample("a", 27, 1, 9.8765432101), sample("b", 20, 0), sample("c", 30, null)],
};
const cfg: TableSettings = {
  type: "table",
  mode: "gates",
  shown: ["sample", "workingNote", "keyword:X", "gate:P1", "events"],
  query: "",
  plate: "",
  gate: "",
  metric: "count",
  excluded: [],
  only: false,
  sort: { id: "events", dir: -1 },
  aliases: [{ id: "gate:P1", name: "Cells" }],
};
const view = (uid: string, settings: Partial<TableSettings> = {}): View => ({
  name: "Table " + uid,
  uid,
  settings: { ...cfg, ...settings },
});
const catalog = (views: View[], data = source) => ({
  source: data,
  storage: { views, validate: (v: View) => v.settings },
  read: async (_key: string): Promise<BatchSource> => {
    throw Error("unexpected channel read");
  },
});
const subjects = source.samples.map((s) => ({
  sample: { id: s.id } as Subject["sample"],
  record: { sample_id: s.id, keywords: { SITE: "somewhere" } },
}));
const blank: LocalNotes = { note: "keep", keywords: { Operator: "Z" } };

test("only live, saved one-row sample statistics enter the chooser", async () => {
  const table = view("a");
  const { groups, failed } = await readStatisticGroups(
    catalog([
      table,
      { ...table, uid: undefined },
      view("rows", { mode: "rows" }),
      view("specimens", { mode: "specimens" }),
      view("channels", { mode: "channels" }),
      view("b", { mode: "samples", shown: ["events"] }),
    ]),
    l,
  );
  assert.equal(failed, false);
  assert.deepEqual(
    groups.map((g) => g.table),
    ["Table a", "Table b"],
  );
  assert.deepEqual(
    groups[0].columns.map((c) => c.name),
    ["Cells", "Total events"],
  );
  assert.deepEqual(
    [...groups[0].columns[0].cells],
    [
      ["a", "1"],
      ["b", "0"],
    ],
  );
  for (const input of [
    catalog([table], { ...source, saved: true }),
    catalog([table, table]),
    catalog([table], { ...source, samples: [source.samples[0], source.samples[0]] }),
  ])
    assert.equal((await readStatisticGroups(input, l)).groups.length, 0);
});

test("selection creates only bindings and rejects duplicate, reserved, working or source keys atomically", async () => {
  const field = (await readStatisticGroups(catalog([view("a")]), l)).groups[0].columns[0];
  const draft = new Map([
    ["a", blank],
    ["c", blank],
  ]);
  const selected = subjects.slice(0, 2);
  for (const alias of ["site", " Operator ", "$TOT", "cells", "constructor"]) {
    assert.throws(() =>
      addStatistics(draft, selected, [
        { field, alias: "" },
        { field, alias },
      ]),
    );
  }
  const next = addStatistics(draft, selected, [
    { field, alias: "" },
    { field, alias: " Count " },
  ]);
  assert.deepEqual(next.get("a")?.statistics?.Count, { uid: "a", column: "gate:P1", table: "Table a" });
  assert.deepEqual(next.get("b")?.statistics, next.get("a")?.statistics);
  assert.equal(next.get("c"), blank);
  assert.equal(next.get("a")?.note, "keep");
  assert.equal(draft.get("a")?.statistics, undefined);
  assert.throws(() => addStatistics(next, selected, [{ field, alias: "COUNT" }]));
});

test("recomputes by view uid, column and sample ID after edits, never by name or list order", async () => {
  const owners = source.samples.map(({ id }) => ({
    id,
    annotations: {
      ...blank,
      statistics: {
        result: { uid: "a", column: "gate:P1", table: "Old view name" },
      },
    },
  }));
  const read = async (v: View, data = source) =>
    statisticValues(owners, (await readStatisticGroups(catalog([v], data), l)).groups).values;
  const values = await read(view("a"));
  assert.equal(values.get("b")?.result, "0");
  assert.equal(values.get("a")?.result, "1");
  assert.equal(values.has("c"), false);
  assert.equal((await read(view("a"), { ...source, samples: [sample("a", 27, 3)] })).get("a")?.result, "3");
  assert.equal((await read(view("a", { removed: ["a"], excluded: ["b"] }))).size, 0);
  assert.equal((await read(view("a", { shown: ["events"] }))).size, 0);
  assert.equal((await read(view("z"))).size, 0);
});

test("missing and failed measurements stay empty, verified decimals stay unrounded", async () => {
  const field = { gate: "P1", metric: "mean", parameter: "A" } as const;
  const mean = view("mean", { fields: [field], shown: [fieldId(field)] });
  const input = catalog([mean, view("other")]);
  const wanted = new Set(["mean"]);
  assert.deepEqual(await readStatisticGroups(input, l, wanted), { groups: [], failed: true });
  const current = await readStatisticGroups({ ...input, read: async () => source }, l, wanted);
  assert.equal(current.failed, false);
  assert.equal(current.groups.length, 1);
  assert.deepEqual([...current.groups[0].columns[0].cells], [["a", "9.8765432101"]]);
});

test("working fields, previously resolved statistics and copies never become recursive sources", async () => {
  const data = {
    ...source,
    samples: source.samples.map((s) => ({
      ...s,
      annotations: { ...blank, statistics: { Count: { uid: "uid", column: "events", table: "Other" } } },
      statistical_keywords: { Count: "123" },
    })),
  };
  const summary = view("a", {
    mode: "samples",
    shown: ["workingNote", "keyword:Operator", "statistic:Count", "copy1", "formula1"],
    copies: [{ id: "copy1", of: "statistic:Count" }],
    formulas: [
      {
        id: "formula1",
        name: "Half",
        expression: "[events]/2",
        format: "number",
        decimals: 0,
        grouping: false,
      },
    ],
  });
  const result = await readStatisticGroups(catalog([summary], data), l);
  assert.deepEqual(
    result.groups[0].columns.map((c) => c.column),
    ["formula1"],
  );
  assert.equal(result.groups[0].columns[0].cells.get("a"), "13.5");
});

test("compatible channel requests across tables share a single population pass", async () => {
  const views = (["mean", "hpcv", "p13"] as const).map((metric) => {
    const f = { gate: "P1", metric, parameter: "A" };
    return view(metric, { fields: [f], shown: [fieldId(f)] });
  });
  const calls: string[] = [];
  const result = await readStatisticGroups(
    {
      ...catalog(views),
      read: async (key) => {
        calls.push(key);
        return source;
      },
    },
    l,
  );
  assert.equal(result.groups.length, 3);
  assert.deepEqual(
    calls.map((c) => JSON.parse(c)),
    [{ percentiles: [13], hpcv: true }],
  );
});

test("changing a keyword source preserves the exact name and updates only checked owners", async () => {
  const { groups } = await readStatisticGroups(catalog([view("one"), view("two")]), l);
  const field = groups[0].columns[0],
    replacement = groups[1].columns[1];
  const base = new Map(subjects.map(({ sample }) => [sample.id, blank]));
  const draft = addStatistics(base, subjects.slice(0, 2), [
    { field, alias: "Bound" },
    { field, alias: "Other" },
  ]);
  const subset = [subjects[2], subjects[1]];
  assert.deepEqual(
    statisticOwners(draft, subset, "Bound").map((o) => o.id),
    ["b"],
  );
  const next = rebindStatistic(draft, subset, "Bound", replacement, groups);
  for (const id of ["a", "c"]) assert.equal(next.get(id), draft.get(id));
  assert.equal(next.get("b")?.statistics?.Other, draft.get("b")?.statistics?.Other);
  assert.equal(next.get("b")?.keywords, blank.keywords);
  assert.equal(next.get("b")?.note, blank.note);
  assert.equal(draft.get("b")?.statistics?.Bound.column, "gate:P1");
  assert.deepEqual(next.get("b")?.statistics?.Bound, { uid: "two", column: "events", table: "Table two" });
  const { values, failed } = statisticValues(
    Array.from(next, ([id, annotations]) => ({ id, annotations })),
    groups,
  );
  assert.equal(failed, false);
  assert.equal(values.get("a")?.Bound, "1");
  assert.equal(values.get("b")?.Bound, "20");
  assert.equal(values.get("b")?.Other, "0");
  assert.equal(values.has("c"), false);
});

test("rebind refuses stale columns, missing owners, and fields unavailable to every target", async () => {
  const { groups } = await readStatisticGroups(catalog([view("one")]), l);
  const [gate, events] = groups[0].columns;
  const draft = addStatistics(new Map(), subjects, [{ field: events, alias: "Bound" }]);
  const refreshed = await readStatisticGroups(catalog([view("one")]), l);
  assert.throws(() => rebindStatistic(draft, subjects, "Bound", gate, refreshed.groups), /unavailable/);
  assert.throws(() => rebindStatistic(draft, subjects, "bound", gate, groups), /unavailable/);
  assert.throws(() => rebindStatistic(draft, subjects.slice(2), "Bound", gate, groups), /unavailable/);
  assert.throws(
    () => rebindStatistic(draft, subjects, "Bound", { ...gate, column: "statistic:Bound" }, groups),
    /unavailable/,
  );
  const next = rebindStatistic(draft, subjects, "Bound", gate, groups);
  const { values } = statisticValues(
    Array.from(next, ([id, annotations]) => ({ id, annotations })),
    groups,
  );
  assert.equal(values.has("c"), false);
  assert.equal(next.get("c")?.statistics?.Bound.column, "gate:P1");
  assert.equal(values.get("b")?.Bound, "0");
  assert.equal(draft.get("a")?.statistics?.Bound.column, "events");
  assert.equal(rebindStatistic(next, subjects, "Bound", gate, groups).get("b"), next.get("b"));
});

test("sample totals stay available when the keyword picker rebinds a numbered sample table", async () => {
  const numbered = {
    ...source, samples:source.samples.map((s,i) => ({...s, projectSpecimenNo:"000" + i + "-B"})),
  };
  const totals = view("totals", {
    mode:"samples", aliases:[], shown:["sample", "projectSpecimenNo", "events"],
  });
  const gates = view("gates");
  const saved = [gates, totals].map(v => saveSettings(numbered, v.settings));
  assert.ok(!saved[1].includes("0001-B"));
  for (const data of [source, numbered]) {
    const reader = catalog([gates, totals], data);
    reader.storage.validate = v => loadSettings(saved[v === totals ? 1 : 0], data, "table", l);
    const { groups, failed } = await readStatisticGroups(reader, l);
    assert.equal(failed, false);
    assert.deepEqual(groups.map(g=>g.uid), ["gates", "totals"]);
    assert.deepEqual(groups[1].columns.map(c=>c.column), ["events"]);
    assert.deepEqual([...groups[1].columns[0].cells], [["c","30"],["a","27"],["b","20"]]);
  }
  const filtered = view("filtered", {mode:"samples", aliases:[], shown:["projectSpecimenNo","events"], query:"0001-B"});
  const projection = await readStatisticGroups(catalog([filtered], numbered), l);
  assert.deepEqual([...projection.groups[0].columns[0].cells], [["b","20"]]);
});

test("duplicate errors identify the conflicting table and field without committing any selection", async () => {
  const { groups } = await readStatisticGroups(catalog([view("one"), view("two")]), l);
  const [first, second] = groups.map(g => g.columns[0]);
  const draft = new Map(subjects.map(s => [s.sample.id, blank]));
  const original = structuredClone(draft);
  for (const [alias, reason] of [
    ["", "duplicate"], ["cELLS ", "duplicate"], ["site", "existing"], ["Operator", "existing"], ["$TOT", "invalid"],
  ]) {
    assert.throws(
      () => addStatistics(draft, subjects, [{ field: first, alias: "" }, { field: second, alias }]),
      (e: unknown) => e instanceof StatisticNameError && e.field === second && e.reason === reason,
    );
  }
  assert.deepEqual(draft, original);
  const updated = addStatistics(draft, subjects, [{ field: first, alias: "" }, { field: second, alias: "Other" }]);
  assert.equal(updated.get("a")!.statistics?.Cells.uid, "one");
  assert.equal(updated.get("a")!.statistics?.Other.uid, "two");
});
