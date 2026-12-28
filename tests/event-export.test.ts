import test from "node:test";
import { editableFcsPlan, editableFcsHint } from "../src/editable-fcs.ts";
import assert from "node:assert/strict";
import {
  keywordCoverage,
  lastExport,
  rememberExport,
  restoredNameFields,
  type ExportScope,
  keywordId,
  shiftNameFields,
  safePart,
  eventPaths,
  eventNamePlan,
  nameFields,
  defaults,
  gateKey,
  gateOptions,
  exportScope,
  gainKey,
  appliedGainExport,
} from "../src/event-export.ts";
import { eventDestination, reserveEventPaths, writeEventFile } from "../src/event-output.ts";
import type { Gate, Sample, ExperimentHierarchy, Workspace } from "../src/types";
const sample = (id: string, name = "Alpha") =>
  ({
    id,
    name,
    events: 123,
    channels: [{ name: "FSC", label: "Size" }],
    gates: [
      { id: "p", name: "P1", count: 78, parent_id: null },
      { id: "c", name: "C1", count: 0, parent_id: "p" },
    ],
  }) as Sample;
test("gate transfer matches exact path, not local IDs, with explicit fallback for missing or empty gates only", () => {
  const s = sample("s1"),
    q = gateKey(s, s.gates[1], false);
  assert.equal(exportScope(s, "p", true, false).count, 78);
  assert.equal(exportScope(s, q, false, false).error, "empty");
  assert.equal(exportScope(s, q, false, true).count, 123);
  s.gates[0].name = "P2";
  assert.equal(exportScope(s, q, false, false).error, "missing");
  assert.equal(exportScope(s, q, false, true).fallback, true);
  s.gates[0].name = "P1";
  s.gates[1].available = false;
  assert.equal(exportScope(s, q, false, true).error, "unavailable");
  s.gates.push({ ...s.gates[1], id: "d" } as Gate);
  assert.equal(exportScope(s, q, false, true).error, "ambiguous");
});
test("archive names preserve nested groups, deduplicate filenames, remove traversal and limit UTF-8 path lengths", () => {
  const a = sample("s/1"),
    b = sample("id2", "alpha");
  const hierarchy = {
    name: "Exp",
    nodes: [
      {
        id: "1",
        name: "Group",
        kind: "group",
        sample_ids: [],
        parent_id: null,
      },
      { id: "2", name: "child", kind: "group", sample_ids: [], parent_id: "1" },
      {
        id: "3",
        name: "Set A",
        kind: "specimen",
        sample_ids: [a.id, b.id],
        parent_id: "2",
      },
    ],
  } as ExperimentHierarchy;
  const info = [a, b].map((s) => ({
    id: s.id,
    date: "1/2",
    keywords: { Batch: "A/1" },
  }));
  const paths = eventPaths(
    [a, b],
    hierarchy,
    info,
    { ...defaults, first: true },
    ["Empty", "Batch"],
    "",
  );
  assert.deepEqual(paths, [
    "Group/child/Set A/A_1_Alpha.fcs",
    "Group/child/Set A/A_1_alpha_2.fcs",
  ]);
  assert.equal(safePart(".."), "sample");
  assert.equal(safePart("CON"), "_CON");
  const unsafe = "../" + "重复".repeat(1024);
  hierarchy.nodes.forEach((n) => (n.name = unsafe));
  a.name = unsafe;
  const [long] = eventPaths([a, b], hierarchy, info, defaults, [], "");
  assert(
    !long.startsWith("/") &&
      !long.includes("..") &&
      Buffer.byteLength(long) <= 255,
  );
  assert.equal(
    eventPaths([a], hierarchy, info, defaults, [], "Custom.fcs")[0],
    "Custom.fcs",
  );
});
test("export-only post gain factors cannot transfer between different sample and channel identities", () => {
  const a = sample("one");
  const id = gainKey(a);
  assert.notEqual(id, gainKey(sample("two")));
  a.channels[0].label = "Height";
  assert.notEqual(id, gainKey(a));
  a.channels[0].label = "Size";
  a.events++;
  assert.notEqual(id, gainKey(a));
});

