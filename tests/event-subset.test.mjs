import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { eventSubsetIssue, subsetEvents } from "../src/event-subset.ts";

import { ENGINE_VERSION as pin } from "../src/engine-version.ts";
const wasm = new URL("../public/wasm/" + pin + "/", import.meta.url);
const { default: init, Analyzer } = await import(new URL("flow_core.js", wasm));
await init({ module_or_path: readFileSync(new URL("flow_core_bg.wasm", wasm)) });

const bits = (array) => [...new Uint32Array(Float32Array.from(array).buffer)];
const channel = (name) => ({ name, label: "", range: 65536 });
const linear = { type: "linear" };

function tube(n = 9) {
  const original = {
    name: "sample.fcs",
    channels: ["FSC-A", "SSC-A", "FL1-A"].map(channel),
    column_bits: [
      bits(Array.from({ length: n }, (_, i) => i % 3)),
      bits(Array.from({ length: n }, () => 1)),
      bits(Array.from({ length: n }, (_, i) => i)),
    ],
    metadata: { $TOT: String(n), $PAR: "3", $BEGINDATA: "512", $ENDDATA: "619", $CRC: "1", Lot: "A" },
  };
  const settings = { x: 0, y: 1, x_transform: linear, y_transform: linear, max_points: 100 };
  const shape = { type: "rectangle", x_min: 0.5, x_max: 1.5, y_min: 0.5, y_max: 1.5 };
  const plots = [{ id: "p", name: "Plot", settings, kind: "scatter", visible: true, order: 0 }];
  const gates = [
    {
      id: "g",
      name: "G",
      parent_id: null,
      shape,
      x: 0,
      y: 1,
      x_transform: linear,
      y_transform: linear,
      owner_plot_id: "p",
      dynamic_axes: true,
    },
  ];
  return {
    id: "s",
    original,
    working: null,
    settings,
    plots,
    gates,
    active_plot_id: "p",
    selected_gate: null,
    warnings: [],
  };
}
const project = (...samples) => ({
  format: "flowforge-project",
  version: 78,
  session: { active_id: samples[0].id, samples, next_id: 42 },
});
const request = { sample_id: "s", gate_id: "g", events: 9, count: 3, mode: "inside" };

const load = (a, doc) => JSON.parse(a.import_project(JSON.stringify(doc)));
const save = (a) => JSON.parse(a.export_project());
const withEngine = (fn) => () => {
  const a = new Analyzer();
  try {
    fn(a);
  } finally {
    a.free();
  }
};

test(
  "gate subtraction covers all 80,003 event ordinals, including offscreen events, without changing source or sibling",
  withEngine((a) => {
    const n = 80_003;
    const s = tube(n),
      sibling = tube(14);
    sibling.id = "other";
    sibling.gates = [];
    sibling.plots = [];
    sibling.active_plot_id = null;
    const initial = load(a, project(s, sibling));
    assert.ok(initial.plot.shown <= 100);
    assert.equal(eventSubsetIssue(initial, initial.samples[0], false), undefined);
    const before = a.export_project();
    const doc = JSON.parse(before);
    const query = [];
    const engine = {
      dispatch(command, payload) {
        assert.equal(command, "gate_display_masks");
        const { indices } = JSON.parse(payload);
        query.push([indices.length, indices.at(0), indices.at(-1)]);
        return a.dispatch(command, payload);
      },
    };
    const count = 26_668;
    const result = subsetEvents(engine, doc, { ...request, events: n, count });
    assert.deepEqual(result, { removed: count, retained: n - count });
    assert.deepEqual(query, [
      [80_000, 0, 79_999],
      [3, 80_000, 80_002],
    ]);
    assert.equal(a.export_project(), before);
    const view = load(a, doc);
    assert.equal(view.samples[0].events, n - count);
    assert.equal(view.samples[0].gates[0].count, 0);
    assert.equal(view.samples[1].events, 14);
    const [updated, other] = save(a).session.samples;
    assert.deepEqual(other, JSON.parse(before).session.samples[1]);
    for (const [i, col] of updated.original.column_bits.entries())
      assert.deepEqual(
        col,
        s.original.column_bits[i].filter((_, row) => row % 3 !== 1),
      );
    assert.deepEqual(updated.original.metadata, { $PAR: "3", $TOT: String(n - count), Lot: "A" });
  }),
);

