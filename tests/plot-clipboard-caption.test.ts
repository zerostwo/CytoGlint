import test from "node:test";
import assert from "node:assert/strict";
import { captionFileName, captionRows, readPlotCaption } from "../src/plot-clipboard-caption.ts";

const base = {sample: "Alias 162", title: "Overview", population: "P1", count: "2,423 events"};

test("copy with caption retains root population details without a visible row", () => {
  const tile = {
    querySelector: () => null,
    getAttribute: (key:string) => key==="data-caption-count" ? "32,271 events" :
      key==="data-caption-population" ? "All events" : null,
  } as unknown as Element;
  assert.deepEqual(captionRows(readPlotCaption(tile, "Sample")), ["Sample", "All events · 32,271 events"]);
});

test("keep projected names and visible population counts, without guessing missing fields", () => {
  assert.deepEqual(captionRows(base), ["Alias 162 · Overview", "P1 · 2,423 events"]);
  assert.deepEqual(captionRows({...base, title: "", count: ""}), ["Alias 162", "P1"]);
  assert.deepEqual(captionRows({...base, title: "", population: "", count: ""}), ["Alias 162"]);
  assert.deepEqual(captionRows({...base, population: "Base · P1", count: ""}), ["Alias 162 · Overview", "Base · P1"]);
  assert.equal(captionRows({...base, count: "Last 200 / 2,423"})[1], "P1 · Last 200 / 2,423");
});

test("whole fields already shown in the title or parent path are not repeated", () => {
  const title = "Overview · Alias 162 · All events › P1";
  assert.deepEqual(captionRows({...base, title}), [title, "2,423 events"]);
  assert.deepEqual(captionRows({...base, title: "P10 · Alias 1620"}), ["Alias 162 · P10 · Alias 1620", "P1 · 2,423 events"]);
  assert.deepEqual(captionRows({...base, title: "P1 · Alias 162", count: ""}), ["P1 · Alias 162"]);
  assert.deepEqual(captionRows({...base, sample: "重命名 · A1", title: "总览 · 重命名 · A1 · P1"}), ["总览 · 重命名 · A1 · P1", "2,423 events"]);
});

test("caption file names remain well formed with long multilingual aliases", () => {
  assert.equal(captionFileName(base, false), "Alias 162 · Overview - With caption");
  const file = captionFileName({...base, sample: "图形🔬".repeat(50)}, true);
  assert(file.endsWith("… - 图及题注"));
  assert(!/\p{Cs}/u.test(file));
  assert(Buffer.byteLength(file + ".pptx") < 240);
});
