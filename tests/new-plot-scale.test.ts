import assert from "node:assert/strict";
import test from "node:test";
import { factoryOptions, parseOptions } from "../src/analysis-options.ts";
import { gateChildPlot, scaleNewPlot, suggestedGatePlot } from "../src/new-plot-scale.ts";
import type { CreatePlotInput, Gate, PlotState } from "../src/types";

const input: CreatePlotInput = {
  sample_id: "s1",
  kind: "scatter",
  axis_initialization: "references",
  parameter_selection: "height",
};
const plot = (
  x: number,
  y: number,
  kind: PlotState["kind"] = "scatter",
  pop: string | null = null,
): PlotState => ({
  id: "p1",
  name: "Primary",
  visible: true,
  order: 0,
  kind,
  population_gate_id: pop,
  selected_gate_id: null,
  settings: {
    x,
    y,
    x_transform: { type: "asinh", cofactor: 150 },
    y_transform: { type: "linear" },
    max_points: 321,
  },
});
const sample = (names: string[], plots: PlotState[] = []) => ({
  id: "s1",
  plots,
  active_plot_id: "p1",
  gates: [{ id: "g19" }, { id: "g3" }] as Gate[],
  channels: names.map((name) => ({ name, label: "FSC-A", range: 262144 })),
});

function panel(labels: string[]) {
  const scatter = { ...plot(1, 0), axis_ranges: { x: [0, 55], y: [5, 45] } } as PlotState;
  const pulse = { ...plot(0, 2, "density", "g19"), id: "p2" };
  const s = sample(["FSC-A","SSC-A","FSC-H",...labels.map((_,i) => "FL"+i+"-A")], [scatter,pulse]);
  s.channels.forEach((c,i) => c.label = labels[i - 3] ?? "");
  Object.assign(s.gates[0], { owner_plot_id: "p1", parent_id: null });
  Object.assign(s.gates[1], { owner_plot_id: "p2", parent_id: "g19" });
  return s;
}

test("gate axis suggestions are enabled by default and can be disabled independently", () => {
  assert.equal(parseOptions({}).suggestGateAxes, true);
  assert.equal(parseOptions({ suggestGateAxes: "false" }).suggestGateAxes, true);
  assert.equal(parseOptions({ suggestGateAxes: false }).suggestGateAxes, false);
});

test("suggestions continue the selected branch and only reuse ranges for the same channel", () => {
  const s = panel(["IFNG", "CD45RA", "CD45RO", "CD3", "CD45"]);
  const first = { ...s, plots: [s.plots[0]] };
  const before = structuredClone(s);
  const pulse = suggestedGatePlot(first, "g19", "scatter", "area", "logicle")!;
  assert.equal(pulse.population_gate_id, "g19");
  assert.deepEqual(pulse.settings, {
    x: 0, y: 2, x_transform: { type: "linear" }, y_transform: { type: "linear" }, max_points: 321,
  });
  assert.deepEqual(pulse.axis_ranges, { x: [5,45], y: null });
  const marker = suggestedGatePlot(s, "g3", "contour", "area", "logicle")!;
  assert.equal(marker.population_gate_id, "g3");
  assert.equal(marker.kind, "contour");
  assert.deepEqual(marker.settings, {
    x: 7, y: 1, x_transform: { type: "logicle", t: 262144, w: .5, m: 4.5, a: 0 },
    y_transform: { type: "linear" }, max_points: 321,
  });
  assert.deepEqual(marker.axis_ranges, { x: null, y: null });
  assert.equal(scaleNewPlot(marker, s, "linear"), marker);
  const auto = suggestedGatePlot(s,"g3",undefined,"height","auto")!;
  assert.equal(auto.axis_initialization, "references");
  assert.equal(auto.axis_ranges, undefined);
  assert.deepEqual(s, before);
});