test("working name fields stay independent of equally named source keys and exclude notes", () => {
  const a = sample("a"),
    b = sample("b");
  a.annotations = { note: "private", keywords: { Batch: " A/1 ", Empty: " " } };
  b.annotations = { note: "other", keywords: { Sub: "β" } };
  const info = [b, a].map((s) => ({
    id: s.id,
    date: null,
    keywords: { Batch: s.id },
  }));
  const keys = nameFields([a, b], info);
  assert.deepEqual(keys, [
    { name: "Batch", working: true },
    { name: "Sub", working: true },
    { name: "Batch", working: false },
  ]);
  assert.deepEqual(eventPaths([a, b], undefined, info, defaults, keys, ""), [
    "Alpha_A_1_a.fcs",
    "Alpha_β_b.fcs",
  ]);
  assert.deepEqual(
    eventPaths(
      [a, b],
      undefined,
      info,
      { ...defaults, kind: "csv" },
      [keys[0]],
      "",
    ),
    ["Alpha_A_1.csv", "Alpha.csv"],
  );
  assert.deepEqual(
    eventPaths([a, b], undefined, info, defaults, ["toString"], ""),
    ["Alpha.fcs", "Alpha_2.fcs"],
  );
});

test("a stale single-sample selection or inconsistent gate never broadens the population", () => {
  const s = sample("s");
  assert.equal(defaults.fallback, true);
  assert.equal(exportScope(s, "stale", true, true).error, "missing");
  assert.equal(exportScope(s, "c", true, true).reason, "empty");
  assert.equal(exportScope(s, "c", true, false).error, "empty");
  s.gates[0].count = s.events + 1;
  assert.equal(exportScope(s, "p", true, true).error, "unavailable");
});
test("single-tube hierarchy objects and sanitized sibling names keep distinct directories", () => {
  const a = sample("a", "Alpha.fcs"),
    b = sample("b", "Alpha.csv");
  const h = {
    name: "Experiment",
    nodes: [
      {
        id: "1",
        kind: "specimen",
        name: "A/1",
        sample_ids: ["a"],
        parent_id: null,
      },
      {
        id: "2",
        kind: "specimen",
        name: "A:1",
        sample_ids: ["b"],
        parent_id: null,
      },
    ],
  } as ExperimentHierarchy;
  const p = { ...defaults, kind: "csv" as const };
  assert.deepEqual(eventPaths([a], h, [], p, [], ""), ["Alpha.csv"]);
  assert.deepEqual(eventPaths([a], h, [], p, [], "", true), ["A_1/Alpha.csv"]);
  assert.deepEqual(eventPaths([a, b], h, [], p, [], ""), [
    "A_1/Alpha.csv",
    "A_1_2/Alpha.csv",
  ]);
  assert.deepEqual(
    eventPaths([a, b], h, [], { ...p, folders: false }, [], ""),
    ["Alpha.csv", "Alpha_2.csv"],
  );
});
test("directory output refuses invalid paths and never opens an occupied name for writing", async () => {
  const calls: string[] = [];
  const folder = {
    async getDirectoryHandle(d: string) {
      calls.push(d);
      return folder;
    },
    async getFileHandle(name: string, options?: { create: boolean }) {
      calls.push((options?.create ? "create " : "stat ") + name);
      if (name === "A.fcs") return {};
      if (name === "A_2.fcs")
        throw new DOMException("directory", "TypeMismatchError");
      if (!options?.create) throw new DOMException("missing", "NotFoundError");
      return { name, getFile: async () => ({ size: 0 }) };
    },
  } as unknown as FileSystemDirectoryHandle;
  for (const path of [
    "../a.fcs",
    "/a.fcs",
    "foo/../a.fcs",
    "foo\\a.csv",
    "foo.txt",
    "长".repeat(100) + ".csv",
  ])
    await assert.rejects(eventDestination(folder, path), /Invalid/);
  assert.deepEqual(calls, []);
  const { path } = await eventDestination(folder, "Group/A.fcs");
  assert.equal(path, "Group/A_3.fcs");
  assert.deepEqual(calls, [
    "Group",
    "stat A.fcs",
    "stat A_2.fcs",
    "stat A_3.fcs",
    "create A_3.fcs",
  ]);
});
function eventFolder(existing: string[]) {
  const files = new Set(existing);
  const created: string[] = [];
  function folder(prefix: string) {
    return {
      async getDirectoryHandle(name: string) { return folder(prefix + name + "/"); },
      async getFileHandle(name: string, options?: { create: boolean }) {
        const path = prefix + name;
        if (options?.create) {
          assert(!files.has(path), path);
          files.add(path);
          created.push(path);
        } else if (!files.has(path)) throw new DOMException("missing", "NotFoundError");
        return { name, getFile: async () => new Blob() };
      },
    };
  }
  return { root: folder("") as unknown as FileSystemDirectoryHandle, created };
}

