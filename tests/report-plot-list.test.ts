import assert from "node:assert/strict";
import test from "node:test";
import { reportPlotKey } from "../src/report-bindings.ts";
import type { ReportItem } from "../src/report-layout.ts";
import type { Workspace } from "../src/types";
import { currentReportPlots, layoutPlots, rememberReportPlots, reportPlotIds } from "../src/report-plot-list.ts";

const a = { sampleId: "s1", plotId: "p1" },
  b = { sampleId: "s1", plotId: "p2" },
  other = { sampleId: "s2", plotId: "p1" };
function workspace(): Workspace {
  const samples = ["s1", "s2"].map((id) => ({
    id,
    name: "Identical names",
    events: 12,
    original_channels: [{ name: "A", range: 100 }],
    plots: ["p1", "p2"].map((id) => ({
      id,
      name: "Plot",
      kind: "scatter",
      visible: true,
      population_gate_id: "g1",
    })),
    gates: [{ id: "g1", available: true }],
  }));
  return {
    samples,
    active_id: "s1",
    plot_views: samples.flatMap((s) =>
      s.plots.map(({ id }) => ({ id, sample_id: s.id, data: { sample_id: s.id, plot_id: id } })),
    ),
  } as unknown as Workspace;
}
test("layout includes only captured plots across pages and appended samples", () => {
  const owner = (id: string) => ({
    sample: { id },
    plots: ["p1", "p2"].map((plotId) => ({
      key: reportPlotKey(id, plotId),
      source: { sample: { id }, plot: { id: plotId } },
    })),
  });
  const item = (id: string, plotId: string, kind: ReportItem["kind"] = "plot") =>
    ({ kind, text: reportPlotKey(id, plotId) }) as ReportItem;
  const result = layoutPlots([
    {
      owner: owner("s1"),
      doc: {
        pages: [
          [
            item("s1", "p2"),
            item("s1", "p1", "plotStats"),
            item("s1", "p1", "fit"),
            item("s1", "p1", "picture"),
          ],
          [item("s1", "p2"), item("s1", "missing"), item("s2", "p2")],
        ],
      },
    },
    { owner: owner("s2"), doc: { pages: [[item("s2", "p1")]] } },
  ]);
  assert.deepEqual(result, [b, other]);
});
test("the session owns a separate list for each sample, independent of display order or active sample", () => {
  const session = {},
    w = workspace();
  rememberReportPlots(session, w, "layout", ["s1", "s2"], [b, other, b]);
  w.active_id = "s2";
  w.samples.reverse();
  for (const s of w.samples) {
    s.plots.reverse();
    s.plots[0].name = "Renamed";
  }
  assert.deepEqual(
    reportPlotIds(session, w),
    new Map([
      ["s1", new Set(["p2"])],
      ["s2", new Set(["p1"])],
    ]),
  );
  assert.equal(reportPlotIds({}, w).size, 0);
  const mutable = reportPlotIds(session, w);
  mutable.get("s1")?.add("p1");
  assert.deepEqual([...reportPlotIds(session, w).get("s1")!], ["p2"]);
});
test("a quick preview cannot overwrite layout choices, including an intentionally empty layout", () => {
  const session = {},
    w = workspace();
  rememberReportPlots(session, w, "quick", ["s1"], [a, other]);
  assert.deepEqual(reportPlotIds(session, w), new Map([["s1", new Set(["p1"])]]));
  rememberReportPlots(session, w, "layout", ["s1"], [b]);
  rememberReportPlots(session, w, "quick", ["s1"], [a]);
  assert.deepEqual([...reportPlotIds(session, w).get("s1")!], ["p2"]);
  rememberReportPlots(session, w, "layout", ["s1"], []);
  rememberReportPlots(session, w, "quick", ["s1"], [a]);
  assert.equal(reportPlotIds(session, w).size, 0);
});
test("no fallback after deletion, wrong owner, duplicate IDs, inaccessible data or a changed source", () => {
  const session = {},
    w = workspace();
  rememberReportPlots(session, w, "sample", ["s1"], [a]);
  const cases: ((v: Workspace) => void)[] = [
    (v) => {
      v.samples[0].plots.shift();
    },
    (v) => {
      v.samples[0].events++;
    },
    (v) => {
      v.samples[0].original_channels[0].name = "Replaced";
    },
    (v) => {
      v.samples[0].plots[0].visible = false;
    },
    (v) => {
      v.samples[0].gates[0].available = false;
    },
    (v) => {
      v.plot_views[0].data.plot_id = "p2";
    },
    (v) => {
      v.plot_views[0].data.sample_id = "s2";
    },
    (v) => {
      v.plot_views[0].data.available = false;
    },
    (v) => {
      v.plot_views.push(v.plot_views[0]);
    },
    (v) => {
      v.samples.push(v.samples[0]);
    },
    (v) => {
      v.samples[0].plots.push(v.samples[0].plots[0]);
    },
  ];
  for (const mutate of cases) {
    const changed = structuredClone(w);
    mutate(changed);
    assert.equal(reportPlotIds(session, changed).size, 0);
  }
  assert.deepEqual(currentReportPlots(w, [a, a, b, other]), [a, b, other]);
});

test("removing an appended sample clears its auto list while preserving independent reports", () => {
  const session = {},
    w = workspace();
  rememberReportPlots(session, w, "layout", ["s1", "s2"], [a, other]);
  assert.equal(reportPlotIds(session, w).size, 2);
  rememberReportPlots(session, w, "layout", ["s1"], [a]);
  assert.equal(reportPlotIds(session, w).has("s2"), false);
  rememberReportPlots(session, w, "layout", ["s2"], [{ sampleId: "s2", plotId: "p2" }]);
  rememberReportPlots(session, w, "layout", ["s1", "s2"], [a, other]);
  assert.deepEqual([...reportPlotIds(session, w).get("s2")!], ["p2"]);
});

test("Project display changes keep report plot links but real plate remapping invalidates them", () => {
  const session = {}, w = workspace(), sample = w.samples[0];
  sample.location = {plate:"Source", well:"C4"};
  sample.project_plate = {id:1, name:"Panel 1"};
  rememberReportPlots(session, w, "layout", ["s1"], [a]);
  sample.project_plate = {id:2, name:"Panel 2"};
  assert.deepEqual(reportPlotIds(session, w).get("s1"), new Set(["p1"]));
  sample.location = {plate:"Other", well:"C4"};
  assert.equal(reportPlotIds(session, w).size,0);
});
