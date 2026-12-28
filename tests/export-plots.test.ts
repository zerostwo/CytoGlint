import test from "node:test";
import assert from "node:assert/strict";
import { exportEntries, verifiedPlot, imagePaths } from "../src/export-plots.ts";
import type { PlotView, Workspace } from "../src/types";

function fixture() {
  return {
    samples: ["s1", "s2"].map((id) => ({
      name: "Alpha",
      id,
      location: { well: "A3" },
      plots: [
        { id: id + "b", order: 1, name: "Test", visible: false },
        { id: id + "a", order: 0, name: "test", visible: true },
      ],
    })),
    experiment_hierarchy: {
      nodes: [
        { kind: "group", id: "n1", name: "NUL", sample_ids: [] },
        {
          kind: "specimen",
          id: "n2",
          parent_id: "n1",
          name: "..//X",
          sample_ids: ["s1", "s2"],
        },
      ],
    },
  } as unknown as Workspace;
}
test("whole selection keeps minimized plots, plot order and exact report membership", () => {
  const rows = exportEntries(
    fixture(),
    { ids: ["s1", "s2"] },
    new Map([["s2", new Set(["s2a"])]]),
  );
  assert.deepEqual(
    rows.map((r) => r.plot.id),
    ["s1a", "s1b", "s2a", "s2b"],
  );
  assert.deepEqual(
    rows.filter((r) => r.report).map((r) => r.plot.id),
    ["s2a"],
  );
  assert.deepEqual(rows[1].folder, ["NUL", "..//X"]);
});
test("a report is a closed list of pairs, not a list of samples", () => {
  const item = { sampleId: "s2", plotId: "s2b" };
  const filter = { ids: ["s2"], items: [item, item] };
  const rows = exportEntries(fixture(), filter, new Map());
  assert.deepEqual(
    rows.map((r) => r.plot.id),
    ["s2b"],
  );
  assert.deepEqual(imagePaths(rows, "svg", true, false), ["Alpha_Test.svg"]);
  assert.throws(() =>
    exportEntries(
      fixture(),
      { ...filter, items: [{ ...item, plotId: "s1b" }] },
      new Map(),
    ),
  );
  assert.throws(() =>
    exportEntries(fixture(), { ids: ["deleted"] }, new Map()),
  );
  const w = fixture();
  w.samples[1].plots[0].id = "s2a";
  assert.throws(() => exportEntries(w, { ids: ["s2"] }, new Map()));
});
test("ZIP paths respect per-component byte limits, reserved names, collisions and control characters", () => {
  const rows = exportEntries(fixture(), { ids: ["s1", "s2"] }, new Map());
  const paths = imagePaths(rows, "jpeg", true, true);
  assert.equal(new Set(paths.map((p) => p.toUpperCase())).size, 4);
  assert.equal(new Set(paths.map((p) => p.split("/")[2])).size, 2);
  assert.ok(
    paths.every(
      (p) =>
        p.split("/").length === 4 &&
        !/^nul\//i.test(p) &&
        !p.includes("..") &&
        p.endsWith(".jpg"),
    ),
  );
  rows[0].sample.name = "\u202e" + "浓".repeat(256);
  const flat = imagePaths(rows, "tiff", false, false);
  assert.ok(
    flat.every(
      (p) =>
        !p.includes("/") &&
        !p.includes("\u202e") &&
        Buffer.byteLength(p) < 200 &&
        p.endsWith(".tif"),
    ),
  );
});
test("reject a changed, unavailable, cross-sample or wrongly annotated frame", () => {
  const [entry] = exportEntries(fixture(), { ids: ["s1"] }, new Map());
  const v = {
    id: "s1a",
    sample_id: "s1",
    data: { bounds: [0, 1, 0, 1] },
    gates: [],
  } as unknown as PlotView;
  assert.equal(verifiedPlot(entry, v), v);
  for (const patch of [
    { sample_id: "s2" },
    { id: "p1" },
    { data: { ...v.data, available: false } },
    { data: { ...v.data, sample_id: "s2" } },
    { data: { ...v.data, plot_id: "other" } },
    { gates: [{ owner_plot_id: "s2b" }] },
    { data: { bounds: [Infinity, 0, 0, 1] } },
  ])
    assert.throws(() => verifiedPlot(entry, { ...v, ...patch } as PlotView));
});

import { plotFrame, thumbnailFrame } from "../src/plot-frame.ts";
import { defaultFormat } from "../src/plot-format.ts";
test("minimum tile retains the same data square with or without a population or controls", () => {
  for (const height of [159, 144]) {
    const {pad, size} = plotFrame({width: 183, height}, defaultFormat, true, true);
    assert.equal(size.width - pad.left - pad.right, 98);
    assert.equal(size.height - pad.top - pad.bottom, 98);
    assert.equal(pad.top, 10);
    assert.ok(size.height <= height);
  }
});

test("image dimensions include the actual tick and title padding at the selected font size", () => {
  const box = { width: 420, height: 420 };
  const a = plotFrame(box, defaultFormat, true, true);
  assert.deepEqual([a.size.width * 3, a.size.height * 3], [1260, 1161]);
  for (const size of [6, 8, 10, 14, 20]) {
    const { pad, size: s } = plotFrame(
      box,
      { ...defaultFormat, size },
      true,
      true,
    );
    assert.equal(
      s.width - pad.left - pad.right,
      s.height - pad.top - pad.bottom,
    );
    assert.equal(s.width, 420);
    assert.equal(s.height, 387 + 2 * Math.max(0, size - 9));
  }
});