test("event folder collisions preserve other samples' planned CSV and FCS names", async () => {
  for (const kind of ["csv", "fcs30", "fcs31"] as const) {
    const ext = kind === "csv" ? ".csv" : ".fcs";
    const samples = ["Twin", "Twin", "twin_3", "Other"].map((name, i) => sample(String(i), name));
    const paths = eventPaths(samples, undefined, [], { ...defaults, kind }, [], "");
    const reserved = reserveEventPaths(paths);
    const { root, created } = eventFolder([paths[0], "Twin_4" + ext]);
    const actual = [];
    for (const path of paths) actual.push((await eventDestination(root, path, reserved)).path);
    assert.deepEqual(actual, ["Twin_5", "Twin_2", "twin_3", "Other"].map(s => s + ext));
    assert.deepEqual(created, actual);
  }
});

test("event file reservations include nested folders and Unicode aliases but stay local to each folder", async () => {
  const paths = ["Run/A/Café.csv", "Run/A/CAFE\u0301_２.csv", "Run/A/Café_3.csv/x.csv", "Run/B/Café.csv"];
  const reserved = reserveEventPaths(paths);
  const { root, created } = eventFolder([paths[0], paths[3]]);
  for (const path of paths) await eventDestination(root, path, reserved);
  assert.deepEqual(created, ["Run/A/Café_4.csv", paths[1], paths[2], "Run/B/Café_2.csv"]);
});

test("event file numbering checks the final truncated UTF-8 path against reservations", async () => {
  const stem = "样".repeat(82);
  const paths = ["Run/" + stem + ".fcs", "Run/" + stem.slice(1) + "_2.fcs"];
  const { root } = eventFolder([paths[0]]);
  const dest = await eventDestination(root, paths[0], reserveEventPaths(paths));
  assert.equal(dest.path, "Run/" + stem.slice(1) + "_3.fcs");
  assert(Buffer.byteLength(dest.path) <= 255);
});

test("only explicit Save As may replace content detected after acquiring the file lock", async () => {
  const calls: string[] = [];
  const file = {
    getFile: async () => new Blob(["racing writer"]),
    async createWritable(options: { mode: string }) {
      calls.push(options.mode);
      return {
        async write() { calls.push("write"); },
        async close() { calls.push("close"); },
        async abort() { calls.push("abort"); },
      };
    },
  } as unknown as FileSystemFileHandle;
  const write = (mode: "folder" | "saveAs") => writeEventFile(file, new Blob(["test"]), () => false, mode);
  await assert.rejects(write("folder"), /Name collision/);
  assert.deepEqual(calls, ["exclusive", "abort"]);
  assert.equal(await write("saveAs"), true);
  assert.deepEqual(calls.slice(2), ["exclusive", "write", "close"]);
});

