import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkedOverlay,
  choiceId,
  configuration,
  overlayAxisIssues,
  overlayGateProblem,
  overlayGateOptions,
  overlaySampleRows,
  overlayChoices,
  projectionKey,
  requestedLayers,
  type OverlayConfig,
  type OverlayRequest,
  type OverlayResponse,
} from "../src/overlay-query.ts";
import { dragShape, frame, polygon } from "../src/overlay-geometry.ts";
import type { PlotState, Sample } from "../src/types";
function fixture() {
  const plot: PlotState = {
    id: "p",
    visible: true,
    order: 0,
    kind: "scatter",
    name: "P",
    selected_gate_id: null,
    population_gate_id: null,
    settings: {
      x: 0,
      y: 1,
      max_points: 100,
      x_transform: { type: "linear" },
      y_transform: { type: "linear" },
    },
  };
  const base = {
    id: "base",
    name: "B",
    events: 150,
    channels: ["CD", "D"].map((name) => ({ name, label: "M", range: 1 })),
    plots: [plot],
    gates: [{ id: "a", name: "Keep", count: 10, parent_id: null }],
  } as Sample;
  const other = structuredClone(base);
  other.id = "second";
  other.name = "S";
  other.plots = [];
  other.channels.reverse();
  other.gates[0].id = "b";
  other.gates[0].count = 50;
  const w = { samples: [base, other], plot_views: [] };
  return { base, plot, other, w };
}
test("Overlay sources do not require projected data or a same-axis plot, and use the right source population", () => {
  const { base, plot, w, other } = fixture();
  plot.population_gate_id = "a";
  const list = overlayChoices(w, base, plot);
  assert.equal(list.length, 4);
  const second = list.find((c) => c.gateId === "b")!;
  assert.equal(second.parentCount, 50);
  assert.equal(second.plot.settings.x, 1);
  assert.equal(second.plot.settings.y, 0);
  assert.equal(second.plot.population_gate_id, "b");
  assert.equal(second.rendered, undefined);
  assert.deepEqual(requestedLayers(list, [other.id, other.id]), [choiceId(other.id, "b")]);
  other.gates[0].name = "other";
  assert.deepEqual(requestedLayers(overlayChoices(w, base, plot), [other.id]), [choiceId(other.id, null)]);
  other.gates[0].count = null;
  assert.ok(!overlayChoices(w, base, plot).some((c) => c.gateId === "b"));
  other.gates[0].name = "Keep";
  assert.deepEqual(requestedLayers(overlayChoices(w, base, plot), [other.id]), []);
});
test("cleared names remain selectable by ID but cannot auto-match other samples or imply All", () => {
  const { base, plot, w, other } = fixture();
  plot.population_gate_id = "a";
  base.gates[0].name = other.gates[0].name = "";
  const list = overlayChoices(w, base, plot);
  assert.equal(list[0].gateId, "a");
  assert.equal(list.find(c => c.gateId === "b")?.parentCount, 50);
  assert.deepEqual(requestedLayers(list, [other.id]), []);
  assert.match(overlayGateProblem(other, "", false)!, /unnamed/);
  assert.deepEqual(overlayGateOptions(overlaySampleRows(list, []), true), [
    { name: undefined, count: 0, ids: [] },
    { name: null, count: 1, ids: [choiceId(other.id, null)] },
  ]);
});