test("recommendations skip missing, hidden, conflicting and functional markers and avoid repeats", () => {
  const recommend = (s: ReturnType<typeof panel>) => suggestedGatePlot(s,"g3",undefined,"height","log10");
  const ambiguous = panel(["CD45", "CD45", "CD45RA", "CD45RO", "CD45.1", "IFNG", "CD45/IFNG", "CD86"]);
  assert.equal(recommend(ambiguous), undefined);
  const s = panel(["IFNG", "CD45RA", "NK1.1", "CD45"]);
  assert.equal(recommend(Object.assign(structuredClone(s),{hidden_channel_indices:[6]}))?.settings?.x, 5);
  assert.equal(recommend(Object.assign(structuredClone(s),{unavailable_channels:{6:"missing"}}))?.settings?.x, 5);
  assert.equal(suggestedGatePlot(s,"g3","histogram","height","log10"),undefined);
  assert.equal(suggestedGatePlot(s,"missing","density","height","log10"),undefined);
  s.plots.push({ ...plot(1,6,"scatter","other-branch"), id:"p3" });
  assert.equal(recommend(s)?.settings?.x,6);
  s.plots[2].population_gate_id = "g3";
  assert.equal(recommend(s)?.settings?.x,5);
  s.plots.push({ ...plot(5,1,"density","g3"), id:"p4" });
  assert.equal(recommend(s),undefined);
  assert.deepEqual(gateChildPlot(s,"g3","density","height")?.settings,s.plots[1].settings);
});

test("only an unambiguous A/H detector pair can use the preferred measurement", () => {
  const s = panel(["CD45", "CD45", "CD4"]);
  s.channels[4].name = "FL0-H";
  assert.equal(suggestedGatePlot(s,"g3","scatter","area","linear")?.settings?.x, 3);
  assert.equal(suggestedGatePlot(s,"g3","scatter","height","linear")?.settings?.x, 4);
  s.channels[4].name = "FL1-H";
  assert.equal(suggestedGatePlot(s,"g3","scatter","height","linear")?.settings?.x, 5);
});

test("fresh and missing defaults use Bi while saved choices including Auto survive a reload", () => {
  assert.equal(factoryOptions.fluorescenceScale, "logicle");
  assert.equal(parseOptions({decimals: 3}).fluorescenceScale, "logicle");
  for (const bad of [null, "none", false, "asinh", undefined])
    assert.equal(parseOptions({ fluorescenceScale: bad }).fluorescenceScale, "logicle");
  for (const scale of ["auto", "linear", "log10", "logicle"])
    assert.equal(parseOptions({ fluorescenceScale: scale }).fluorescenceScale, scale);
});

test("factory Bi applies only to ordinary new fluorescence axes and preserves all donor settings", () => {
  const scale = factoryOptions.fluorescenceScale;
  const donor: PlotState = { ...plot(0, 1), axis_ranges: { x: [-20, 30000], y: [0, 12000] } };
  const s = sample(["FL1-H", "FL2-H", "FL3-H"], [donor]);
  const before = structuredClone(s);
  const bi = { type: "logicle", t: 262144, w: 0.5, m: 4.5, a: 0 };
  for (const kind of ["scatter", "density", "contour", "histogram"] as const) {
    const request = { ...input, kind, population_gate_id: "g3" };
    const out = scaleNewPlot(request, s, scale);
    assert.deepEqual(out.settings?.x_transform, bi);
    assert.deepEqual(out.settings?.y_transform, kind === "histogram" ? { type: "linear" } : bi);
    assert.equal(out.population_gate_id, "g3");
    assert.equal(out.kind, kind);
  }
  assert.deepEqual(s, before);
  assert.equal(scaleNewPlot(input, sample(["FS-A", "SS-A"]), scale).settings?.x_transform.type, "linear");
  for (const names of [["Time", "Width"], ["MFI-H", "MFI-A"], ["FSC-H", "SSC-H"]])
    assert.equal(scaleNewPlot(input, sample(names), scale), input);
});

test("Auto preserves references, factory settings leave templates, fit hosts, spectra and other owners intact", () => {
  const s = sample(["FL1-H", "FL2-H"]);
  assert.equal(scaleNewPlot(input, s, "auto"), input);
  for (const original of [
    { ...input, kind: "spectrum" as const },
    { ...input, settings: plot(0, 1).settings },
    { ...input, axis_ranges: null },
    { ...input, axis_ranges: { x: [20, 500] as [number, number], y: null } },
    { ...input, kind: "histogram" as const, axis_initialization: "explicit" as const, settings: plot(1, 0).settings },
    { ...input, sample_id: "s2" },
    { ...input, parameter_selection: undefined },
  ])
    for (const scale of [factoryOptions.fluorescenceScale, "log10"] as const)
      assert.equal(scaleNewPlot(original, s, scale), original);
});

