import test from "node:test";
import assert from "node:assert/strict";
import type { Workspace } from "../src/types";
import type { BatchSource } from "../src/batch-data";
import type { TableSettings } from "../src/batch-settings";
import { initialViewSettings } from "../src/batch-views-tree.ts";
import { localViews, newViewId } from "../src/batch-views.ts";
import { projectViews, restoreProjectViews, retainReportIdentity } from "../src/project-views.ts";
import { tableScopes, projectedTable } from "../src/report-tables.ts";
import { presentationFor, boundPresentation, serializePresentation } from "../src/project-presentation.ts";

const l = (en: string) => en;
const sample = {
  id: "a", name: "Synthetic", plate: "Plate", well: "A1", events: 14, time: "", group: "",
  populations: [{ id: "", name: "", parentId: null, count: 14, reason: null, measurements: [] }],
};
const src: BatchSource = { id: "workspace", saved: false, samples: [sample] };
const workspace = {
  samples: [{ ...sample, location: { plate: "Plate", well: "A1" }, channels: [] }],
} as unknown as Workspace;
const formula = {
  id: "formula1", name: "Half", expression: "[events]/2", format: "number" as const, decimals: 1, grouping: false,
  extra: "omitted",
};
const table: TableSettings = {
  type: "table", mode: "samples", shown: ["sample","formula1","events"],
  query: "", plate: "", gate: "", metric: "count", only: false, excluded: [], summary: false, formulas: [formula],
};

async function fixture() {
  const session = {};
  const view = { name: "Alpha", uid: newViewId(), settings: { ...table, statistics: ["omitted"] }, data: "omitted" };
  await (await localViews(src, "table", session, undefined, l)).commit([view]);
  const heat = initialViewSettings("heat", src, l);
  assert.equal(heat.type, "heat");
  const stat = heat.stats[0];
  heat.stats = [{ ...stat, hidden: true }, { ...stat, hidden: false }];
  heat.index = 1;
  await (await localViews(src, "heat", session, undefined, l)).commit([{ name: "Plate", settings: heat }]);
  const data = projectViews(session, workspace)!;
  return { session, data, view };
}

test("Local table links survive a fresh project open and read current values", async () => {
  const { session, data, view } = await fixture();
  const raw = serializePresentation(presentationFor(workspace, { batchViews: data })!);
  assert.ok(!raw.includes("omitted"));
  const next = {};
  const changed = { ...src, samples: [{...sample, events: 12}] };
  assert.equal(restoreProjectViews(next, changed, boundPresentation(workspace, JSON.parse(raw))!.batchViews, l), 0);
  assert.equal((await tableScopes(changed, next)).linked, (await tableScopes(src, session)).linked);
  const list = await localViews(changed, "table", next, undefined, l);
  assert.equal(list.views[0].uid, view.uid);
  assert.deepEqual(projectedTable(changed, list.views[0].settings as TableSettings, l, 2, "Current").raw![0],
    ["Synthetic", "6", "12"]);
});

test("Heat map split mode and hidden entries survive serialization and reopen", async () => {
  const { data } = await fixture();
  const target = {};
  assert.equal(restoreProjectViews(target, src, data, l), 0);
  const heat = (await localViews(src, "heat", target, undefined, l)).views[0].settings;
  assert.equal(heat.type, "heat");
  assert.equal(heat.splitWells, true);
  assert.equal(heat.index, 1);
  assert.deepEqual(heat.stats.map(s => s.hidden), [true, false]);
  assert.deepEqual(projectViews(target, workspace), data);
});

test("Archive requires matching sample metadata and cannot restore into NCF or library storage", async () => {
  const { data } = await fixture();
  for (const source of [{...src, samples: [{ ...sample, well: "A2" }]},
    { ...src, saved: true }, { ...src, id: "snapshot" }]) {
    const session = {};
    assert.equal(restoreProjectViews(session, source, data, l), 1);
    assert.equal(projectViews(session, workspace), undefined);
  }
  const session = {};
  const local = await localViews(src, "table", session, "bound", l, () => { throw Error("No storage"); });
  await local.commit([{ name: "Bound", settings: table }]);
  assert.equal(projectViews(session, workspace), undefined);
  assert.equal(restoreProjectViews(session, src, undefined, l), 0);
});

test("Duplicate table identity or invalid scope drops only the table group", async () => {
  const { data } = await fixture();
  for (const invalid of [{ ...data, reportId: "invalid" },
    { ...data, table: [...data.table, { ...data.table[0], name: "Beta" }] }]) {
    const session = {};
    assert.equal(restoreProjectViews(session, src, invalid, l), 1);
    const read = projectViews(session, workspace)!;
    assert.equal(read.table, undefined);
    assert.deepEqual(read.heat, data.heat);
  }
});

