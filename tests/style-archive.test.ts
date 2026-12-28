import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultFormat, type PlotFormat } from "../src/plot-format.ts";
import {
  archiveAppearance,
  archiveGateStyles,
  blackGateDefaults,
  archiveTables,
  restoreAppearance,
  restoreGateStyles,
  restoreTables,
  tableKey,
  type TableLayout,
  type PlotAppearance,
} from "../src/style-archive.ts";
import type { Workspace } from "../src/types";

const workspace = {
  samples: [
    {
      id: "s1",
      plots: [
        { id: "p1", kind: "scatter" },
        { id: "p2", kind: "density" },
        { id: "spec", kind: "spectrum" },
      ],
      gates: [{ id: "g1" }, { id: "g2", parent_id: "g1" }, { id: "g3" }],
    },
    { id: "s2", plots: [{ id: "p3", kind: "histogram" }], gates: [{ id: "g4" }] },
  ],
} as unknown as Workspace;
const format: PlotFormat = {
  ...defaultFormat,
  gradient: "gray",
  grid: true,
  opacity: 85,
  title: true,
  digits: 3,
  objects: { xTicks: { italic: true, text: "#EfD321" }, title: { font: "PingFang SC", bold: true } },
};
const style = { color: "#a0B619", percent: false, colorMembers: true, name: false };

test("black gate defaults apply to all new regions, preserve explicit colors and survive reopening", () => {
  const before = structuredClone(workspace);
  before.samples[0].gates = before.samples[0].gates.slice(0,1);
  before.samples[1].gates = [];
  const original = new Map([
    ["s1", new Map<string, { color?: string; percent?: boolean }>([["g1", style], ["g2", {percent: false}]])],
    ["s2", new Map([["g4", style]])],
  ]);
  const next = blackGateDefaults(original, before, workspace);
  assert.equal(next.get("s1")!.get("g1"), style);
  assert.deepEqual(next.get("s1")!.get("g2"), {percent: false, blackOnCreate: true});
  assert.deepEqual(next.get("s1")!.get("g3"), {blackOnCreate: true});
  assert.equal(next.get("s2")!.get("g4"), style);
  assert.deepEqual(original.get("s1")!.get("g2"), {percent: false});
  assert.equal(original.get("s1")!.has("g3"), false);
  const restored = restoreGateStyles(roundtrip(archiveGateStyles(workspace, next, new Map())), workspace);
  assert.deepEqual(restored.styles, next);
  assert.deepEqual(blackGateDefaults(original, workspace, workspace), original);
});
const layout = { fields: ["parent", "x.p97.5", "y.mean", "absolute"], open: true };
const baseKey = tableKey("s1", "p1", false);
function roundtrip<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

test("no blank archives for defaults, reset styles, deleted owners or unsupported plots", () => {
  assert.equal(
    archiveAppearance(
      workspace,
      new Map([
        ["deleted", { format }],
      ]),
    ),
    undefined,
  );
  assert.equal(
    archiveGateStyles(
      workspace,
      new Map([
        [
          "s1",
          new Map<string, Partial<typeof style>>([
            ["g1", {}],
            ["deleted", style],
          ]),
        ],
      ]),
      new Map([
        ["s1", []],
        ["s2", ["deleted"]],
      ]),
    ),
    undefined,
  );
  assert.equal(
    archiveTables(
      workspace,
      new Map([
        [tableKey("s1", "spec", false), layout],
        [tableKey("s2", "p1", false), layout],
      ]),
    ),
    undefined,
  );
  for (const restore of [restoreAppearance, restoreGateStyles, restoreTables]) {
    assert.equal(restore(undefined, workspace).invalid, 0);
    for (const v of [
      null,
      0,
      true,
      [],
      {},
      { version: 2, plots: [], tables: [], gates: [], priorities: [] },
      { version: 1, plots: "invalid" },
    ])
      assert.equal(restore(v, workspace).invalid, 1);
  }
});

test("spectra retain per-plot appearance and previous palette without gaining ordinary statistics tables", () => {
  const value = { format, previous: "viridis" as const };
  const overrides = new Map([["spec", value]]);
  const saved = roundtrip(archiveAppearance(workspace, overrides));
  assert.deepEqual(saved, {version:1, plots:[{sample:"s1",plot:"spec",...value}]});
  assert.deepEqual(restoreAppearance(saved, workspace), {custom:overrides, invalid:0});
  assert.equal(archiveTables(workspace,new Map([[tableKey("s1","spec",false),layout]])),undefined);
});

