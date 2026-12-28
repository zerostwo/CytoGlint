import { test } from "node:test";
import assert from "node:assert/strict";
import { experimentScope, localViews, nextName, validName } from "../src/batch-views.ts";
import { describe, summaryRows } from "../src/batch-summary.ts";
import { saveSettings, loadSettings } from "../src/batch-settings.ts";
import { defaults } from "../src/heat-map.ts";

const l = (en) => en;
const record = {
  id: "private-id",
  name: "private sample",
  well: "B2",
  plate: "private plate",
  populations: [
    { id: "", name: "", measurements: [], count: 173517 },
    { id: "x", name: "private gate", count: 88762, measurements: [] },
  ],
  events: 173517,
  group: "",
  time: "",
};
const source = { id: "workspace", saved: false, samples: [record] };
const snapshot = { sha: "a".repeat(64), library: { key: "private file", sd: "1" } };
const scope = experimentScope(source, snapshot);
const config = {
  type: "table",
  mode: "rows",
  metric: "count",
  shown: ["sample", "count"],
  excluded: [],
  query: "private filter",
  plate: "",
  gate: "",
  only: false,
  summary: true,
};
const view = { name: "My private view", settings: config };
const heat = {
  name: "Heat",
  settings: {
    type: "heat",
    stats: [{ ...defaults, metric: "count", gate: "private gate" }],
    plate: "private plate",
    layout: 96,
    index: 0,
    labels: true,
    values: true,
    actual: false,
  },
};
function createStorage() {
  const data = new Map();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: (k) => data.delete(k),
  };
}
test("Only trusted origins persist, saved sources and current wells remain distinct", () => {
  const saved = { ...source, saved: true };
  assert.notEqual(experimentScope(saved, snapshot), scope);
  assert.notEqual(experimentScope(source, { ...snapshot, library: { ...snapshot.library, sd: "2" } }), scope);
  assert.notEqual(experimentScope(source, { ...snapshot, sha: "b".repeat(64) }), scope);
  assert.equal(
    experimentScope(source, undefined, JSON.stringify([["a", "1", snapshot.sha]])),
    JSON.stringify(["sources", [["a", "1", snapshot.sha]]]),
  );
  for (const bad of [
    "[]",
    "{}",
    "manual",
    JSON.stringify([["a", "fcs"]]),
    JSON.stringify([
      ["a", "fcs", snapshot.sha],
      ["b", "fcs", snapshot.sha],
    ]),
  ])
    assert.equal(experimentScope(source, undefined, bad), undefined);
  assert.equal(experimentScope(source, { sha: "?" }), undefined);
});
test("Explicit view save, duplicate, rename, update, remove and heat-map round trip do not store source records", async () => {
  const store = createStorage();
  const use = (s = scope, type = "table", src = source) => localViews(src, type, {}, s, l, () => store);
  const first = await use(),
    second = await use();
  assert(first.persistent);
  assert.deepEqual(first.views, []);
  assert.equal(store.data.size, 0);
  first.validate(view);
  await first.commit([view]);
  assert.equal(store.data.size, 1);
  const [[k, v]] = store.data;
  assert.match(k, /^[0-9a-f]{64}$/);
  for (const value of [
    scope,
    snapshot.sha,
    "private filter",
    "private sample",
    "private plate",
    "private-id",
    view.name,
    "173517",
    "88762",
  ])
    assert(!v.includes(value));
  await assert.rejects(second.commit([view]), /another tab/);
  const next = await use();
  assert.deepEqual(next.views, [view]);
  assert.deepEqual(next.validate(view), config);
  assert.deepEqual((await use("other")).views, []);
  assert.deepEqual(
    (await use(scope, "table", { ...source, samples: [{ ...record, well: "C2" }] })).views,
    [],
  );
  const copy = { ...view, name: nextName(next.views, view.name) };
  await next.commit([view, copy]);
  assert.deepEqual((await use()).views, [view, copy]);
  await next.commit([view, { ...copy, name: "Updated", settings: { ...config, summary: false } }]);
  assert.equal((await use()).views[1].settings.summary, false);
  const heatManager = await use(scope, "heat");
  assert.deepEqual(heatManager.views, []);
  assert.deepEqual(heatManager.validate(heat), heat.settings);
  await heatManager.commit([heat]);
  await next.commit([]);
  assert.equal(store.data.size, 1);
  assert.deepEqual((await use()).views, []);
  assert.deepEqual((await use(scope, "heat")).views, [heat]);
});
test("Unavailable persistence, unknown files and local sessions are isolated without writing browser storage", async () => {
  const session = {},
    store = createStorage();
  const use = (s) => localViews(source, "table", s, undefined, l, () => store);
  const first = await use(session);
  assert.equal(first.persistent, false);
  await first.commit([view]);
  assert.deepEqual((await use(session)).views, [view]);
  assert.deepEqual((await use({})).views, []);
  assert.equal(store.data.size, 0);
  const restricted = await localViews(source, "table", session, scope, l, () => {
    throw Error("blocked");
  });
  assert.equal(restricted.persistent, false);
  assert.deepEqual(restricted.views, []);
});
test("Adjacent heat maps receive independent current layouts and reject stale or incompatible views", async () => {
  const session = {};
  const manager = () => localViews(source, "heat", session, undefined, l);
  const initial = await manager();
  await initial.commit([heat]);
  const list = await manager();
  const saved = list.views[0];
  const first = list.validate(saved);
  const second = list.validate(saved);
  second.stats[0].metric = "events";
  second.labels = false;
  assert.deepEqual(first, heat.settings);
  assert.deepEqual(saved, heat);
  assert.deepEqual((await manager()).views, [heat]);
  assert.throws(() => list.validate({ ...saved, settings: { ...first, plate: "missing" } }), /incompatible/);
  const other = await manager();
  await other.commit([{ ...saved, name: "Renamed" }]);
  assert.throws(() => list.validate(saved), /another tab/);
});
test("Invalid, modified and oversized views never replace previous settings", async () => {
  const store = createStorage();
  const use = () => localViews(source, "table", {}, scope, l, () => store);
  const first = await use();
  await first.commit([view]);
  const [[k, v]] = store.data;
  assert(!validName("  MY PRIVATE VIEW  ", [view]));
  assert(!validName(" ", []));
  assert.throws(() => first.validate({ name: "changed", settings: { ...config, gate: "#missing" } }));
  await assert.rejects(first.commit([view, view]));
  await assert.rejects(
    first.commit([{ ...view, settings: { ...config, query: "a".repeat(2 * 1024 * 1024) } }]),
  );
  assert.equal(store.data.get(k), v);
  const full = await localViews(source, "table", {}, scope, l, () => ({
    ...store,
    setItem() {
      throw Error("quota");
    },
  }));
  await assert.rejects(full.commit([{ ...view, name: "change" }]), /Storage unavailable/);
  assert.equal(store.data.get(k), v);
  store.setItem(k, "bad-data");
  await assert.rejects(use(), /Unreadable/);
  assert.equal(store.data.get(k), "bad-data");
});
test("Summary rows count only finite numeric observations, keep genuine zero and use sample SD", () => {
  assert.deepEqual(describe([0, 1, 2, null, NaN, Infinity, "3"]), [3, 1, 1, 1, 0, 2]);
  assert.deepEqual(describe([null]), [0, null, null, null, null, null]);
  assert.deepEqual(describe([0]), [1, 0, 0, null, 0, 0]);
  assert.equal(describe([3, 1, 7, 4])[2], 3.5);
  assert.equal(describe([Number.MAX_VALUE, Number.MAX_VALUE])[1], Number.MAX_VALUE);
  assert.equal(describe([Number.MAX_VALUE, -Number.MAX_VALUE])[3], null);
  const rows = Array.from({ length: 501 }, (_, i) => ({
    cells: { value: i, ratio: 2 * i, text: "1", title: "test" },
  }));
  const columns = [
    { id: "value", digits: 0 },
    { id: "ratio", formula: { format: "percent" } },
    { id: "text", formula: { format: "text" } },
    { id: "title" },
  ];
  const summary = summaryRows(rows, columns, l);
  assert.deepEqual(summary[0].cells, [501, 501, null, null]);
  assert.deepEqual(summary[1].cells, [250, 500, null, null]);
  assert.deepEqual(summaryRows([], columns, l), []);
  assert.deepEqual(summaryRows(rows, [columns[3]], l), []);
  assert.deepEqual(loadSettings(saveSettings(source, config), source, "table", l), config);
  assert.throws(() => loadSettings(saveSettings(source, { ...config, summary: 42 }), source, "table", l));
});

test("Only supported configuration survives local storage, including nested heat formulas", async () => {
  const store = createStorage();
  const a = await localViews(source, "heat", {}, scope, l, () => store);
  const formula = {
    id: "formula1",
    name: "pct",
    expression: "[value]/[events]",
    format: "percent",
    decimals: 2,
    grouping: false,
  };
  const stat = { ...heat.settings.stats[0], formula, fields: [] };
  const clean = { ...heat, settings: { ...heat.settings, stats: [stat] } };
  const unknown = {
    ...clean,
    settings: { ...clean.settings, samples: source.samples, stats: [{ ...stat, raw: [456, 123] }] },
  };
  a.validate(unknown);
  await a.commit([unknown]);
  const b = await localViews(source, "heat", {}, scope, l, () => store);
  assert.deepEqual(b.views, [clean]);
  assert.deepEqual(b.validate(b.views[0]), clean.settings);
});