test("Ambiguous, missing marker and unavailable channels cannot be mapped; histograms ignore Y", () => {
  const { base, plot, w, other } = fixture();
  const allowed = () => overlayChoices(w, base, plot).filter((c) => c.sample === other);
  other.channels.push(other.channels[0]);
  assert.equal(allowed().length, 0);
  plot.kind = "histogram";
  assert.equal(allowed().length, 2);
  other.channels[1].label = "Different";
  assert.equal(allowed().length, 0);
  other.channels[1].label = "M";
  other.unavailable_channels = { 1: "missing" };
  assert.equal(allowed().length, 0);
  other.unavailable_channels = {};
  base.channels.push(base.channels[0]);
  assert.equal(allowed().length, 0);
});
test("Overlay query validates owner, parent denominator, channel, gate geometry and statistics", () => {
  const { base, plot, w, other } = fixture();
  const choice = overlayChoices(w, base, plot).find((c) => c.gateId === "b")!;
  const shape = dragShape("rectangle", [0, 0], [1, 1])!;
  const req: OverlayRequest = {
    base_sample_id: base.id,
    plot_id: plot.id,
    sample_id: other.id,
    gate_id: "b",
    preview: true,
    shapes: [shape],
  };
  const stat = {
    mean: 1,
    sd: 1,
    median: 1,
    p05: 1,
    p95: 1,
    geometric_mean: 1,
    cv: 0,
    count: 15,
    valid_count: 15,
  };
  const response = {
    base_sample_id: base.id,
    plot_id: plot.id,
    sample_id: other.id,
    gate_id: "b",
    parent_count: 50,
    total: 150,
    kind: "scatter",
    settings: choice.plot.settings,
    preview: {
      available: true,
      plot_id: plot.id,
      sample_id: other.id,
      population_total: 50,
      total: 150,
      points: [[1, 0.4, true]],
      shown: 1,
      bounds: [0, 2, 0, 2],
    },
    results: [{ shape, count: 15, percent_parent: 30, percent_total: 10, x: stat, y: stat }],
  } as unknown as OverlayResponse;
  assert.equal(checkedOverlay(req, choice, response), response);
  for (const patch of [
    { sample_id: base.id },
    { gate_id: null },
    { parent_count: 150 },
    { total: 50 },
    { settings: plot.settings },
    { results: [] },
    { preview: null },
  ]) {
    assert.throws(() => checkedOverlay(req, choice, { ...response, ...patch }));
  }
  for (const patch of [
    { count: 16 },
    { count: 51 },
    { percent_parent: 10 },
    { percent_total: null },
    { x: null },
    { y: { ...stat, mean: NaN } },
    { shape: { ...shape, x_min: 1 } },
  ]) {
    assert.throws(() =>
      checkedOverlay(req, choice, {
        ...response,
        results: [{ ...response.results[0], ...patch }],
      } as OverlayResponse),
    );
  }
});
test("Overlay drag uses chart coordinates, handles reverse directions and rejects degenerate shapes", () => {
  const b = frame([{ bounds: [0, 10, 0, 2] }, { bounds: [-10, 5, -3, 4] }]);
  assert.deepEqual(b.point({ x: 76, y: 24 }), [-10, 4]);
  assert.deepEqual(b.point({ x: 540, y: 300 }), [10, -3]);
  assert.deepEqual(dragShape("rectangle", [3, 5], [0, -2]), {
    type: "rectangle",
    x_min: 0,
    x_max: 3,
    y_min: -2,
    y_max: 5,
  });
  assert.deepEqual(dragShape("ellipse", [3, 4], [-3, -4]), {
    type: "ellipse",
    cx: 0,
    cy: 0,
    rx: 3,
    ry: 4,
    angle: 0,
  });
  assert.deepEqual(dragShape("range", [3, 4], [-3, 4]), { type: "range", min: -3, max: 3 });
  assert.equal(dragShape("rectangle", [3, 4], [3, -4]), undefined);
  assert.equal(
    polygon([
      [0, 0],
      [1, 1],
      [2, 2],
    ]),
    undefined,
  );
  assert.equal(
    polygon([
      [0, 0],
      [1, 0],
      [0, 2],
    ])?.type,
    "polygon",
  );
});
test("Dialog configuration is session scoped, projection-specific and contains no event arrays", () => {
  const { base, plot, w } = fixture();
  const config: OverlayConfig = {
    axisPair: plot.id,
    layers: new Map(),
    gates: new Map(),
    normalize: true,
    legend: true,
    smooth: false,
    style: "half",
    fill: "filled",
  };
  const current = configuration(w, "file-1", base, plot);
  current.save(config);
  assert.equal(configuration({}, "file-1", base, plot).read(), config);
  assert.equal(configuration({}, "file-2", base, plot).read(), undefined);
  configuration(w, undefined, base, plot).save(config);
  assert.equal(configuration(w, undefined, base, plot).read(), config);
  assert.equal(configuration({}, undefined, base, plot).read(), undefined);
  const key = projectionKey(base, plot);
  plot.settings.x_transform = { type: "asinh", cofactor: 5 };
  assert.notEqual(key, projectionKey(base, plot));
  assert.equal(configuration(w, "file-1", base, plot).read(), undefined);
});
test("Sample picker matches common gates across channel order and supports All as an explicit choice", () => {
  const { base, plot, w, other } = fixture();
  plot.population_gate_id = "a";
  const third = structuredClone(other);
  third.id = "third";
  third.gates = [{ ...third.gates[0], id: "c", name: "LYM" }];
  other.gates.push({ ...other.gates[0], id: "d", name: "LYM" });
  w.samples.push(third);
  const choices = overlayChoices(w, base, plot);
  const rows = overlaySampleRows(choices, []);
  assert.deepEqual(rows.map(row => row.choice.sample.id), ["second", "third"]);
  const options = overlayGateOptions(rows, true);
  const ids = (name?: string | null) => options.find(o => o.name === name)?.ids;
  assert.deepEqual(ids(), [choiceId(other.id, "b"), choiceId(third.id, null)]);
  assert.deepEqual(ids(null), [choiceId(other.id, null), choiceId(third.id, null)]);
  assert.deepEqual(ids("LYM"), [choiceId(other.id, "d"), choiceId(third.id, "c")]);
  assert.deepEqual(options.find(o => o.name === "Keep"), { name: "Keep", count: 1, ids: [] });
  // A prior choice must remain disabled when the remaining samples lack that name.
  assert.deepEqual(overlayGateOptions([rows[1]], true, "Keep").at(-1), { name: "Keep", count: 0, ids: [] });
});