test(
  "outside keeps the exact live compensated population, raw FCS export and saved working rows agree",
  withEngine((a) => {
    load(a, project(tube()));
    const analysis = JSON.parse(
      a.dispatch(
        "compensate",
        JSON.stringify({
          channels: [0, 1],
          matrix: [
            [1, 0.5],
            [0, 1],
          ],
          method: "compensation",
        }),
      ),
    );
    const count = analysis.gates[0].count;
    assert.equal(count, 6);
    const selection = {
      sample_id: "s",
      gate_id: "g",
      expected_count: count,
      raw: true,
      format: "fcs31",
      range: "default",
      aliases: false,
    };
    const source = a.export_event_selection(JSON.stringify(selection));
    const doc = save(a);
    const { working, original } = structuredClone(doc.session.samples[0]);
    assert.deepEqual(subsetEvents(a, doc, { ...request, count, mode: "outside" }), { removed: 3, retained: 6 });
    const view = load(a, doc);
    assert.equal(view.gates[0].count, count);
    assert.equal(view.gates[0].percent_total, 100);
    const kept = save(a).session.samples[0];
    for (const [layer, old] of [
      [kept.original, original],
      [kept.working, working],
    ]) {
      assert.equal(layer.metadata.$TOT, "6");
      assert.deepEqual(
        layer.column_bits,
        old.column_bits.map((col) => col.filter((_, i) => i % 3 !== 0)),
      );
    }
    const output = a.export_event_selection(JSON.stringify({ ...selection, gate_id: null }));
    assert.deepEqual(output, source);
  }),
);

test(
  "quality and logical populations use ordinals even with identical raw events, preserving NaN payload and signed zero",
  withEngine((a) => {
    const s = tube();
    s.original.column_bits[0].fill(0x80000000);
    s.original.column_bits[2].fill(0x7fc04444);
    const report = { method: "smartqc-window-v1", events: 9, windows: [{ start: 0, end: 9 }] };
    s.gates.push(
      {
        id: "q",
        name: "Quality",
        parent_id: null,
        quality: {
          events: 9,
          flagged: true,
          ranges: [
            [0, 2, 1],
            [3, 5, 1],
            [7, 9, 10],
          ],
          report,
        },
      },
      { id: "l", name: "Not QC", parent_id: null, logic: { op: "not", left_id: null, right_id: "q" } },
    );
    const view = load(a, project(s));
    assert.equal(view.gates[2].count, 3);
    for (const [id, side] of [
      ["q", "outside"],
      ["l", "inside"],
    ]) {
      const doc = project(structuredClone(s));
      subsetEvents(a, doc, { ...request, gate_id: id, mode: side, count: id === "q" ? 6 : 3 });
      const [subset] = doc.session.samples;
      assert.deepEqual(subset.original.column_bits[0], Array(6).fill(0x80000000));
      assert.deepEqual(subset.original.column_bits[2], Array(6).fill(0x7fc04444));
      const quality = subset.gates[1].quality;
      assert.deepEqual(quality.ranges, [
        [0, 4, 1],
        [4, 6, 10],
      ]);
      assert.equal(quality.report.flagged, 6);
      assert.deepEqual(quality.report.reason_counts, [4, 2, 0, 2]);
      assert.deepEqual(quality.report.source_report, report);
      assert.equal(quality.report.windows, undefined);
      const b = new Analyzer();
      try {
        const reloaded = load(b, doc);
        assert.deepEqual(
          reloaded.gates.map((g) => g.count),
          [0, 6, 0],
        );
        assert.deepEqual(save(b).session.samples[0].original.column_bits, subset.original.column_bits);
      } finally {
        b.free();
      }
    }
  }),
);

