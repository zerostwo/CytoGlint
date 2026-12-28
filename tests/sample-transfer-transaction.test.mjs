import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RemovalTransaction } from "../src/removal-transaction.ts";
import { prepareSampleTransfer } from "../src/sample-transfer-transaction.ts";

import { ENGINE_VERSION as pin } from "../src/engine-version.ts";
const base = new URL("../public/wasm/" + pin + "/", import.meta.url);
const { default: init, Analyzer } = await import(new URL("flow_core.js", base));
await init({ module_or_path: readFileSync(new URL("flow_core_bg.wasm", base)) });

const make = () => new Analyzer();
const model = {
  method: "compensation", channels: [0, 1, 2],
  matrix: [[1, 0.04, 0], [0.1, 1, 0.1], [0.05, 0.1, 1]],
};

function fixture(t, change, repeat = false) {
  let live = make();
  const tx = new RemovalTransaction();
  t.after(() => { tx.discard(); live.free(); });
  const save = () => live.export_project();
  const call = (cmd, input = {}) => JSON.parse(live.dispatch(cmd, JSON.stringify(input)));
  const files = ["reference-a", "reference-reordered", "reference-target", "reference-b"];
  if (repeat) files.push("reference-reordered", "reference-target");
  files.forEach((name, i) => {
    live.stage_fcs(name + (i < 4 ? "" : "-repeat") + ".fcs",
      readFileSync(new URL("../fixtures/mock-" + name + ".fcs", import.meta.url)));
  });
  live.finish_fcs();
  const project = JSON.parse(save());
  project.version = 78;
  project.session.samples.forEach((s, i) => {
    s.display_name = "Tube " + i;
    s.manual_location = { plate: "Batch", well: "A" + (i + 1) };
    s.annotations = { note: "Notes " + i, keywords: { Lot: "Lot " + i } };
  });
  change?.(project.session.samples);
  const [source, first, last, other] = JSON.parse(live.import_project(JSON.stringify(project))).samples;
  const plan = { source: source.id, targets: [first.id, last.id], token: "one", zh: false };
  const prepare = (patch = {}, create = make) =>
    prepareSampleTransfer(tx, live, create, { ...plan, ...patch });
  const swap = (direction, token = plan.token) => {
    const next = tx.switch(live, token, direction);
    live = next.engine;
    return next.view;
  };
  const select = sample => call("select_sample", { id: sample.id });
  function gate(sample, name) {
    select(sample);
    call("add_gate", {
      name, plot_id: sample.active_plot_id, parent_id: null,
      shape: { type: "rectangle", x_min: 0, x_max: 2500, y_min: 0, y_max: 2000 },
    });
  }
  gate(first, "Old target gate");
  gate(source, "Source gate");
  return { tx, prepare, swap, save, call, select, source, first, last, other, gate };
}

test("complete paste replaces analyses without compensation and preserves the target acquisitions", t => {
  const { prepare, swap, save, call, select, first } = fixture(t);
  select(first);
  call("set_emission_axis_preferences", { reuse_across_populations: false });
  const old = save();
  const before = JSON.parse(old).session.samples;
  const { workspace, matrix } = prepare();
  assert.equal(save(), old);
  assert.equal(matrix, false);
  assert.equal(workspace.active_id, first.id);
  assert.equal(workspace.emission_axis_preferences.reuse_across_populations, false);
  assert.throws(() => swap("commit", "wrong"));
  const view = swap("commit");
  assert.deepEqual(view.samples, workspace.samples);
  const after = JSON.parse(save()).session.samples;
  for (const i of [0, 3]) assert.deepEqual(after[i], before[i]);
  for (const i of [1, 2]) {
    assert.deepEqual(after[i].original, before[i].original);
    assert.deepEqual(after[i].annotations, before[i].annotations);
    assert.deepEqual(after[i].manual_location, before[i].manual_location);
    assert.equal(after[i].display_name, before[i].display_name);
    assert.equal(after[i].compensation_state, null);
    assert.notEqual(after[i].active_plot_id, before[i].active_plot_id);
    assert.deepEqual(after[i].gates.map(g => g.name), ["Source gate"]);
    assert.notEqual(after[i].gates[0].id, after[0].gates[0].id);
    assert.equal(view.samples[i].gates[0].count, 979);
  }
  assert.equal(view.samples[0].gates[0].count, 600);
  assert.equal(after[1].plots[0].settings.x, 1);
  assert.equal(after[1].plots[0].settings.y, 2);
});