test("Used layers block matching without concealing other available gates for the same sample", () => {
  const { base, plot, w, other } = fixture();
  plot.population_gate_id = "a";
  const used = [{ id: choiceId(other.id, "b"), color: "#123456", visible: false, opacity: 80 }];
  const choices = overlayChoices(w, base, plot);
  const rows = overlaySampleRows(choices, used);
  assert.equal(rows.length, 1);
  assert.deepEqual(overlayGateOptions(rows, true), [
    { name: undefined, count: 0, ids: [] },
    { name: null, count: 1, ids: [choiceId(other.id, null)] },
    { name: "Keep", count: 0, ids: [] },
  ]);
  assert.deepEqual(overlaySampleRows(choices, [...used, {...used[0], id: choiceId(other.id, null)}]), []);
});

test("Explicit sample gates skip ambiguous names, unavailable projections and alternative drawings", () => {
  const { base, plot, w, other } = fixture();
  plot.population_gate_id = "a";
  other.gates.push({ ...other.gates[0], id: "c", count: null, available: false });
  other.gates.push({ ...other.gates[0], id: "d", name: "Auto" });
  other.gates.push({ ...other.gates[0], id: "e", name: "All events" });
  const choices = overlayChoices(w, base, plot);
  const variant = { ...choices.at(-1)!, id: "secondary", variant: "Other drawing" };
  const rows = overlaySampleRows([...choices, variant], []);
  assert.equal(rows[0].auto, undefined);
  assert.deepEqual([...rows[0].gates.entries()], [
    [null, choiceId(other.id, null)],
    ["Auto", choiceId(other.id, "d")],
    ["All events", choiceId(other.id, "e")],
  ]);
});