test(
  "merged files retain correct one-based acquisition intervals, and repeated QC subset does not nest stale windows",
  withEngine((a) => {
    const s = tube();
    const inputs = ["a", "b", "c"].map((file, i) => ({
      file,
      events: 3,
      start: i * 3 + 1,
      end: i * 3 + 3,
      date: "day",
      time: "am",
    }));
    s.original.metadata.FLOWFORGE_MERGE_INFO = JSON.stringify({
      version: 1,
      events: 9,
      gapSeconds: 30,
      inputs,
    });
    s.gates.push({
      id: "q",
      name: "Quality",
      parent_id: null,
      quality: {
        events: 9,
        flagged: true,
        ranges: [
          [0, 2, 3],
          [3, 4, 1],
        ],
        report: { events: 9 },
      },
    });
    load(a, project(s));
    const doc = save(a);
    subsetEvents(a, doc, request);
    load(a, doc);
    const details = () => JSON.parse(a.dispatch("sample_details", JSON.stringify({ sample_ids: ["s"] })))[0];
    assert.deepEqual(
      details().merge_sources.map((r) => [r.file, r.events, r.start, r.end]),
      [
        ["a", 2, 1, 2],
        ["b", 2, 3, 4],
        ["c", 2, 5, 6],
      ],
    );
    const more = save(a);
    subsetEvents(a, more, { ...request, events: 6, gate_id: "q", count: 2, mode: "outside" });
    load(a, more);
    assert.deepEqual(
      details().merge_sources.map((r) => [r.file, r.events, r.start, r.end]),
      [
        ["a", 1, 1, 1],
        ["b", 1, 2, 2],
      ],
    );
    assert.deepEqual(save(a).session.samples[0].gates[1].quality.report.source_report, { events: 9 });
  }),
);

test(
  "unavailable masks, unsupported samples, stale counts and invalid rows abort before any compaction",
  withEngine((a) => {
    const view = load(a, project(tube()));
    const before = a.export_project();
    const refuses = (edit = () => {}, changes = {}, engine = a) => {
      const doc = JSON.parse(before);
      edit(doc.session.samples[0], doc);
      const snapshot = JSON.stringify(doc);
      assert.throws(() => subsetEvents(engine, doc, { ...request, ...changes }));
      assert.equal(JSON.stringify(doc), snapshot);
      assert.equal(a.export_project(), before);
    };
    for (const patch of [
      { mode: "bad" },
      { sample_id: "absent" },
      { gate_id: "absent" },
      { count: 0 },
      { count: 9 },
      { count: 4 },
      { events: 8 },
    ])
      refuses(undefined, patch);
    for (const mask of ["000", "2000", "29e", undefined]) {
      refuses(
        undefined,
        {},
        { dispatch: () => JSON.stringify({ sample_id: "s", indices_count: 9, masks: { g: mask } }) },
      );
    }
    refuses((s) => s.original.column_bits[1].pop());
    refuses((s) => (s.original.metadata.$TOT = "4"));
    refuses((s) => (s.original.metadata.FLOWFORGE_MERGE_INFO = "{}"));
    refuses((s) => (s.original.metadata.FLOWFORGE_NCF_SD = "1"));
    refuses((s) => (s.compensation_control = true));
    refuses((s, d) =>
      d.session.samples.push({ id: "second", original: s.original, compensation_source_id: s.id }),
    );
    refuses((s) => s.gates.push({ id: "quality", quality: { events: 9, ranges: [[0, 10, 1]], report: {} } }));
    assert.ok(eventSubsetIssue(view, { ...view.samples[0], gates: [] }, true));
    view.samples[0].ordinary_control = {};
    assert.ok(eventSubsetIssue(view, view.samples[0], false));
  }),
);

