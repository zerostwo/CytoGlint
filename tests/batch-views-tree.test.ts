import { appendDraft, configuredTable, tableOrigin, tableBinding } from "../src/batch-views-draft.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { changeViews, initialViewSettings } from "../src/batch-views-tree.ts";
import { experimentScope, localViews, type View } from "../src/batch-views.ts";
import { saveSettings, loadSettings } from "../src/batch-settings.ts";
import type { BatchSource } from "../src/batch-data.ts";
import { columnPrefs } from "../src/batch-grid.ts";
import { saveBatchTemplate, readBatchTemplate, applyBatchTemplate } from "../src/batch-template.ts";

const l = (en: string) => en;
const sample = {
  id: "s1",
  name: "One",
  plate: "Panel",
  well: "A1",
  events: 15,
  time: "",
  group: "",
  populations: [{ id: "", name: "", parentId: null, count: 15, reason: null, measurements: [] }],
};
const source: BatchSource = { id: "workspace", saved: false, samples: [sample] };
const saved: BatchSource = { ...source, saved: true, id: "snapshot" };
const settings = initialViewSettings("table", source, l);

test("default tree views reopen only on their source, type and well map", () => {
  for (const s of [source, saved])
    for (const type of ["table", "heat"] as const) {
      const config = initialViewSettings(type, s, l);
      const text = saveSettings(s, config);
      assert.deepEqual(loadSettings(text, s, type, l), config);
      assert.throws(() => loadSettings(text, s === saved ? source : saved, type, l), /Source/);
      assert.throws(
        () => loadSettings(text, { ...s, samples: [{ ...sample, well: "A2" }] }, type, l),
        /Source/,
      );
      assert.throws(() => loadSettings(text, s, type === "heat" ? "table" : "heat", l), /incompatible/);
    }
  assert.throws(
    () => initialViewSettings("heat", { ...source, samples: [{ ...sample, plate: "" }] }, l),
    /plate/,
  );
});

test("view identity survives renaming, never copying, importing or reusing a deleted name", () => {
  const first = changeViews([], { kind: "create", settings }, "First", l);
  const view = first.selected!;
  assert.match(view.uid!, /^[0-9a-f-]{36}$/);
  const renamed = changeViews(first.next, { kind: "rename", view }, " New ", l);
  assert.equal(renamed.selected?.uid, view.uid);
  assert.equal(renamed.selected?.name, "New");
  assert.equal(first.next[0].name, "First");
  const duplicated = changeViews(renamed.next, { kind: "duplicate", settings }, "Copy", l);
  assert.notEqual(duplicated.selected?.uid, view.uid);
  assert.throws(
    () => changeViews(duplicated.next, { kind: "rename", view: duplicated.selected! }, "new", l),
    /unique/,
  );
  assert.throws(() => changeViews(duplicated.next, { kind: "delete", view }, "", l), /again/);
  const removed = changeViews(duplicated.next, { kind: "delete", view: renamed.selected! }, "", l);
  const restored = changeViews(removed.next, { kind: "import", settings }, "New", l);
  assert.notEqual(restored.selected?.uid, view.uid);
  assert.deepEqual(removed.next, [duplicated.selected]);
});

test("local view commits preserve legacy settings and guard stale or duplicate identities", async () => {
  const session = {};
  const open = () => localViews(source, "table", session, undefined, l);
  const model = await open(),
    stale = await open();
  const legacy: View = { name: "Legacy", settings };
  const { next, selected } = changeViews([legacy], { kind: "create", settings }, "New", l);
  await assert.rejects(
    model.commit(next, () => false),
    /Source changed/,
  );
  assert.deepEqual((await open()).views, []);
  const polluted = { ...settings, uid: "injected" };
  await model.commit(next.map((v) => ({ ...v, settings: polluted })));
  assert.deepEqual((await open()).views, next);
  await assert.rejects(stale.commit([legacy]), /changed/);
  await assert.rejects(model.commit([...next, { ...selected!, name: "Duplicate" }]), /Unreadable/);
  await assert.rejects(model.commit([{ ...selected!, uid: "bad" }]), /Unreadable/);
  const appended = await localViews(
    { ...source, samples: [sample, { ...sample, id: "s2", well: "B1" }] },
    "table",
    session,
    undefined,
    l,
  );
  assert.deepEqual(
    appended.views.map((v) => v.uid),
    [undefined, selected?.uid],
  );
});

