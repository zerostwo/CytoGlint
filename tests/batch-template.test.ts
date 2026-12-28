import test from "node:test";
import assert from "node:assert/strict";
import { saveBatchTemplate, readBatchTemplate, applyBatchTemplate } from "../src/batch-template.ts";
import { loadSettings, saveSettings, type TableSettings, type HeatSettings } from "../src/batch-settings.ts";
import { initialViewSettings } from "../src/batch-views-tree.ts";
import { tableData, type BatchSource } from "../src/batch-data.ts";
import { lisTemplate } from "../src/lis-table.ts";
import { reference } from "../src/batch-formula.ts";
import { templateTargets } from "../src/batch-template-targets.ts";
import { fieldId } from "../src/batch-statistics.ts";
import { defaults } from "../src/heat-map.ts";
const l = (en: string) => en;
const make = (prefix: string, num = 2): BatchSource => ({
  id: "workspace",
  saved: false,
  samples: Array.from({ length: num }, (_, i) => ({
    id: prefix + "-s" + i,
    name: prefix + "-tube" + i,
    events: 100 + i,
    time: "",
    group: "",
    specimenId: prefix + "-sp",
    plate: prefix + "-plate",
    well: "B" + (i + 1),
    channelLabels: new Map([["FL1", "Green"]]),
    populations: ["", "Main", "P1"].map((name, j) => ({
      id: j ? prefix + j : "",
      name,
      parentId: j === 2 ? prefix + "1" : null,
      reason: null,
      count: j === 2 ? 30 + i : 100 + i,
      measurements: [{ parameter: "FL1", plot: "", axis: "", median: 102 }],
    })),
  })),
});
const source = make("original-private"),
  dest = make("target", 3);
const field = { parameter: "FL1", metric: "median" as const, gate: "P1" };
const formula = {
  id: "formula1",
  name: "ratio",
  expression: "[gate:P1]/[events]",
  format: "percent" as const,
  grouping: false,
  decimals: 1,
};
const table: TableSettings = {
  type: "table",
  mode: "gates",
  gate: "",
  metric: "count",
  plate: "",
  shown: ["sample", fieldId(field), "formula1"],
  fields: [field],
  query: "original-private",
  only: true,
  removed: [source.samples[0].id],
  excluded: [source.samples[1].id],
  formulas: [formula],
  sort: { id: "formula1", dir: -1 },
  autoAdd: true,
  summary: true,
};
const heat: HeatSettings = {
  type: "heat",
  stats: [
    { ...defaults, metric: "count", gate: "P1", palette: "split", formula },
    { ...defaults, metric: "median", gate: "P1", parameter: "FL1" },
  ],
  index: 1,
  layout: 96,
  values: true,
  labels: true,
  actual: false,
  plate: source.samples[0].plate,
};
const read = (s: TableSettings | HeatSettings) =>
  readBatchTemplate(saveBatchTemplate(source, s, l), s.type, l)!;