test(
  "inactive child and post gain preserve the true raw rows, including when the ungained count is identical",
  withEngine((a) => {
    const s = tube(),
      other = tube(4);
    other.id = "second";
    other.plots = [];
    other.gates = [];
    other.active_plot_id = null;
    s.gates.push({
      ...s.gates[0],
      id: "child",
      name: "Child",
      parent_id: "g",
      x: 2,
      owner_plot_id: null,
      dynamic_axes: false,
      shape: { ...s.gates[0].shape, x_min: 2, x_max: 8 },
    });
    const before = load(a, project(s, other));
    assert.equal(before.gates[1].count, 2);
    const gains = [1, 1, 2];
    const changed = JSON.parse(
      a.dispatch(
        "set_post_gain",
        JSON.stringify({
          sample_id: "s",
          channels: s.original.channels.map((c) => c.name),
          expected: null,
          gains,
        }),
      ),
    );
    assert.equal(changed.gates[1].count, 2);
    a.dispatch("select_sample", JSON.stringify({ id: "second" }));
    const doc = save(a);
    subsetEvents(a, doc, { ...request, mode: "outside", gate_id: "child", count: 2 });
    const after = load(a, doc);
    assert.equal(after.active_id, "second");
    assert.deepEqual(
      after.samples[0].gates.map((g) => g.count),
      [2, 2],
    );
    assert.deepEqual(after.samples[0].post_gain, gains);
    assert.deepEqual(save(a).session.samples[0].original.column_bits[2], bits([1, 4]));
  }),
);

test(
  "an applied SmartQC pair retains complementary membership after deleting the flagged event",
  withEngine((a) => {
    const s = tube(800);
    s.original.column_bits[2][708] = bits([65536])[0];
    load(a, project(s));
    const input = { channels: [2], time: null, window: 50, threshold: 20 };
    const expected = JSON.parse(a.dispatch("smart_qc_preview", JSON.stringify({ input })));
    const applied = JSON.parse(a.dispatch("smart_qc_apply", JSON.stringify({ input, expected })));
    assert.deepEqual(expected.reason_ranges, [[708, 709, 2]]);
    const flagged = applied.gates.find((g) => g.quality?.flagged);
    const doc = save(a);
    subsetEvents(a, doc, { ...request, events: 800, gate_id: flagged.id, count: 1 });
    const after = load(a, doc);
    const pair = after.gates.filter((g) => g.quality);
    assert.deepEqual(
      pair.map((g) => g.count),
      [799, 0],
    );
    for (const g of pair) {
      assert.deepEqual(g.quality.ranges, []);
      assert.equal(g.quality.report.events, 799);
      assert.deepEqual(g.quality.report.source_report.reason_ranges, expected.reason_ranges);
    }
    assert.deepEqual(
      save(a).session.samples[0].original.column_bits[2],
      s.original.column_bits[2].filter((_, i) => i !== 708),
    );
  }),
);

test(
  "a single surviving merged tube retains its identity without presenting an invalid multi-source merge",
  withEngine((a) => {
    const s = tube();
    s.original.metadata.FLOWFORGE_MERGE_INFO = JSON.stringify({
      version: 1,
      events: 9,
      gapSeconds: 30,
      inputs: [
        { file: "a", events: 2, start: 1, end: 2, date: "day", time: "am" },
        { file: "b", events: 7, start: 3, end: 9, date: "day", time: "pm" },
      ],
    });
    s.gates.push({
      id: "q",
      name: "Quality",
      parent_id: null,
      quality: { events: 9, flagged: true, ranges: [[2, 9, 1]], report: { events: 9 } },
    });
    load(a, project(s));
    const doc = save(a);
    subsetEvents(a, doc, { ...request, gate_id: "q", count: 7, mode: "outside" });
    load(a, doc);
    const second = save(a);
    subsetEvents(a, second, { ...request, events: 7, count: 2 });
    assert.equal(load(a, second).samples[0].events, 5);
    const meta = save(a).session.samples[0].original.metadata;
    assert.equal(meta.FLOWFORGE_MERGE_INFO, undefined);
    assert.deepEqual(JSON.parse(meta.FLOWFORGE_SUBSET_SOURCE), { file: "b", date: "day", time: "pm" });
  }),
);