test("named tables snapshot browser aliases and visibility with distinct live and saved identities", () => {
  const configured = {
    sample: { name: "Tube" }, id: { name: "Tube identity", visible: false },
    specimen: { name: "Panel", visible: true }, group: { name: "File group", visible: false },
    sd: { name: "File SD", visible: true }, gate: { name: "Population" },
  };
  const options = { session: {}, configured };
  for (const s of [source, saved]) {
    const table = initialViewSettings("table", s, l, options);
    assert.equal(table.type, "table");
    if (table.type !== "table") continue;
    assert.deepEqual(Object.fromEntries(table.aliases!.map(a => [a.id, a.name])), {
      sample: "Tube", id: s.saved ? "File SD" : "Tube identity", group: s.saved ? "File group" : "Panel",
    });
    assert.equal(table.shown.includes("id"), s.saved);
    assert.equal(table.shown.includes("group"), !s.saved);
    assert.ok(table.shown.includes("events"));
    assert.deepEqual(loadSettings(saveSettings(s, table), s, "table", l), table);
    assert.deepEqual(initialViewSettings("heat", s, l, options), initialViewSettings("heat", s, l));
  }
});

test("session sample-table preferences win over browser defaults, including blank aliases and hidden metadata", () => {
  const session = {};
  const options = { session, configured: { sample: { name: "Global" }, id: { visible: false } } };
  const create = () => initialViewSettings("table", source, l, options);
  const base = create();
  const prefs = () => columnPrefs(session, source, "samples");
  columnPrefs(session, source, "rows").save([{ id: "sample", name: "Other mode" }], []);
  columnPrefs(session, saved, "samples").save([{ id: "sample", name: "Other source" }], []);
  assert.deepEqual(create(), base);
  prefs().save([{ id: "sample", name: "Local" }, { id: "gate", name: "No longer present" }], ["sample", "id"]);
  const local = create();
  assert.equal(local.type, "table");
  if (local.type !== "table") return;
  assert.deepEqual(local.aliases, [{ id: "sample", name: "Local" }]);
  assert.deepEqual(local.shown, ["sample", "id", "events"]);
  assert.deepEqual(initialViewSettings("table", source, l, { ...options, session: {} }), base);
  prefs().save([], []);
  const hidden = create();
  if (hidden.type !== "table") assert.fail();
  assert.equal(hidden.aliases, undefined);
  assert.deepEqual(hidden.shown, ["events"]);
  prefs().remove();
  assert.deepEqual(create(), base);
  assert.deepEqual(loadSettings(saveSettings(source, local), source, "table", l), local);
  assert.equal(options.configured.sample.name, "Global");
});

test("changing defaults never rewrites saved views, duplicates or imported table layouts", async () => {
  const session = {};
  const original = initialViewSettings("table", source, l, {
    session, configured: { sample: { name: "Original" }, id: { visible: false } },
  });
  const data = new Map<string, string>();
  const store = () => ({
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  });
  const scope = experimentScope(source, undefined, JSON.stringify([["original", sample.id, "a".repeat(64)]]));
  const model = await localViews(source, "table", session, scope, l, store);
  assert.ok(model.persistent);
  const { next } = changeViews([], { kind: "create", settings: original }, "Original", l);
  await model.commit(next);
  const portable = readBatchTemplate(saveBatchTemplate(source, original, l), "table", l)!;
  columnPrefs(session, source, "samples").save([{ id: "sample", name: "New" }], ["id"]);
  const current = initialViewSettings("table", source, l, { session });
  assert.notDeepEqual(current, original);
  const reopened = await localViews(source, "table", {}, scope, l, store);
  const restored = reopened.validate(reopened.views[0]);
  assert.deepEqual(restored, original);
  const duplicate = changeViews(next, { kind: "duplicate", settings: restored }, "Copy", l);
  assert.deepEqual(duplicate.selected?.settings, original);
  const included = applyBatchTemplate(source, portable, "", l).settings;
  if (included.type !== "table" || original.type !== "table") assert.fail();
  assert.deepEqual(included.shown, original.shown);
  assert.deepEqual(included.aliases, original.aliases);
  const legacy = changeViews(next, { kind: "import", settings }, "Legacy", l).selected!;
  assert.deepEqual(reopened.validate(legacy), settings);
});