test("Incompatible views are skipped without replacing another editor's existing layout", async () => {
  const { data } = await fixture();
  data.table.push({ uid: newViewId(), name: "Invalid", settings: { ...table, fields: null } });
  const target = {};
  assert.equal(restoreProjectViews(target, src, data, l), 1);
  const existing = await localViews(src, "table", target, undefined, l);
  assert.equal(existing.views.length, 1);
  await existing.commit([{ ...existing.views[0], name: "Edited" }]);
  assert.equal(restoreProjectViews(target, src, data, l), 2);
  assert.equal(projectViews(target, workspace)!.table[0].name, "Edited");
});

test("Removing the last project view removes its definitions from subsequent saves", async () => {
  const { session } = await fixture();
  for (const type of ["table", "heat"] as const)
    await (await localViews(src, type, session, undefined, l)).commit([]);
  assert.equal(projectViews(session, workspace), undefined);
});

test("A local sample report retains the table identity without creating a named view", async () => {
  const session = {}, keys = await tableScopes(src, session);
  assert.equal(projectViews(session, workspace), undefined);
  const cancel = retainReportIdentity(session, src, keys.linked)!;
  cancel();
  assert.equal(projectViews(session, workspace), undefined);
  retainReportIdentity(session, src, keys.linked);
  const data = projectViews(session, workspace)!;
  assert.equal(data.reportId, keys.linked);
  assert.equal(data.independent, true);
  assert.equal(data.table, undefined);
  const raw = serializePresentation(presentationFor(workspace, {batchViews: data})!);
  const copy = {};
  assert.equal(restoreProjectViews(copy, src, boundPresentation(workspace, JSON.parse(raw))!.batchViews, l), 0);
  assert.deepEqual(await tableScopes(src, copy), keys);
  assert.deepEqual(projectViews(copy, workspace), data);
  assert.deepEqual((await localViews(src, "table", copy, undefined, l)).views, []);
  assert.equal(projectViews(session, {...workspace, samples: [{...workspace.samples[0], name: "Different"}]}), undefined);
});

test("A standalone identity only restores into an unopened matching local workspace", async () => {
  const session = {}, keys = await tableScopes(src, session);
  for (const bad of [{...src, saved: true}, {...src, id: "snapshot"}]) {
    assert.equal(retainReportIdentity(session, bad, keys.linked), undefined);
  }
  assert.equal(retainReportIdentity(session, src, (await tableScopes(src, {})).linked), undefined);
  assert.equal(projectViews(session, workspace), undefined);
  retainReportIdentity(session, src, keys.linked);
  const data = projectViews(session, workspace)!;
  for (const bad of [{...data, reportId: undefined}, {...data, reportId:"invalid"}, {...data, independent:false},
    {...data, roster: [["a", "Synthetic", "Plate", "A2"]]}]) {
    const copy = {};
    assert.equal(restoreProjectViews(copy, src, bad, l), 1);
    assert.equal(projectViews(copy, workspace), undefined);
    assert.notEqual((await tableScopes(src, copy)).independent, keys.independent);
  }
  for (const bad of [{...src, saved:true}, {...src, id:"snapshot"}])
    assert.equal(restoreProjectViews({}, bad, data, l), 1);
  const existing = {}, current = await tableScopes(src, existing);
  assert.equal(restoreProjectViews(existing, src, data, l), 1);
  assert.deepEqual(await tableScopes(src, existing), current);
  const changed = {...src, samples: [{...sample, populations: [
    ...sample.populations, {...sample.populations[0], id:"extra", name:"Other"},
  ]}]};
  const restored = {};
  assert.equal(restoreProjectViews(restored, changed, data, l), 0);
  assert.notEqual((await tableScopes(changed, restored)).independent, keys.independent);
});

test("Independent and named tables can coexist without changing the named view or claiming its data", async () => {
  const { session, data, view } = await fixture();
  retainReportIdentity(session, src, data.reportId!);
  const mixed = projectViews(session, workspace)!;
  assert.deepEqual(mixed.table, data.table);
  assert.deepEqual(mixed.heat, data.heat);
  const copy = {};
  assert.equal(restoreProjectViews(copy, src, mixed, l), 0);
  const tables = await localViews(src, "table", copy, undefined, l);
  assert.equal(tables.views[0].uid, view.uid);
  await tables.commit([]);
  const after = projectViews(copy, workspace)!;
  assert.equal(after.table, undefined);
  assert.equal(after.reportId, data.reportId);
  assert.equal(after.independent, true);
  assert.deepEqual(after.heat, data.heat);
  const next = {};
  assert.equal(restoreProjectViews(next, src, after, l), 0);
  assert.deepEqual(await tableScopes(src, next), await tableScopes(src, session));
});