test("new project rebinds gate ancestry and channel identity with different sample names and IDs", () => {
  const doc = read(table);
  assert.ok(!JSON.stringify(doc).includes("original-private"));
  assert.deepEqual(doc.bindings, { gates: [["Main", "P1"]], channels: [["FL1", "Green"]] });
  const { settings, samples } = applyBatchTemplate(dest, doc, "", l);
  assert.equal(samples, 3);
  assert.equal(settings.type, "table");
  if (settings.type !== "table") return;
  assert.deepEqual(settings.shown, table.shown);
  assert.deepEqual(settings.sort, table.sort);
  assert.equal(settings.query, "");
  assert.equal(settings.only, false);
  assert.deepEqual(settings.excluded, []);
  assert.equal(settings.removed, undefined);
  assert.equal(
    tableData({ source: dest, l, fields: settings.fields }, settings.mode, settings.metric, settings.formulas)
      .rows.length,
    3,
  );
});
test("project settings continue to require their own source and reject portable files", () => {
  const old = saveSettings(source, table);
  assert.equal(readBatchTemplate(old, "table", l), undefined);
  assert.throws(() => loadSettings(old, dest, "table", l), /Source/);
  assert.throws(() => loadSettings(saveBatchTemplate(source, table, l), dest, "table", l));
  assert.throws(() => readBatchTemplate(saveBatchTemplate(source, table, l), "heat", l));
  assert.throws(() => applyBatchTemplate({ ...dest, saved: true }, read(table), "", l), /current analysis/);
});
test("heat templates carry only display and calculation settings, require a compatible plate", () => {
  const doc = read(heat),
    plate = dest.samples[0].plate;
  assert.ok(!JSON.stringify(doc).includes("original-private"));
  assert.throws(() => applyBatchTemplate(dest, doc, "", l), /plate/);
  const review = applyBatchTemplate(dest, doc, plate, l);
  assert.equal(review.samples, 3);
  assert.deepEqual(review.settings, { ...heat, plate });
  const same = make("target");
  same.samples[1].well = "B1";
  assert.throws(() => applyBatchTemplate(same, doc, plate, l), /one tube/);
  same.samples[1].well = "P24";
  assert.throws(() => applyBatchTemplate(same, doc, plate, l), /plate size/);
});
test("ambiguous, missing or mismatched gate paths and labels block the entire import", () => {
  const doc = read(table);
  for (const scenario of ["ambiguous", "marker", "parent", "channel", "broken", "cycle"]) {
    const target = make("different"),
      last = target.samples[1];
    if (scenario === "ambiguous") last.populations.push({ ...last.populations[2], id: "other" });
    if (scenario === "marker") last.channelLabels?.set("FL1", "Red");
    if (scenario === "parent") last.populations[1].name = "Other";
    if (scenario === "channel") last.populations[0].measurements.push(last.populations[0].measurements[0]);
    if (scenario === "broken") last.populations[2].reason = "Unavailable";
    if (scenario === "cycle") last.populations[1].parentId = last.populations[2].id;
    assert.throws(() => applyBatchTemplate(target, doc, "", l), /Check/);
  }
  const other = make("other");
  for (const s of other.samples) s.channelLabels?.set("FL1", "Red");
  assert.throws(() => applyBatchTemplate(other, doc, "", l), /marker labels/);
});
test("specimen and manual mode rebuild the local roster and preserve future auto-add preference", () => {
  const config = {
    ...initialViewSettings("table", source, l),
    mode: "specimens",
    autoAdd: false,
    knownSpecimens: ["original-private-sp"],
    shown: ["group", "events"],
  } as TableSettings;
  const doc = read(config);
  const settings = applyBatchTemplate(dest, doc, "", l).settings as TableSettings;
  assert.equal(settings.autoAdd, false);
  assert.deepEqual(settings.knownSpecimens, ["target-sp"]);
  assert.deepEqual(settings.removed, []);
  config.fields = [{ ...field, sampleName: source.samples[0].name }];
  const v1 = read({ ...config, fields: [] });
  Object.assign(v1.settings, { fields: config.fields });
  assert.throws(() => readBatchTemplate(JSON.stringify(v1), "table", l), /Invalid portable/);
  const mapped = read(config);
  assert.equal(mapped.version, 2);
  assert.throws(() => applyBatchTemplate(dest, mapped, "", l), /Choose a target/);
  assert.ok(!JSON.stringify(mapped).includes("original-private"));
});
test("cannot smuggle removed rows, tube assignments, fits or arbitrary settings into a portable layout", () => {
  for (const patch of [
    { query: "hidden" },
    { removed: ["s1"] },
    { knownSpecimens: ["old"] },
    { fit: {} },
    { source: {} },
    { series: "old" },
  ]) {
    const doc = read(table);
    Object.assign(doc.settings, patch);
    assert.throws(() => readBatchTemplate(JSON.stringify(doc), "table", l));
  }
  const doc = read(heat);
  Object.assign(doc.settings, { tubes: [["B1", 3]] });
  assert.throws(() => readBatchTemplate(JSON.stringify(doc), "heat", l));
});