test("independent matrix copy remaps detectors on both empty and compensated targets and undoes in one step", t => {
  const { tx, prepare, swap, save, call, select, source, last } = fixture(t);
  select(last);
  call("compensate", { ...model, matrix: [[1, 0.01, 0], [0, 1, 0], [0, 0, 1]] });
  select(source);
  call("compensate", model);
  const old = save();
  const { matrix, workspace } = prepare();
  assert.equal(matrix, true);
  assert.equal(save(), old);
  assert.throws(() => prepare({ token: "busy" }));
  const next = swap("commit");
  assert.deepEqual(next.samples, workspace.samples);
  const changed = save();
  assert.equal(next.can_undo_compensation, false);
  assert.equal(next.edit_history.can_undo, false);
  assert.deepEqual(next.samples[1].compensation_state.channels, [1, 2, 0]);
  assert.deepEqual(next.samples[2].compensation_state.channels, model.channels);
  for (const i of [1, 2]) {
    assert.deepEqual(next.samples[i].compensation_state.matrix, model.matrix);
    assert.equal(next.samples[i].compensation_source_id, null);
    assert.equal(next.samples[i].gates[0].count, 888);
    const prior = JSON.parse(old).session.samples[i], after = JSON.parse(changed).session.samples[i];
    assert.deepEqual(after.original, prior.original);
    assert.deepEqual(after.annotations, prior.annotations);
  }
  assert.equal(swap("undo").can_undo_compensation, true);
  assert.equal(save(), old);
  assert.throws(() => swap("undo"));
  prepare({ token: "cancel" });
  assert.throws(() => swap("redo"));
  tx.discard("cancel");
  assert.throws(() => swap("commit", "cancel"));
  assert.equal(tx.token, "one");
  swap("redo");
  assert.equal(save(), changed);
  tx.changed();
  assert.throws(() => swap("undo"));
});

test("a missing source matrix never clears or silently retains a target matrix", t => {
  const { prepare, swap, save, call, select, last } = fixture(t);
  select(last);
  call("compensate", model);
  const old = save();
  assert.throws(() => prepare(), /source has no compensation/);
  assert.throws(() => prepare({ zh: true }), /源样本无补偿/);
  assert.throws(() => swap("commit"));
  assert.equal(save(), old);
});

test("a late template rejection frees the staged matrix and preserves the live history", t => {
  const { prepare, save, call, swap } = fixture(t);
  call("compensate", model);
  const old = save();
  const commands = [];
  class FailingAnalyzer extends Analyzer {
    dispatch(command, payload) {
      commands.push(command);
      if (command === "apply_template") throw Error("template write failed");
      return super.dispatch(command, payload);
    }
    free() { commands.push("free"); super.free(); }
  }
  assert.throws(() => prepare({}, () => new FailingAnalyzer()), /template write failed/);
  assert.deepEqual(commands.slice(-5), [
    "preview_compensation_transfer", "apply_compensation_transfer", "preview_template", "apply_template", "free",
  ]);
  assert.equal(save(), old);
  assert.equal(call("view").can_undo_compensation, true);
  assert.throws(() => swap("commit"));
  prepare();
  swap("commit");
});