test("new plots choose unused height or area pairs, retain parent gate and preserve existing plots", () => {
  const names = ["FSC-H", "SSC-H", "BL1-H", "BL2-H", "BL3-H", "BL1-A", "BL2-A"];
  const s = sample(names, [plot(1, 0), { ...plot(3, 2, "contour", "g3"), visible: false }]);
  const before = structuredClone(s);
  for (const kind of ["scatter", "density", "contour"] as const) {
    const out = scaleNewPlot({ ...input, kind }, s, "log10");
    assert.deepEqual(out.settings, {
      x: 2,
      y: 4,
      x_transform: { type: "log10" },
      y_transform: { type: "log10" },
      max_points: 321,
    });
    assert.equal(out.population_gate_id, "g3");
    assert.equal(out.axis_initialization, "explicit");
    assert.equal(Object.hasOwn(out, "parameter_selection"), false);
  }
  const area = scaleNewPlot(
    { ...input, parameter_selection: "area", population_gate_id: null },
    s,
    "logicle",
  );
  assert.deepEqual(
    [area.settings?.x, area.settings?.y, area.settings?.x_transform.type, area.population_gate_id],
    [5, 6, "logicle", null],
  );
  assert.deepEqual(s, before);
});

test("unavailable and hidden parameters are skipped and count/scatter axes never use fluorescence defaults", () => {
  const s = sample(["FSC-A", "SSC-A", "Time", "FL1-A", "FL2-A", "FL3-A", "FL4-A"]);
  assert.equal(scaleNewPlot(input, s, "logicle"), input);
  const hist = { ...input, kind: "histogram" as const };
  assert.equal(scaleNewPlot(hist, s, "log10"), hist);
  const target = {
    ...s,
    plots: [plot(0, 1), plot(0, 1, "histogram"), plot(1, 0, "histogram")],
    hidden_channel_indices: [3],
    unavailable_channels: { 4: "missing" },
  };
  const out = scaleNewPlot(hist, target, "logicle");
  assert.equal(out.settings?.x, 5);
  assert.equal(out.settings?.x_transform.type, "logicle");
  assert.equal(out.settings?.y_transform.type, "linear");
  assert.equal(out.population_gate_id, "g19");
  const linear = scaleNewPlot({ ...input, population_gate_id: "g3" }, target, "linear");
  assert.deepEqual(
    [linear.settings?.x, linear.settings?.y, linear.settings?.x_transform.type, linear.population_gate_id],
    [5, 6, "linear", "g3"],
  );
});

test("a mixed fallback pair starts scatter on Linear even with a nonlinear donor", () => {
  const s = sample(["FSC-A", "FL1-A"], [plot(0, 1)]);
  const out = scaleNewPlot(input, s, "log10");
  assert.equal(out.settings?.x_transform.type, "linear");
  assert.equal(s.plots[0].settings.x_transform.type, "asinh");
  assert.equal(out.settings?.y_transform.type, "log10");
});

test("an explicit gate child follows its owner, not the active plot or channel preferences", () => {
  const donor: PlotState = {
    ...plot(3, 2, "contour"), id: "p9", contour_percent: 2, show_outliers: false,
    axis_ranges: { x: [-20, 40000], y: [8, 300] },
  };
  const s = sample(["FSC-A", "SSC-A", "FL1-H", "FL2-H"], [donor, plot(0, 1)]);
  Object.assign(s.gates[1], { owner_plot_id: "p9" });
  const before = structuredClone(s);
  const child = gateChildPlot(s, "g3", undefined, "area")!;
  assert.deepEqual(child, {
    sample_id: "s1", population_gate_id: "g3", kind: "contour", settings: donor.settings,
    axis_ranges: donor.axis_ranges, axis_initialization: "explicit", contour_percent: 2, show_outliers: false,
  });
  assert.equal(scaleNewPlot(child, s, "log10"), child);
  assert.equal(scaleNewPlot(child, s, factoryOptions.fluorescenceScale), child);
  assert.deepEqual(gateChildPlot(s, "g3", "density", "height")!.settings, donor.settings);
  assert.deepEqual(gateChildPlot(s, "g3", "histogram", "height")!.axis_ranges,
    { x: [-20, 40000], y: null });
  assert.deepEqual(s, before);
});