test("event output aborts a cancelled stream instead of committing", async () => {
  let cancelled = false;
  const calls: string[] = [];
  const file = {
    createWritable: async () => ({
      async write() {
        calls.push("write");
        cancelled = true;
      },
      async abort() {
        calls.push("abort");
      },
      async close() {
        calls.push("close");
      },
    }),
  } as unknown as FileSystemFileHandle;
  assert.equal(
    await writeEventFile(file, new Blob(["test"]), () => cancelled, "saveAs"),
    false,
  );
  assert.deepEqual(calls, ["write", "abort"]);
});
test("name fields move as ordered, source-specific blocks, preserving unselected order", () => {
  const fields = [
    { name: "K", working: false },
    { name: "K", working: true },
    { name: "K", working: false, statistic: true },
    { name: "D", working: false },
    { name: "E", working: false },
  ];
  const picked = ["work:K", "stat:K", "source:E"];
  const ordered = shiftNameFields(fields, picked, -1);
  assert.deepEqual(ordered.map(keywordId), [
    "work:K",
    "stat:K",
    "source:K",
    "source:E",
    "source:D",
  ]);
  assert.deepEqual(shiftNameFields(ordered, picked, 1), fields);
  assert.deepEqual(shiftNameFields(fields, ["source:K"], -1), fields);
  assert.deepEqual(shiftNameFields(fields, ["source:E"], 1), fields);
  assert.deepEqual(shiftNameFields(fields, [], 1), fields);
});
test("keyword coverage matches output paths for missing, blank and same-named fields", () => {
  const a = sample("a"),
    b = sample("b", "Beta");
  a.annotations = {
    note: "",
    keywords: { K: "X" },
    statistics: {},
  } as Sample["annotations"];
  const info: import("../src/event-export").ExportFields[] = [
    { id: "b", date: null, keywords: { K: "  " } },
    { id: "a", date: null, keywords: { K: "Y", Short: "0" } },
  ];
  const counts = keywordCoverage([a, b], info);
  assert.equal(counts.get("work:K"), 1);
  assert.equal(counts.get("source:K"), 1);
  assert.equal(counts.get("source:Short"), 1);
  assert.equal(keywordCoverage([b], info).size, 0);
  assert.deepEqual(
    eventPaths(
      [a, b],
      undefined,
      info,
      defaults,
      [{ name: "K", working: true }, "Short", "K"],
      "",
    ),
    ["Alpha_X_0_Y.fcs", "Beta.fcs"],
  );
});

