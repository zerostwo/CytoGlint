import test from "node:test";
import assert from "node:assert/strict";
import {
  archiveReports,
  changeReports,
  readReports,
  reportState,
  travelReports,
} from "../src/report-library.ts";
import {
  presentationFor,
  serializePresentation,
  splitPresentation,
  embedPresentation,
  boundPresentation,
} from "../src/project-presentation.ts";
import { automaticLayout, reportItem } from "../src/report-layout.ts";
import { reportGateKey, reportPlotKey } from "../src/report-bindings.ts";
import type { Workspace } from "../src/types";

const workspace = {
  samples: ["s1", "s2", "s3"].map((id, i) => ({
    id,
    events: 100 + i,
    channels: [{ name: "C", label: "A" }],
    statistical_keywords: { sample: "never persist computed text" },
  })),
} as unknown as Workspace;
function sheet(id: string) {
  const doc = automaticLayout([reportPlotKey(id, "p1")], 1, 2);
  doc.header = "{sample} {well}";
  doc.footer = "p{page} / {pages}";
  doc.pages[0].push(reportItem("gates", { gateRows: [reportGateKey(id, "g1", null)] }));
  return doc;
}
const all = new Map(["s1", "s2", "s3"].map((id) => [id, sheet(id)]));
const ids = new Set(all.keys());

test("report projects restore exact owner references, stripping transient IDs, fields and unknown rows", () => {
  const docs = new Map(all);
  docs.set("s4", sheet("s4"));
  const reports = archiveReports(workspace, docs)!;
  assert.equal(reports.items.length, 3);
  const view = presentationFor(workspace, { reports })!;
  const raw = embedPresentation('{"format":"project","values":[1.0111,2]}', view);
  assert.doesNotMatch(raw, /never persist/);
  const result = splitPresentation(raw);
  assert.equal(result.text, '{"format":"project","values":[1.0111,2]}');
  const restored = readReports(workspace, boundPresentation(workspace, result.presentation)!.reports);
  assert.equal(restored.skipped, 0);
  assert.deepEqual(archiveReports(workspace, restored.docs), reports);
  assert.notEqual(restored.docs.get("s1")!.pages[0][0].id, docs.get("s1")!.pages[0][0].id);
  assert.equal(
    boundPresentation({ ...workspace, samples: [...workspace.samples].reverse() }, view),
    undefined,
  );
});
test("invalid references cannot adopt another sample's plots or gate selections", () => {
  const raw = archiveReports(workspace, all)!;
  raw.items[0].layout.pages[0][0].text = reportPlotKey("s2", "p1");
  raw.items[1].layout.pages[0].at(-1)!.gateRows = [reportGateKey("s1", "g1", null)];
  const result = readReports(workspace, raw);
  assert.equal(result.skipped, 2);
  assert.deepEqual([...result.docs.keys()], ["s3"]);
});
test("reject duplicate owners, malformed layouts and future formats while honoring valid siblings", () => {
  const raw = archiveReports(workspace, all)!;
  raw.items[1].id = "s1";
  assert.equal(readReports(workspace, raw).skipped, 2);
  raw.items[2].layout.pages = [];
  assert.equal(readReports(workspace, raw).skipped, 3);
  assert.equal(readReports(workspace, { version: 2 }).skipped, 1);
  assert.equal(readReports(workspace, undefined).skipped, 0);
  assert.equal(archiveReports(workspace, new Map()), undefined);
});
test("one image dictionary for all samples and byte budget enforced on the complete presentation", () => {
  const img = "data:image/png;base64," + "AQ==".slice(0, 2).repeat(200000);
  const docs = new Map(
    [...ids].map((id) => {
      const doc = sheet(id);
      doc.pages[0].push(reportItem("picture", { text: img }));
      return [id, doc];
    }),
  );
  const reports = archiveReports(workspace, docs)!;
  assert.deepEqual(reports.pictures, [img]);
  const raw = serializePresentation(presentationFor(workspace, { reports })!);
  assert(raw.length < 450000);
  assert.throws(
    () => serializePresentation(presentationFor(workspace, { reports, labels: "字".repeat(250000) })!),
    /1 MiB/,
  );
  const restored = readReports(workspace, reports);
  assert.deepEqual(archiveReports(workspace, restored.docs), reports);
  reports.items[0].layout.pages[0].at(-1)!.text = "@5";
  assert.equal(readReports(workspace, reports).skipped, 1);
  reports.pictures = ["https://example.org"];
  assert.equal(readReports(workspace, reports).skipped, 3);
});
test("whole-branch undo/redo restores the original manual and automatic reports exactly", () => {
  const initial = reportState(new Map([["s1", sheet("s1")]]));
  const next = changeReports(initial, all);
  assert.equal(next.past.length, 1);
  assert.equal(travelReports(next, new Set(["s2", "s3"]), false), undefined);
  const undone = travelReports(next, ids, false)!;
  assert.deepEqual(undone.docs, initial.docs);
  assert.deepEqual(travelReports(undone, ids, true), next);
  const reset = changeReports(
    next,
    new Map([
      ["s1", undefined],
      ["s2", undefined],
    ]),
  );
  assert.deepEqual([...reset.docs.keys()], ["s3"]);
  assert.deepEqual(travelReports(reset, ids, false)!.docs, next.docs);
});
test("edits to a target invalidate the entire pending batch history, leaving unrelated reports alone", () => {
  const batch = changeReports(
    reportState(),
    new Map([
      ["s2", sheet("s2")],
      ["s3", sheet("s3")],
    ]),
  );
  const unrelated = changeReports(batch, new Map([["s1", sheet("s1")]]), true);
  assert.equal(unrelated.past.length, 1);
  assert.equal(travelReports(unrelated, ids, false)!.docs.size, 1);
  const edited = changeReports(unrelated, new Map([["s2", sheet("s2")]]), true);
  assert.equal(edited.past.length, 0);
  assert.equal(travelReports(edited, ids, false), undefined);
  assert.equal(edited.docs.size, 3);
});