test("histograms retain count limits only on histograms and resolve a distinct dormant y for 2-D", () => {
  const donor: PlotState = {
    ...plot(1, 1, "histogram"), axis_ranges: { x: [2, 90], y: [1, 400] },
  };
  const s = sample(["FSC-A", "FL1-H", "FL2-H"], [donor]);
  Object.assign(s.gates[1], { owner_plot_id: donor.id });
  const hist = gateChildPlot(s, "g3", undefined, "area")!;
  assert.equal(hist.kind, "histogram");
  assert.deepEqual(hist.axis_ranges, donor.axis_ranges);
  assert.deepEqual(hist.settings, donor.settings);
  const other = gateChildPlot({ ...s, hidden_channel_indices: [0] }, "g3", "scatter", "area")!;
  assert.deepEqual(other.axis_ranges, { x: [2, 90], y: null });
  assert.deepEqual(other.settings, { ...donor.settings, y: 2, y_transform: { type: "logicle", t:262144, w:0.5, m:4.5, a:0 } });
  assert.equal(gateChildPlot({ ...s, hidden_channel_indices: [0, 2] }, "g3", "density", "area"), undefined);
  donor.settings.y = 2;
  assert.equal(gateChildPlot(s, "g3", "density", "area")!.settings!.y_transform.type, "logicle");
  donor.settings.y = 0;
  assert.equal(gateChildPlot({ ...s, hidden_channel_indices: [0] }, "g3", "contour", "area")!.settings!.y, 2);
});

test("ownerless logic uses automatic axes, unavailable and stale sources cannot create children", () => {
  const donor = plot(1, 0);
  const s = sample(["FSC-A", "FL1-H"], [donor]);
  Object.assign(s.gates[0], { logic: { op: "not", left_id: null, right_id: "g3" } });
  assert.deepEqual(gateChildPlot(s, "g19", "histogram", "area"), {
    sample_id: "s1", population_gate_id: "g19", kind: "histogram", parameter_selection: "area",
    axis_initialization: "references",
  });
  assert.equal(gateChildPlot(s, "missing", "density", "height"), undefined);
  Object.assign(s.gates[1], { owner_plot_id: "missing" });
  assert.equal(gateChildPlot(s, "g3", "density", "height"), undefined);
  Object.assign(s.gates[1], { owner_plot_id: donor.id, available: false });
  assert.equal(gateChildPlot(s, "g3", undefined, "height"), undefined);
});

test("axis captions retain pulse and gain, disambiguate duplicate stains, and keep scatter independent of labels", async () => {
  const {plotChannelLabel,parameterTransform} = await import("../src/axis-channel.ts");
  const channels = [
    ["BL1-A","FITC CD11b"],["BL2-H","PE Arg1"],["BL2-W","PE Arg1"],["RL1-A",""],
    ["FSC-H","FITC CD11b"],["SSC-A","APC"],["PE-A","Arg1"],["FL4-A","FL4-A · APC CD45"],
    ["BL3-A","CD8"],["VL1-A","CD8"],["FL1-H",""],["FL1-H",""],
  ].map(([name,label])=>({name,label,range:262144}));
  const before = structuredClone(channels);
  assert.deepEqual(channels.map((_,i)=>plotChannelLabel(channels,i)), [
    "FITC CD11b · A","PE Arg1 · H","PE Arg1 · W","RL1-A","FSC-H","SSC-A","PE Arg1 · A",
    "APC CD45 · A","CD8 · A (BL3-A)","CD8 · A (VL1-A)","FL1-H #11","FL1-H #12",
  ]);
  assert.equal(plotChannelLabel(channels,0,1.5),"FITC CD11b · A*");
  assert.deepEqual(channels,before);
  for (const name of ["BL2-A","BL2-W","PE-H","RL1-Height"])
    assert.equal(parameterTransform(name,"logicle")?.type,"logicle");
  for (const name of ["FSC-H","SSC-A","BSSC-H","FS-A","Time"])
    assert.equal(parameterTransform(name,"logicle")?.type,"linear");
});

test("nonlinear scatter donors are unchanged and never force a new scatter axis to Bi", () => {
  const s = sample(["FSC-A","SSC-A"], [plot(0,1)]);
  const before = structuredClone(s);
  const settings = scaleNewPlot(input,s,"logicle").settings!;
  assert.equal(settings.x_transform.type,"linear");
  assert.equal(settings.y_transform.type,"linear");
  assert.deepEqual(s,before);
});