test("new tables consider applied row and column changes, not search, sort, highlights or default columns", () => {
  if (settings.type !== "table") throw Error();
  assert.equal(configuredTable(settings), false);
  assert.equal(configuredTable({ ...settings, query: "x", sort: { id: "sample", dir: 1 }, excluded: ["a"] }), false);
  assert.equal(configuredTable({ ...settings, mode: "channels", ranks: [], copies: [], formulas: [], fields: [], removed: [] }), false);
  assert.equal(configuredTable({ ...settings, fields: [{ parameter: "", gate: "", metric: "count" }] }), true);
  assert.equal(configuredTable({ ...settings, formulas: [{ id: "formula1", name: "X", expression: "1", format: "number", decimals: 2, grouping: false }] }), true);
  assert.equal(configuredTable({ ...settings, copies: [{ id: "copy1", of: "sample" }] }), true);
  assert.equal(configuredTable({ ...settings, mode: "channels", ranks: [21.5] }), true);
  assert.equal(configuredTable({ ...settings, removed: ["row"] }), true);
  assert.equal(configuredTable({ ...settings, autoAdd: false }), true);
});

test("draft close appends a validated snapshot, without replacing old, stale or conflicting tables", async () => {
  if (settings.type !== "table") throw Error();
  const session = {};
  const read = () => localViews(source, "table", session, undefined, l);
  const legacy = { name: "Statistics table 1", settings };
  await (await read()).commit([legacy]);
  const prepared = { ...settings, copies: [{ id: "copy1", of: "sample" }], shown: [...settings.shown, "copy1"] };
  const write = (name: string, active = true) => appendDraft(source, session, undefined, prepared, name, l, () => active);
  await appendDraft(source, session, undefined, settings, "Blank", l, () => true);
  assert.deepEqual((await read()).views, [legacy]);
  await assert.rejects(write("STATISTICS TABLE 1"), /unique/);
  await assert.rejects(write("Stale", false), /Source changed/);
  assert.deepEqual((await read()).views, [legacy]);
  const draft = await write("");
  assert.equal(draft?.name, "Statistics table 2");
  assert.ok(draft?.uid);
  assert.deepEqual((await read()).views, [legacy, draft]);
  assert.deepEqual((await localViews(source, "table", {}, undefined, l)).views, []);
  assert.deepEqual((await localViews(saved, "table", session, undefined, l)).views, []);
  assert.notEqual(tableOrigin(source), tableOrigin(saved));
  assert.notEqual(tableOrigin(source, "first"), tableOrigin(source, "second"));
  assert.notEqual(tableOrigin(source), tableOrigin({ ...source, samples: [{ ...sample, well: "B1" }] }));
});

test("open tables and their draft titles follow only a strict, same-session sample append", () => {
  const session = {};
  const s2 = { ...sample, id: "s2", well: "A2" };
  const second = { ...source, samples: [sample, s2] };
  const initial = tableBinding(source, session);
  const key = ({ window, draft }: ReturnType<typeof tableBinding>) => [window, draft];
  const next = tableBinding(second, session, undefined, initial);
  assert.deepEqual(key(next), key(initial));
  assert.deepEqual(key(tableBinding(second, session, undefined, next)), key(initial));
  const moved = { ...sample, group: "New specimen", specimenId: "new" };
  assert.deepEqual(key(tableBinding({ ...source, samples: [moved, s2] }, session, undefined, initial)), key(initial));
  const invalid = [
    tableBinding(source, session, undefined, next), // undo the append
    tableBinding(second, {}, undefined, initial),
    tableBinding({ ...second, samples: [s2, sample] }, session, undefined, initial),
    tableBinding({ ...second, samples: [sample, sample] }, session, undefined, initial),
    tableBinding({ ...second, samples: [{ ...sample, well: "B1" }, s2] }, session, undefined, initial),
    tableBinding({ ...second, samples: [{ ...sample, name: "Other" }, s2] }, session, undefined, initial),
    tableBinding({ ...second, samples: [{ ...sample, populations: [...sample.populations,
      { ...sample.populations[0], id:"g", name:"Gate" }] }, s2] }, session, undefined, initial),
    tableBinding({ ...saved, samples: [sample, s2] }, session, undefined, tableBinding(saved, session)),
  ];
  for (const reset of invalid) {
    assert.notEqual(reset.window, initial.window);
    assert.notEqual(reset.draft, initial.draft);
  }
  const docs = [["mock","s1","a".repeat(64)], ["mock","s2","b".repeat(64)]];
  const scoped = tableBinding(source, session, experimentScope(source, undefined, JSON.stringify(docs.slice(0,1))));
  const allowed = experimentScope(second, undefined, JSON.stringify(docs));
  const remapped = experimentScope(second, undefined, JSON.stringify(docs.slice().reverse()));
  assert.deepEqual(key(tableBinding(second, session, allowed, scoped)), key(scoped));
  for (const scope of [undefined, remapped, '["ncf"]'])
    assert.notDeepEqual(key(tableBinding(second, session, scope, scoped)), key(scoped));
});