test("selection changes, controls, spectral and NCF sources, labels or post gains fail closed", t => {
  const { prepare, save, call, source, first } = fixture(t);
  const initial = save();
  for (const targets of [[], [source.id], [first.id, first.id], [first.id, "gone"]])
    assert.throws(() => prepare({ targets }));
  assert.equal(save(), initial);
  call("compensate", model);
  call("set_compensation_control", { source_id: source.id });
  const control = save();
  assert.throws(() => prepare(), /control/);
  assert.equal(save(), control);
  for (const [patch, expected] of [
    [s => { s.original.metadata.UNMIXINGMATRIX = "spectral"; }, /spectral/],
    [s => { s.original.metadata.FLOWFORGE_NCF_SD = "12"; }, /NCF/],
    [s => { s.original.channels[0].label = "different marker"; }, /labels/],
    [s => { s.post_gain = [1.2, 1, 1]; }, /gains/],
  ]) {
    const f = fixture(t, samples => patch(samples[2]));
    const before = f.save();
    assert.throws(() => f.prepare(), expected);
    assert.equal(f.save(), before);
  }
});

test("matrix-only markers and even a single blocked recipient invalidate the entire copy", t => {
  for (const property of ["name", "label"]) {
    const f = fixture(t, samples => { samples[2].original.channels[2][property] = "other"; });
    f.call("compensate", model);
    const old = f.save();
    assert.throws(() => f.prepare());
    assert.equal(f.save(), old);
    assert.throws(() => f.swap("commit"));
  }
});

const alternative = { ...model, matrix: [[1, 0.01, 0], [0, 1, 0], [0, 0, 1]] };
function paired({ source, first, last, other }) {
  const transfers = [
    { source: source.id, targets: [first.id] },
    { source: other.id, targets: [last.id] },
  ];
  return { ...transfers[0], transfers };
}

test("one specimen paste reuses each donor across specimens and undoes and redoes every binding together", t => {
  const f = fixture(t, undefined, true);
  const { other, first, last, call, select, gate, save, prepare, swap } = f;
  call("compensate", model);
  gate(other, "Second A");
  gate(other, "Second B");
  call("compensate", alternative);
  select(last);
  const pair = paired(f);
  const samples = call("view").samples;
  pair.transfers[0].targets.unshift(samples[4].id);
  pair.transfers[1].targets.push(samples[5].id);
  const old = save();
  const staged = prepare(pair);
  assert.equal(staged.matrix, true);
  assert.equal(save(), old);
  assert.throws(() => swap("undo"));
  const view = swap("commit");
  assert.deepEqual(view.samples, staged.workspace.samples);
  assert.equal(view.active_id, last.id);
  assert.equal(view.can_undo_compensation, false);
  assert.equal(view.edit_history.can_undo, false);
  const after = save();
  const original = JSON.parse(old).session.samples;
  const installed = JSON.parse(after).session.samples;
  for (const i of [0, 3]) assert.deepEqual(installed[i], original[i]);
  for (const i of [1, 2, 4, 5]) {
    const target = view.samples[i];
    const a = target.id === first.id || i === 4;
    assert.deepEqual(installed[i].original, original[i].original);
    assert.deepEqual(installed[i].annotations, original[i].annotations);
    assert.deepEqual(installed[i].manual_location, original[i].manual_location);
    assert.equal(target.compensation_source_id, null);
    assert.deepEqual(target.compensation_state.channels, a ? [1, 2, 0] : [0, 1, 2]);
    assert.deepEqual(target.compensation_state.matrix, (a ? model : alternative).matrix);
    assert.deepEqual(target.gates.map(g => g.name), a ? ["Source gate"] : ["Second A", "Second B"]);
    assert.notEqual(target.gates[0].id, view.samples[a ? 0 : 3].gates[0].id);
    if (a) assert.equal(target.gates[0].count, 888);
  }
  assert.equal(new Set(view.samples.flatMap(s => s.gates.map(g => g.id))).size, 9);
  swap("undo");
  assert.equal(save(), old);
  assert.throws(() => swap("undo"));
  swap("redo");
  assert.equal(save(), after);
});