test("plot overrides and previous non-gray palette round trip without inheriting unrelated preferences", () => {
  const overrides = new Map<string, PlotAppearance>([
    ["p2", { format, previous: "viridis" }],
    ["deleted", { format }],
  ]);
  const raw = archiveAppearance(workspace, overrides)!;
  assert.deepEqual(
    raw.plots.map(({ sample, plot }) => [sample, plot]),
    [["s1", "p2"]],
  );
  const loaded = restoreAppearance(roundtrip(raw), workspace);
  assert.equal(loaded.invalid, 0);
  assert.deepEqual(loaded.custom.get("p2"), overrides.get("p2"));
  assert.deepEqual(archiveAppearance(workspace, loaded.custom), raw);
  raw.plots[0].format.objects!.title!.bold = false;
  assert.equal(format.objects!.title!.bold, true);
  assert.equal(loaded.custom.get("p2")?.format.objects!.title!.bold, true);
});

test("strict plot schema does not sanitize imported colors, unknown style keys or invalid bindings into defaults", () => {
  const row = { sample: "s1", plot: "p2", format };
  const invalidRows = [
    ...[
      { font: "unknown" },
      { point: "red" },
      { digits: 2.5 },
      { size: 99 },
      { opacity: NaN },
      { labels: 0 },
      { grid: "false" },
      { objects: { xTicks: { size: 201 } } },
      { objects: { title: { font: "url()" } } },
      { objects: { extra: { bold: true } } },
      { objects: { title: { size: 8, css: "x" } } },
      { gradient: "constructor" },
      JSON.parse('{"__proto__":{"grid":true}}'),
    ].map((patch) => ({ ...row, format: { ...format, ...patch } })),
    { ...row, format: {} },
    { ...row, previous: "gray" },
    { ...row, previous: "__proto__" },
    { ...row, format: defaultFormat, previous: "viridis" },
    { ...row, sample: "s2" },
    { ...row, sample: "s2", plot: "spec" },
    { ...row, plot: "gone" },
    { ...row, epoch: 1 },
    null,
  ];
  const raw = { version: 1, plots: [...invalidRows, row, { ...row, format: defaultFormat }] };
  const loaded = restoreAppearance(raw, workspace);
  assert.equal(loaded.invalid, invalidRows.length + 1);
  assert.deepEqual([...loaded.custom], [["p2", { format }]]);
});

test("gate priority is complete after deletions and additions and cannot target gates in another sample", () => {
  const raw = archiveGateStyles(
    workspace,
    new Map([
      [
        "s1",
        new Map([
          ["g2", style],
          ["g4", style],
        ]),
      ],
    ]),
    new Map([["s1", ["g1", "g2", "deleted"]]]),
  )!;
  assert.deepEqual(raw.gates, [{ sample: "s1", gate: "g2", style }]);
  assert.deepEqual(raw.priorities, [{ sample: "s1", order: ["g3", "g1", "g2"] }]);
  const loaded = restoreGateStyles(roundtrip(raw), workspace);
  assert.equal(loaded.invalid, 0);
  assert.deepEqual(archiveGateStyles(workspace, loaded.styles, loaded.orders), raw);
  const bad = [
    { color: "#fff" },
    { color: "rgb(0,0,0)" },
    { percent: 0 },
    { name: "1" },
    { colorMembers: null },
    { blackOnCreate: "true" },
    { id: "g1" },
    {},
  ];
  const badOrders = [["g1", "g2"], ["g1", "g1", "g3"], ["g4", "g2", "g1"], [], ["g3", "g2", 1]];
  const checked = restoreGateStyles(
    {
      version: 1,
      gates: [
        ...bad.map((style) => ({ sample: "s1", gate: "g1", style })),
        { sample: "s2", gate: "g1", style },
        ...raw.gates,
        ...raw.gates,
      ],
      priorities: [
        ...badOrders.map((order) => ({ sample: "s1", order })),
        ...raw.priorities,
        ...raw.priorities,
      ],
    },
    workspace,
  );
  assert.equal(checked.invalid, bad.length + badOrders.length + 3);
  assert.deepEqual(checked.styles, loaded.styles);
  assert.deepEqual(checked.orders, loaded.orders);
});

test("statistics field order, percentile and open state are separate for standalone and overlay", () => {
  const layouts = new Map<string, TableLayout>([
    [baseKey, layout],
    [tableKey("s1", "p1", true), { fields: ["x.median", "count"], open: false }],
    [tableKey("s2", "p3", false), { fields: ["x.mean", "y.mean"], open: true }],
  ]);
  const raw = archiveTables(workspace, layouts)!;
  const loaded = restoreTables(roundtrip(raw), workspace);
  assert.equal(loaded.invalid, 0);
  assert.deepEqual(loaded.layouts, layouts);
  const invalid = [
    [],
    ["no"],
    ["x.unknown"],
    ["x.p101"],
    ["y.p5"],
    ["x.mean", "x.mean"],
    [1, "count"],
    [null],
    Array.from({ length: 17 }, (_, i) => "x.p" + (30 + i)),
  ];
  const row = raw.tables[0];
  const checked = restoreTables(
    {
      version: 1,
      tables: [
        ...invalid.map((fields) => ({ ...row, fields })),
        { ...row, sample: "s2" },
        { ...row, open: 1 },
        { ...row, overlay: null },
        { ...row, plot: "spec" },
        { ...row, statistics: [1] },
        row,
        row,
      ],
    },
    workspace,
  );
  assert.equal(checked.invalid, invalid.length + 6);
  assert.deepEqual([...checked.layouts], [[baseKey, layout]]);
});