const editableOptions = {
  format: "fcs31" as const,
  raw: false,
  aliases: false,
  post: true,
  gate: "",
};
const originalRow = (id: string) => ({
  s: { ...sample(id), editable_fcs_available: true },
  g: [1.25],
  scope: { id: null, count: 123 },
});
test("editable FCS attaches originals only with an eligible matrix or included gain", () => {
  const matrix = originalRow("matrix");
  matrix.s.compensation_state = {
    method: "compensation",
    channels: [0],
    matrix: [[1]],
    weights: null,
  };
  const gain = originalRow("gain");
  const legacy = { ...originalRow("legacy"), s: sample("legacy") };
  const restricted = originalRow("restricted");
  restricted.s.editable_fcs_available = false;
  const spectral = originalRow("spectral");
  spectral.s.compensation_state = {
    method: "ls",
    channels: [0],
    matrix: [[1]],
    weights: null,
  };
  const identity = { ...originalRow("identity"), g: [1] };
  const mixed = [gain, legacy, spectral, identity, matrix, restricted];
  assert.deepEqual(
    [...editableFcsPlan(mixed, editableOptions).ids],
    ["gain", "matrix"],
  );
  assert.deepEqual(
    [...editableFcsPlan(mixed, { ...editableOptions, post: false }).ids],
    ["matrix"],
  );
  assert.equal(
    editableFcsPlan([gain], { ...editableOptions, post: false }).reason,
    "gain",
  );
  assert.equal(
    editableFcsPlan([legacy, restricted, identity], editableOptions).key,
    "",
  );
  assert.ok(!Object.hasOwn(defaults, "editable"));
});
test("raw values, aliases, CSV, legacy FCS, stale counts and invalid gains disable editing", () => {
  const row = originalRow("only");
  for (const option of [
    { raw: true },
    { aliases: true },
    { format: "csv" as const },
    { format: "fcs30" as const },
  ]) {
    const p = editableFcsPlan([row], { ...editableOptions, ...option });
    assert.equal(p.ids.size, 0);
    assert.equal(p.key, "");
    assert.ok(p.reason);
    for (const zh of [true, false])
      assert.ok(editableFcsHint(p.reason, zh).length);
  }
  for (const count of [0, -1, NaN, 1.5, 124])
    assert.equal(
      editableFcsPlan(
        [{ ...row, scope: { id: "gate", count } }],
        editableOptions,
      ).key,
      "",
    );
  for (const g of [[Infinity], [], [0], [1.5, 2.5]])
    assert.equal(editableFcsPlan([{ ...row, g }], editableOptions).key, "");
});
test("editable export consent follows the exact population, output and privacy options", () => {
  const row = originalRow("A"),
    base = editableFcsPlan([row], editableOptions).key;
  assert.ok(base);
  for (const changed of [
    { gate: "P1" },
    { includeNote: true },
    { includeKeywords: true },
    { includeStatistics: true },
    { fallback: true },
    { range: "plots" as const },
  ])
    assert.notEqual(
      editableFcsPlan([row], { ...editableOptions, ...changed }).key,
      base,
    );
  for (const rows of [
    [originalRow("B")],
    [row, originalRow("B")],
    [{ ...row, g: [1.26] }],
    [{ ...row, path: "changed.fcs" }],
    [{ ...row, scope: { id: "P1", count: 123 } }],
    [{ ...row, scope: { id: null, count: 123, reason: "missing" } }],
  ])
    assert.notEqual(editableFcsPlan(rows, editableOptions).key, base);
  assert.equal(editableFcsPlan([originalRow("A")], editableOptions).key, base);
});

test("a mixed editable FCS batch is blocked when a selected file exceeds the 128 MiB raw value limit", () => {
  const pending = originalRow("large");
  pending.s.channels = Array.from({ length: 16 }, () => pending.s.channels[0]);
  pending.g = Array(16).fill(1.2);
  const limit = (128 * 1024 ** 2) / 4 / 16;
  pending.s.events = limit + 1;
  pending.scope.count = limit;
  const rows = [originalRow("small"), pending];
  assert.equal(editableFcsPlan(rows, editableOptions).ids.size, 2);
  pending.scope.count += 1;
  const plan = editableFcsPlan(rows, editableOptions);
  assert.equal(plan.key, "");
  assert.equal(plan.ids.size, 0);
  assert.equal(plan.reason, "size");
  assert.deepEqual([...plan.oversized], ["large"]);
  for (const zh of [false, true])
    assert.match(editableFcsHint(plan.reason, zh), /128 MiB/);
  assert.equal(editableFcsPlan([rows[0]], editableOptions).ids.size, 1);
});

test("Quick export offers only applied factors for the active gate or all events", () => {
  const s = sample("s");
  s.channels.push({ ...s.channels[0], name: "B" });
  for (const factors of [undefined, [2], [1, 1], [1, 0], [NaN, 2], [-1, 2], [Infinity, 1]]) {
    s.post_gain = factors;
    assert.equal(appliedGainExport(s), undefined);
  }
  s.post_gain = [1, 0.5];
  assert.deepEqual(appliedGainExport(s), { sample_id:"s", gate_id:null, channel:1, gains:[1, 0.5] });
  s.post_gain = [1.75, 0.625];
  assert.deepEqual(appliedGainExport(s, s.gates[0]), { sample_id:"s", gate_id:"p", channel:0, gains:[1.75, 0.625] });
  s.compensation_control = true;
  assert.equal(appliedGainExport(s), undefined);
});