test("Add Overlay includes the host's other gates, while drag matching still omits the host", () => {
  const { base, plot, w, other } = fixture();
  const choices = overlayChoices(w, base, plot);
  const layer = { id: choices[0].id, color: "#123456", visible: true, opacity: 85 };
  const rows = overlaySampleRows(choices, [layer], true);
  assert.deepEqual(rows.map(row => row.choice.sample.id), [base.id, other.id]);
  assert.equal(rows[0].auto, undefined);
  const options = overlayGateOptions(rows, false);
  assert.deepEqual(options.find(r => r.name === null), { name: null, ids: [], count: 1 });
  assert.deepEqual(options.find(r => r.name === "Keep")?.ids, [choiceId(base.id,"a"), choiceId(other.id,"b")]);
  assert.deepEqual(requestedLayers(choices, [base.id, other.id]), [choiceId(other.id, null)]);
  const used = {...layer, visible: false, id: choiceId(base.id, "a")};
  assert.deepEqual(overlaySampleRows(choices, [layer, used], true).map(r => r.choice.sample.id), [other.id]);
  base.gates.push({...base.gates[0], id:"duplicate"});
  assert.deepEqual(overlaySampleRows(overlayChoices(w, base, plot), [layer], true).map(r => r.choice.sample.id), [other.id]);
});

test("host + multiple samples require a common gate without adding a partial group", () => {
  const { base, plot, w, other } = fixture();
  plot.population_gate_id = "a";
  base.gates.push({ ...base.gates[0], id:"h2", name:"Shared" });
  other.gates.push({ ...other.gates[0], id:"s2", name:"Shared" });
  const choices = overlayChoices(w, base, plot);
  const rows = overlaySampleRows(choices, [{ id: choices[0].id, color:"#fff", visible:true, opacity:85 }], true);
  const options = overlayGateOptions(rows, true);
  assert.deepEqual(options.find(r => r.name === undefined)?.ids, []);
  assert.deepEqual(options.find(r => r.name === "Keep")?.ids, []);
  assert.deepEqual(options.find(r => r.name === "Shared")?.ids, [choiceId(base.id, "h2"), choiceId(other.id, "s2")]);
  assert.deepEqual(options.find(r => r.name === null)?.ids, [choiceId(base.id, null), choiceId(other.id, null)]);
});

test("Overlay diagnostics follow exact detector, marker and axis matches", () => {
  const {base, other, plot, w} = fixture();
  const issues = () => overlayAxisIssues(base,plot,other,false);
  const visible = () => overlayChoices(w,base,plot).some(c=>c.sample.id===other.id);
  assert.deepEqual(issues(), []);
  assert.ok(visible());
  other.channels[0].name = "not D";
  assert.deepEqual(issues(), ["Y · D · missing channel"]);
  assert.ok(!visible());
  plot.kind="histogram";
  assert.deepEqual(issues(), []);
  assert.ok(visible());
  other.channels[1].label="alternate";
  assert.deepEqual(overlayAxisIssues(base,plot,other,true), ["X · CD · 标记不匹配"]);
  assert.ok(!visible());
  other.channels[1].label="M";
  other.channels.push({...other.channels[1]});
  assert.deepEqual(issues(), ["X · CD · ambiguous channel"]);
  assert.ok(!visible());
  other.channels.pop();
  other.unavailable_channels = {1:"missing"};
  assert.deepEqual(issues(), ["X · CD · unavailable channel"]);
  assert.ok(!visible());
  base.channels[0].name="";
  assert.deepEqual(issues(), ["X · unnamed · unnamed channel"]);
});

test("Overlay diagnostics distinguish unavailable, absent and duplicate parent names", () => {
  const {other} = fixture();
  assert.equal(overlayGateProblem(other,null,true),undefined);
  assert.equal(overlayGateProblem(other,"Absent",true),undefined);
  assert.equal(overlayGateProblem(other,"Keep",true),undefined);
  other.gates[0].count=151;
  assert.equal(overlayGateProblem(other,"Keep",true),"门不可用 · Keep");
  other.gates[0].count=15;
  other.gates[0].available=false;
  assert.equal(overlayGateProblem(other,"Keep",false),"Gate unavailable · Keep");
  other.gates.push({...other.gates[0],id:"dup",available:true});
  assert.equal(overlayGateProblem(other,"Keep",false),"Duplicate gate · Keep");
});