import { changeTitleVisibility, restoreWorkspaceTitle, titleVisibility } from "../src/style-archive.ts";
test("workspace titles preserve plot styling, custom colors, well identity and default links",()=>{
  const titles=restoreWorkspaceTitle(new Map(),"B2",true);
  const second=restoreWorkspaceTitle(titles,"B3",false);
  assert.deepEqual([...titles],[["B2",true]]);
  assert.deepEqual([...second],[["B2",true],["B3",false]]);
  const standalone=restoreWorkspaceTitle(second,undefined,true);
  assert.deepEqual(restoreWorkspaceTitle(standalone,undefined,undefined),second);
  assert.deepEqual(restoreWorkspaceTitle(second,"B3","invalid"),titles);
  const hidden = {...format,objects:{...format.objects,title:{...format.objects?.title,autoColor:true as const,visible:false}}};
  const before = new Map<string,PlotAppearance>([["p2",{format:hidden,previous:"viridis"}],["p3",{format}]]);
  const next = changeTitleVisibility(before,true);
  assert.equal(titleVisibility(hidden),false);
  assert.equal(next.has("p1"),false);
  assert.equal(next.get("p3"),before.get("p3"));
  assert.deepEqual(next.get("p2"),{format:{...format,objects:{...format.objects,title:{...format.objects?.title,autoColor:true}}},previous:"viridis"});
  assert.deepEqual(restoreAppearance(roundtrip(archiveAppearance(workspace,next)),workspace).custom,next);
});

import { gateAppearance, inheritGateAppearance } from "../src/gate-appearance.ts";

test("individual gate type, ink and decimals inherit live plot defaults without changing event color", () => {
  const ink = "#ba2452";
  const plot = {
    ...defaultFormat, digits: 3,
    objects: { gateLabel: { font: "Georgia", italic: true, size: 11, autoColor: true as const } },
  };
  const style = { color: ink, colorMembers: false, name: false, percent: true, blackOnCreate: true };
  const custom = { ...style, size: 8.25, italic: false, text: "#004422", digits: 0, lineWidth: 4 };
  assert.deepEqual(gateAppearance(plot, ink, custom), {
    font: "Georgia", size: 8.25, bold: false, italic: false, text: "#004422", digits: 0, lineWidth: 4,
  });
  const restored = inheritGateAppearance(custom);
  assert.deepEqual(restored, style);
  assert.equal(custom.digits, 0);
  assert.deepEqual(gateAppearance(plot, ink, restored), {
    font: "Georgia", size: 11, bold: false, italic: true, text: ink, digits: 3, lineWidth: 1.5,
  });
  assert.equal(gateAppearance(defaultFormat, ink, { text: "gate" }).text, ink);
  assert.equal(gateAppearance(defaultFormat, "#880088", { text: "gate" }).text, "#880088");
  assert.equal(gateAppearance(defaultFormat, ink).text, "#000000");
});

test("gate font and line overrides survive project restore with strict field validation", () => {
  const style = { font: "Arial", size: 20, text: "gate", bold: true, italic: false, lineWidth: 0.5, digits: 4 };
  const raw = archiveGateStyles(
    workspace, new Map([["s1", new Map([["g2", style], ["g3", { ...style, size: 6, text: "#091bCc" }]])]]),
    new Map(),
  )!;
  const bad = [
    { font: "Courier" }, { font: "url(foo)" }, { italic: 1 }, { bold: "true" }, { text: "red" },
    { text: "#FFF" }, { text: "url(foo)" }, { size: NaN }, { size: 20.1 }, { size: "8" }, { size: 5.9 },
    { digits: 0.5 }, { digits: -1 }, { digits: 5 }, { lineWidth: 0.49 }, { lineWidth: 5 }, { lineWidth: "3" },
  ];
  const checked = restoreGateStyles(roundtrip({
    ...raw,
    gates: [...bad.map(v => ({sample:"s1",gate:"g1",style:{color:"#444444",...v}})), ...raw.gates],
  }), workspace);
  assert.equal(checked.invalid, bad.length);
  assert.deepEqual(archiveGateStyles(workspace, checked.styles, checked.orders), raw);
});