test("detailed event export choices require the exact workspace, command, scope and analysis", () => {
  const a = sample("a"), b = sample("b");
  a.post_gain = [1.75];
  const workspace = { samples: [a, b], active_id: a.id } as Workspace;
  const source: ExportScope = { ids: ["a", "b"], object: null, kind: "fcs31" };
  const choices = { gate: '["P1"]', raw: false, post: true, fields: ["work:Batch", "source:Lot"] };
  const aliases = new Map();
  const read = () => lastExport(workspace, source, aliases);
  rememberExport(workspace, source, aliases, choices);
  assert.deepEqual(read(), choices);
  assert.equal(lastExport(structuredClone(workspace), source, aliases), undefined);
  assert.equal(lastExport(workspace, source, new Map()), undefined);
  for (const change of [
    { ids: ["b", "a"] }, { ids: ["a"] }, { ids: ["a", "a"] }, { ids: ["a", "absent"] },
    { object: undefined }, { object: "specimen" }, { kind: "csv" as const },
  ]) assert.equal(lastExport(workspace, { ...source, ...change }, aliases), undefined);
  a.post_gain[0] = 1.5;
  assert.equal(read(), undefined);
  a.post_gain[0] = 1.75;
  a.gates[0].count = 12;
  assert.equal(read(), undefined);
  a.gates[0].count = 78;
  b.channels[0].label = "Changed";
  assert.equal(read(), undefined);
  b.channels[0].label = "Size";
  workspace.active_id = "b";
  assert.equal(read(), undefined);
  workspace.active_id = "a";
  assert.deepEqual(read(), choices);
});

test("quick exports cannot consume or replace detailed choices, and consents are never retained", () => {
  const workspace = { samples: [sample("a")], active_id: "a" } as Workspace;
  const source: ExportScope = { ids: ["a"], kind: "fcs31" };
  const aliases = new Map();
  const fields = ["work:Batch"];
  const values = { gate: "p", raw: true, post: true, fields, includeNote: true, note: "sensitive",
    editable: true, includeKeywords: true, consent: true, folder: "private", custom: "custom name" };
  rememberExport(workspace, source, aliases, values);
  fields.push("stat:Total");
  const expected = { gate: "p", raw: true, post: false, fields: ["work:Batch"] };
  for (const quick of [
    { ids: ["a"], raw: false, post: false }, { ids: ["a"], raw: false, post: true },
    { ids: ["a"], raw: true }, { ...source, raw: true }, { ...source, gate: "p" },
  ]) {
    assert.equal(lastExport(workspace, quick, aliases), undefined);
    rememberExport(workspace, quick, aliases, undefined);
    assert.deepEqual(lastExport(workspace, source, aliases), expected);
  }
  rememberExport(workspace, source, aliases, undefined);
  assert.equal(lastExport(workspace, source, aliases), undefined);
});

test("file name selections are resolved in order and never substituted across field types", () => {
  const fields = [{ name: "K", working: true }, { name: "K", working: false }];
  assert.deepEqual(restoredNameFields(fields, ["source:K", "work:K"]), [fields[1], fields[0]]);
  assert.deepEqual(restoredNameFields(fields, ["work:K", "stat:K"]), []);
  assert.deepEqual(restoredNameFields(fields, ["source:K", "source:K"]), []);
});