test("NCF acquisition names only contain the assigned well once", () => {
  const [r] = exportEntries(fixture(), { ids: ["s1"] }, new Map());
  r.sample.name = "Ctrl · A3 · SD 12";
  assert.deepEqual(imagePaths([r], "png", false, true), [
    "A3_Ctrl · SD 12_test.png",
  ]);
  assert.deepEqual(imagePaths([r], "png", false, false), [
    "Ctrl · SD 12_test.png",
  ]);
  r.sample.name = "Ctrl · B3 · SD 12";
  assert.equal(
    imagePaths([r], "png", false, true)[0],
    "A3_Ctrl · B3 · SD 12_test.png",
  );
});

import { saveOutputs, readOutput, type ExportRecord, type WriteOutput } from "../src/export-destination.ts";

function localOutput() {
  const store = new Map<string, string | null>();
  const opened: string[] = [], aborted: string[] = [];
  const hooks: { lock?: (name: string) => void; write?: (name: string) => void; closed?: (name: string) => void } = {};
  function folder(prefix: string) {
    return {
      async getDirectoryHandle(dir: string) { return folder(prefix + dir + "/"); },
      async getFileHandle(name: string, options?: { create: boolean }) {
        const path = prefix + name;
        if (store.get(path) === null) throw new DOMException("", "TypeMismatchError");
        if (!store.has(path) && !options?.create) throw new DOMException("", "NotFoundError");
        if (!store.has(path)) store.set(path, "");
        return {
          name, getFile: async () => new Blob([store.get(path) ?? ""]),
          async createWritable(options: {mode: string}) {
            assert.equal(options.mode, "exclusive");
            opened.push(path);
            hooks.lock?.(path);
            let value = "";
            return {
              async write(blob: Blob) { hooks.write?.(path); value = await blob.text(); },
              async close() { store.set(path, value); hooks.closed?.(path); },
              async abort() { aborted.push(path); },
            };
          },
        };
      },
    };
  }
  return { root: folder("") as unknown as FileSystemDirectoryHandle, store, hooks, opened, aborted };
}

const renderTwo = async (write: WriteOutput) => {
  await write(new Blob(["one"]));
  await write(new Blob(["two"]));
};

test("plot and PDF folder output reserves planned names and refuses occupied empty files and directories", async () => {
  const { root, store, opened } = localOutput();
  store.set("A/Test.png", "");
  store.set("A/Test_3.png", null);
  store.set("A/Test_4.png", "preserved");
  const saved: ExportRecord[] = [];
  await saveOutputs(root, ["A/Test.png", "A/Test_2.png"], new AbortController().signal, renderTwo, saved);
  assert.deepEqual(opened, ["A/Test_5.png", "A/Test_2.png"]);
  assert.equal(store.get("A/Test.png"), "");
  assert.equal(store.get("A/Test_4.png"), "preserved");
  assert.equal(await (await readOutput(root, saved[1])).blob?.text(), "two");
  store.set(saved[0].path, "ONE");
  assert.equal((await readOutput(root, saved[0])).status, "changed");
  store.delete(saved[1].path);
  assert.equal((await readOutput(root, saved[1])).status, "missing");
});

test("folder writes retain verified files on abort, race, refused close or failed readback", async () => {
  for (const issue of ["cancel", "race", "error", "corrupt"] as const) {
    const { root, hooks, store, aborted } = localOutput();
    const job = new AbortController(), saved: ExportRecord[] = [];
    if (issue === "cancel") hooks.write = name => { if (name === "b.pdf") job.abort(); };
    if (issue === "race") hooks.lock = name => { if (name === "b.pdf") store.set(name, "user"); };
    if (issue === "error") hooks.closed = name => { if (name === "b.pdf") throw Error("disk"); };
    if (issue === "corrupt") hooks.closed = name => { if (name === "b.pdf") store.set(name, "bad"); };
    await assert.rejects(saveOutputs(root, ["a.pdf", "b.pdf"], job.signal, renderTwo, saved),
      issue === "cancel" ? /AbortError/ : issue === "race" ? /collision/ : issue === "corrupt" ? /verify/ : /disk/);
    assert.deepEqual(aborted, issue === "corrupt" ? [] : ["b.pdf"]);
    assert.deepEqual(saved.map(row => row.path), ["a.pdf"]);
    assert.equal(store.get("a.pdf"), "one");
    if (issue === "race") assert.equal(store.get("b.pdf"), "user");
  }
});

test("folder output validates all paths before rendering or writing the first file", async () => {
  const { root, opened } = localOutput();
  for (const name of ["../bad.svg", "/bad.svg", "CON.txt.pdf", "bad.exe", "a.pdf/more.png", "Ａ.pdf", "a／b.png"]) {
    await assert.rejects(saveOutputs(root, ["a.pdf", name], new AbortController().signal, renderTwo, []), /invalid/);
  }
  assert.deepEqual(opened, []);
});

test("matrix thumbnails keep a square data region at every zoom and preserve title space", () => {
  for (let zoom = 20; zoom <= 100; zoom++) {
    const pixels = 4 * zoom;
    const width = Math.max(200, pixels);
    const box = { width, height: width, displayWidth: pixels, displayHeight: pixels };
    for (const size of [6, 8, 9, 10, 14, 20]) {
      const format = { ...defaultFormat, size };
      const frame = thumbnailFrame(box, format);
      const { left, top, right, bottom } = frame.pad;
      assert.deepEqual(frame.size, box);
      assert.equal(width - left - right, width - top - bottom);
      assert.ok(right >= 12);
      assert.equal(left, 70 + 2 * Math.max(0, size - 9));
      assert.equal(bottom, 58 + 3 * Math.max(0, size - 9));
      assert.ok(width - left - right >= 85);
      if (size === 8) assert.equal(width - left - right, width - 82);
    }
  }
});