test("Portable specimen slots rebind escaped column references once, including sort, aliases, formulas and LIS", () => {
  const src = make("private"),
    target = make("dest");
  src.samples[0].name = "Secret:]\\%";
  target.samples[0].name = "@tube2";
  target.samples[1].name = "Other:\\]sample";
  const a = { ...field, sampleName: src.samples[0].name };
  const b = { ...field, sampleName: src.samples[1].name };
  const clone = { ...a, copy: 2 };
  const calc = { ...formula, expression: reference(fieldId(a)) + "/" + reference(fieldId(b)) };
  const settings: TableSettings = {
    ...table,
    mode: "specimens",
    excluded: [],
    removed: [],
    fields: [a, b, clone],
    aliases: [{ id: fieldId(clone), name: "Result" }],
    shown: ["group", fieldId(a), fieldId(b), fieldId(clone), "formula1"],
    sort: { id: fieldId(b), dir: 1 },
    formulas: [calc],
  };
  const json = saveBatchTemplate(src, settings, l);
  assert.doesNotMatch(json, /private|Secret/);
  const template = readBatchTemplate(json, "table", l)!;
  const forged = structuredClone(template);
  (forged.settings as TableSettings).formulas![0].expression = reference(fieldId(a));
  assert.throws(() => readBatchTemplate(JSON.stringify(forged), "table", l), /Invalid portable/);
  const selected = { "@tube1": target.samples[0].name, "@tube2": target.samples[1].name };
  const first = fieldId({ ...a, sampleName: selected["@tube1"] }),
    second = fieldId({ ...b, sampleName: selected["@tube2"] });
  const copy = fieldId({ ...clone, sampleName: selected["@tube1"] });
  const next = applyBatchTemplate(target, template, "", l, undefined, selected).settings as TableSettings;
  assert.deepEqual(next.shown, ["group", first, second, copy, "formula1"]);
  assert.equal(next.sort?.id, second);
  assert.equal(next.aliases![0].id, copy);
  assert.equal(next.formulas![0].expression, reference(first) + "/" + reference(second));
  assert.equal(next.fields![2].sampleName, selected["@tube1"]);
  assert.equal(lisTemplate(json, target, l).settings, undefined);
  assert.equal(lisTemplate(json, target, l).targets?.length, 2);
  assert.deepEqual(lisTemplate(json, target, l, undefined, "", selected).settings, next);
  assert.throws(
    () =>
      applyBatchTemplate(target, template, "", l, undefined, { ...selected, "@tube2": selected["@tube1"] }),
    /distinct/,
  );
  assert.throws(
    () => applyBatchTemplate(target, template, "", l, undefined, { "@tube1": "missing" }),
    /Choose/,
  );
  target.samples[1].name = target.samples[0].name;
  assert.throws(() => applyBatchTemplate(target, template, "", l, undefined, selected), /No unique/);
  assert.throws(
    () =>
      saveBatchTemplate(
        target,
        {
          ...settings,
          fields: next.fields!.slice(0, 1),
          shown: ["group"],
          sort: undefined,
          aliases: [],
          formulas: [],
        },
        l,
      ),
    /named sample/,
  );
});
test("Portable named fields require one matching tube per specimen and check its own marker and gate path", () => {
  const src = make("private"),
    target = make("dest", 4);
  const named = { ...field, sampleName: src.samples[0].name };
  const doc = readBatchTemplate(
    saveBatchTemplate(
      src,
      {
        ...table,
        mode: "specimens",
        fields: [named],
        shown: [fieldId(named)],
        formulas: [],
        sort: undefined,
        excluded: [],
        removed: [],
      },
      l,
    ),
    "table",
    l,
  )!;
  target.samples[2].specimenId = target.samples[3].specimenId = "another";
  target.samples[1].channelLabels!.set("FL1", "Different unrelated tube");
  const selected = { "@tube1": target.samples[0].name };
  const apply = () => applyBatchTemplate(target, doc, "", l, undefined, selected);
  assert.throws(apply, /No unique/);
  target.samples[2].name = target.samples[0].name;
  assert.equal(apply().samples, 4);
  target.samples[2].channelLabels!.set("FL1", "Wrong");
  assert.throws(apply, /channel and marker/);
  target.samples[2].channelLabels!.set("FL1", "Green");
  target.samples[2].populations[1].name = "Renamed";
  assert.throws(apply, /gate path/);
});