test("omitted samples neither reserve the first output name nor contribute file name keywords", () => {
  const samples = [sample("one"), sample("two"), sample("three")];
  samples[0].annotations = { note: "", keywords: { First: "x" } };
  const rows = samples.map((sample, i) => ({sample, saved: false, included: i > 0}));
  const fields = samples.map(({ id }, i) => ({
    id, date: null, keywords: { Lot: ["A/1", "A:1", "A*1"][i], Run: "0", Empty: "  " },
  }));
  const keys = [{ name: "Lot", working: false }, { name: "Run", working: false }];
  const plan = () => eventNamePlan(rows, undefined, fields, defaults, keys, "", true);
  assert.deepEqual([...plan().paths], [["two", "Alpha_A_1_0.fcs"], ["three", "Alpha_A_1_0_2.fcs"]]);
  assert.deepEqual([...plan().coverage], [["source:Lot", 2], ["source:Run", 2]]);
  rows[0].included = true;
  assert.equal(plan().coverage.get("work:First"), 1);
  assert.equal(plan().paths.get("two"), "Alpha_A_1_0_2.fcs");
  rows[0].saved = true;
  assert.equal(plan().coverage.has("work:First"), false);
  assert.equal(plan().paths.has("one"), false);
  assert.equal(plan().paths.get("two"), "Alpha_A_1_0_2.fcs");
  rows.forEach((r) => r.included = false);
  assert.equal(plan().paths.size, 0);
  assert.equal(plan().coverage.size, 0);
});

test("a filtered batch with one output preserves its hierarchy without an excluded sibling's suffix", () => {
  const rows = [sample("a"), sample("b")].map((sample, i) => ({sample, saved: false, included: !!i}));
  const hierarchy = {
    name: "Synthetic", nodes: rows.map(({ sample }, i) => ({
      id: String(i), kind: "specimen", name: i ? "Group/a" : "Group:a", parent_id: null, sample_ids: [sample.id],
    })),
  } as ExperimentHierarchy;
  const prefs = { ...defaults, first: true, kind: "csv" as const };
  const { paths } = eventNamePlan(rows, hierarchy, [], prefs, [], "", true);
  assert.deepEqual([...paths], [["b", "Group_a/Alpha.csv"]]);
});

test("export path labels distinguish names containing separators from nested gates", () => {
  const s = sample("s1");
  s.gates.push(
    { ...s.gates[0], id: "literal", name: "P1 › C1", count: 59 },
    { ...s.gates[0], id: "quoted", name: '"P1 › C1"', count: 24 },
    { ...s.gates[0], id: "all", name: "All events" },
    { ...s.gates[0], id: "allZh", name: "全部事件" },
  );
  const next = sample("s2");
  next.gates[0].name = "Changed";
  const options = gateOptions([s, next], false);
  const child = gateKey(s, s.gates[1], false);
  const literal = gateKey(s, s.gates[2], false);
  assert.equal(options.get(child), "P1 › C1");
  assert.equal(options.get(literal), '"P1 › C1"');
  assert.equal(new Set(options.values()).size, options.size);
  assert.equal(options.get('["All events"]'), '"All events"');
  assert.equal(options.get('["全部事件"]'), '"全部事件"');
  assert.equal(exportScope(s, child, false, true).reason, "empty");
  assert.equal(exportScope(s, literal, false, true).count, 59);
  assert.equal(exportScope(next, child, false, true).reason, "missing");
  assert.equal(exportScope(next, child, false, false).count, 0);
});

test("single-sample duplicate paths retain unique labels, batch ambiguity never falls back", () => {
  const s = sample("s1");
  s.gates.push(
    { ...s.gates[0], id: "second" },
    { ...s.gates[0], id: "existing", name: "P1 · p" },
  );
  const options = gateOptions([s], true);
  assert.equal(new Set(options.values()).size, s.gates.length);
  assert.equal(options.get("second"), "P1 · second");
  assert.equal(options.get("existing"), "P1 · p");
  assert.equal(exportScope(s, "second", true, false).id, "second");
  const batch = gateOptions([s, sample("s2")], false);
  assert.equal(batch.size, 3);
  assert.equal(exportScope(s, '["P1"]', false, true).error, "ambiguous");
});