test("a matrix on just the second transfer is copied to its own target only", t => {
  const f = fixture(t);
  f.select(f.other);
  f.call("compensate", alternative);
  const { workspace, matrix } = f.prepare(paired(f));
  assert.equal(matrix, true);
  assert.equal(workspace.samples[1].compensation_state, null);
  assert.deepEqual(workspace.samples[2].compensation_state.matrix, alternative.matrix);
  assert.equal(workspace.samples[2].gates.length, 0);
  assert.deepEqual(workspace.samples[1].gates.map(g => g.name), ["Source gate"]);
  const old = f.save();
  f.tx.discard("one");
  assert.throws(() => f.swap("commit"));
  assert.equal(f.save(), old);
});

test("a later donor rejection discards all staged edits and leaves the previous undo available", t => {
  const f = fixture(t, samples => { samples[2].original.channels[2].label = "incompatible"; });
  f.call("compensate", model);
  f.gate(f.other, "Other");
  f.call("compensate", alternative);
  const pair = paired(f);
  const before = f.save();
  f.prepare(pair.transfers[0]);
  f.swap("commit");
  const live = f.save();
  const commands = [];
  class ObservedAnalyzer extends Analyzer {
    dispatch(command, input) {
      const result = super.dispatch(command, input);
      commands.push(command);
      return result;
    }
    free() { commands.push("free"); super.free(); }
  }
  assert.throws(() => f.prepare({ ...pair, token: "failed" }, () => new ObservedAnalyzer()), /labels/);
  assert.deepEqual(commands, ["set_emission_axis_preferences", "preview_compensation_transfer", "apply_compensation_transfer",
    "preview_template", "apply_template", "preview_compensation_transfer", "free"]);
  assert.throws(() => f.swap("commit", "failed"));
  assert.equal(f.save(), live);
  f.swap("undo");
  assert.equal(f.save(), before);
});

test("specimen transfers reject conflicting scopes, shared recipients and donor chains before use", t => {
  const f = fixture(t);
  const pair = paired(f);
  const [one, two] = pair.transfers;
  const initial = f.save();
  for (const transfers of [
    [], null, [null], [two, one], [one, { ...two, targets: [] }],
    [one, { ...two, targets: one.targets }], [one, { ...two, source: one.source }],
    [one, { ...two, source: f.first.id }], [one, { ...two, targets: [f.source.id] }],
    [one, { ...two, targets: ["missing"] }], [one, { ...two, source: 3 }],
  ]) assert.throws(() => f.prepare({ ...one, transfers }), /changed/);
  assert.throws(() => f.prepare({ ...pair, targets: two.targets }), /changed/);
  assert.throws(() => f.prepare({ ...pair, source: two.source, zh: true }), /变更/);
  assert.throws(() => f.swap("commit"));
  assert.equal(f.save(), initial);
});

test("dependencies, incompatible gains and existing target matrices on subsequent slots block all donors", t => {
  for (const [change, reason] of [
    [f => {
      f.select(f.other);
      f.call("compensate", model);
      f.call("set_compensation_control", { source_id: f.other.id });
    }, /control/],
    [f => { f.select(f.last); f.call("compensate", model); }, /source has no compensation/],
  ]) {
    const f = fixture(t);
    change(f);
    const old = f.save();
    assert.throws(() => f.prepare(paired(f)), reason);
    assert.equal(f.save(), old);
    assert.throws(() => f.swap("commit"));
  }
  for (const [change, reason] of [
    [s => { s.post_gain = [1.5, 1, 1]; }, /gains/],
    [s => { s.original.metadata.UNMIXINGMATRIX = "spectral"; }, /spectral/],
  ]) {
    const f = fixture(t, samples => change(samples[3]));
    const old = f.save();
    assert.throws(() => f.prepare(paired(f)), reason);
    assert.equal(f.save(), old);
    assert.throws(() => f.swap("commit"));
  }
});