function fitted(prefix: string, mode: "cycle" | "proliferation" = "cycle") {
  const src = make(prefix);
  const model = mode === "cycle" ? "Dean–Jett–Fox" : "Standard",
    path = ["Main", "P1"];
  const recipe =
    mode === "cycle"
      ? [
          ["bins", 128],
          ["s_shape", "rectangle"],
        ]
      : [["model", "standard"]];
  const series = JSON.stringify([mode, model, ["group", prefix], recipe, "FL1", "Green", path]);
  for (const s of src.samples)
    s.fits = [
      {
        mode,
        model,
        series,
        parameter: "FL1",
        path,
        gateId: s.populations[2].id,
        id: prefix + "-record",
        name: prefix + "-analysis",
        status: "ok",
        values: { "fit:cycle:freq_s": 37.45, "fit:proliferation:division_index": 6.1 },
      },
    ];
  return { src, series };
}
test("Portable fit tables and heat maps resolve selected target fits without source names or results", () => {
  for (const mode of ["cycle", "proliferation"] as const) {
    const { src, series } = fitted("private", mode);
    const dest = fitted("target", mode);
    const key = mode === "cycle" ? "freq_s" : "division_index";
    const id = "fit:" + mode + ":" + key;
    const settings: TableSettings = {
      ...table,
      mode,
      series,
      validOnly: true,
      fields: [],
      excluded: [],
      removed: [],
      sort: undefined,
      shown: ["sample", id, "formula1"],
      formulas: [{ ...formula, expression: reference(id) + "/100" }],
    };
    const stat = {
      ...defaults,
      metric: "events" as const,
      gate: "",
      parameter: "",
      fit: { mode, key, series },
    };
    const heat: HeatSettings = {
      type: "heat",
      plate: src.samples[0].plate,
      layout: 96,
      index: 0,
      actual: false,
      labels: false,
      values: true,
      stats: [stat, { ...stat, hidden: true, formula: { ...formula, expression: reference(id) } }],
    };
    for (const input of [settings, heat]) {
      const json = saveBatchTemplate(src, input, l);
      assert.doesNotMatch(json, /private|37\.45|6\.1|values":\s*\{/);
      const doc = readBatchTemplate(json, input.type, l)!;
      assert.throws(
        () =>
          readBatchTemplate(
            JSON.stringify({
              ...doc,
              version: 1,
              bindings: {
                gates: doc.bindings.gates,
                channels: doc.bindings.channels,
              },
            }),
            input.type,
            l,
          ),
        /Invalid portable/,
      );
      assert.equal(doc.version, 2);
      assert.equal(doc.bindings.fits?.length, 1);
      assert.deepEqual(doc.bindings.gates, [["Main", "P1"]]);
      assert.deepEqual(doc.bindings.channels, [["FL1", "Green"]]);
      const plate = input.type === "heat" ? dest.src.samples[0].plate : "";
      const targets = templateTargets(dest.src, doc.settings, doc.bindings.fits, plate, l);
      assert.equal(targets.length, 1);
      assert.equal(targets[0].choices[0].value, dest.series);
      assert.throws(() => applyBatchTemplate(dest.src, doc, plate, l), /Choose/);
      assert.throws(
        () => applyBatchTemplate(dest.src, doc, plate, l, undefined, { "@fit1": series }),
        /Choose/,
      );
      const next = applyBatchTemplate(dest.src, doc, plate, l, undefined, { "@fit1": dest.series }).settings;
      if (next.type === "table") {
        assert.equal(next.series, dest.series);
        assert.equal(next.validOnly, true);
        assert.equal(
          lisTemplate(json, dest.src, l, undefined, "", { "@fit1": dest.series }).settings?.series,
          dest.series,
        );
      } else {
        assert.equal(next.stats[1].fit?.series, dest.series);
        assert.equal(next.stats[1].hidden, true);
        assert.equal(next.stats[1].formula?.expression, reference(id));
      }
    }
  }
});
test("Portable fit mappings reject changed recipe, stale, incomplete, ambiguous and untrusted fit metadata", () => {
  const { src, series } = fitted("private");
  const settings: TableSettings = {
    ...table,
    mode: "cycle",
    series,
    validOnly: false,
    fields: [],
    excluded: [],
    removed: [],
    sort: undefined,
    shown: ["sample", "fitName"],
    formulas: [],
  };
  const json = saveBatchTemplate(src, settings, l);
  const doc = readBatchTemplate(json, "table", l)!;
  for (const broken of ["recipe", "stale", "missing", "duplicate", "gate", "marker", "source"]) {
    const dest = fitted("target");
    const last = dest.src.samples.at(-1)!;
    const fit = last.fits![0];
    if (broken === "recipe")
      for (const s of dest.src.samples) s.fits![0].series = dest.series.replace("128", "256");
    if (broken === "stale") fit.status = "stale";
    if (broken === "missing") last.fits = [];
    if (broken === "duplicate") last.fits!.push({ ...fit, id: "extra" });
    if (broken === "gate") last.populations[1].name = "Changed";
    if (broken === "marker") last.channelLabels!.set("FL1", "Different");
    if (broken === "source") dest.src.saved = true;
    assert.throws(() => applyBatchTemplate(dest.src, doc, "", l, undefined, { "@fit1": fit.series }));
  }
  for (const patch of [
    { version: 1 },
    { settings: { ...doc.settings, series } },
    { bindings: { ...doc.bindings, fits: [{ ...doc.bindings.fits![0], group: "private" }] } },
    {
      bindings: { ...doc.bindings, fits: [{ ...doc.bindings.fits![0], options: [["sample_id", "secret"]] }] },
    },
  ]) {
    assert.throws(() => readBatchTemplate(JSON.stringify({ ...doc, ...patch }), "table", l));
  }
  const all = readBatchTemplate(saveBatchTemplate(src, { ...settings, series: "" }, l), "table", l)!;
  assert.throws(() => applyBatchTemplate(src, all, "", l), /Choose/);
  assert.equal(applyBatchTemplate(src, all, "", l, undefined, { "@all": "all" }).samples, 2);
  assert.throws(() => applyBatchTemplate(dest, all, "", l, undefined, { "@all": "all" }), /No valid/);
});

test("Portable tables transfer visible order without the source layout of hidden columns", () => {
  const shown = ["formula1", "sample", fieldId(field)];
  const withLayout = { ...table, shown, columnOrder: ["formula1", "events", "sample", "well", fieldId(field)] };
  const doc = read(withLayout);
  assert.deepEqual(doc, read({ ...table, shown }));
  const restored = applyBatchTemplate(dest, doc, "", l).settings;
  assert.equal(restored.type, "table");
  if (restored.type === "table") {
    assert.deepEqual(restored.shown, shown);
    assert.equal(restored.columnOrder, undefined);
  }
});
