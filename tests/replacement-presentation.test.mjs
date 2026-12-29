import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ENGINE_VERSION } from "../src/engine-version.ts";
import { defaultFormat } from "../src/plot-format.ts";
import { resolveGateColor, showsEventColor } from "../src/gate-appearance.ts";
import { archiveAppearance, archiveGateStyles, restoreAppearance, restoreGateStyles } from "../src/style-archive.ts";
import { labelKey, archivePlots, restorePlots } from "../src/plot-archive.ts";
import { boundPresentation, encodeWebProject, presentationFor, splitPresentation } from "../src/project-presentation.ts";
import { replacementTargets } from "../src/template-drop.ts";
import { analysisIds, applyWithPresentation, takePresentationCopy, copyGateStyles,
  copyGateOrders, copyGateFormats, copyLabelOffsets } from "../src/replacement-presentation.ts";

const engine = new URL(`../public/wasm/${ENGINE_VERSION}/`, import.meta.url);
const { default: init, Analyzer } = await import(new URL("flow_core.js", engine));
await init({ module_or_path: readFileSync(new URL("flow_core_bg.wasm", engine)) });

const rectangle = {type:"rectangle", x_min:1, x_max:7, y_min:1, y_max:6};
const settings = {x:0, y:1, x_transform:{type:"linear"}, y_transform:{type:"linear"}, max_points:100};
const pos = (s, p) => labelKey(undefined, s, s.plots[p]);
const style = {color:"#a4215c", colorMembers:false, text:"gate", digits:3};

function setup(t) {
  const a = new Analyzer();
  t.after(() => a.free());
  const call = (cmd, payload = {}) => JSON.parse(a.dispatch(cmd, JSON.stringify(payload)));
  const ids = [500, 501, 502].map(events => call("demo", {events}).active_id);
  const select = id => call("select_sample", {id});
  const gate = (plot_id, name, shape = rectangle) => call("add_gate", {plot_id, name, shape});
  const old = select(ids[1]).samples[1];
  gate(old.active_plot_id, "Old");
  call("set_post_gain", {sample_id:old.id, channels:old.channels.map(c => c.name), gains:[2,1,1,1,1,1]});
  const donor = select(ids[0]).samples[0];
  call("set_plot", {plot_id:donor.active_plot_id, settings});
  const parent = gate(donor.active_plot_id, "Parent").gates[0];
  const child = call("create_plot", {kind:"scatter", name:"Child", population_gate_id:parent.id, settings});
  gate(child.active_plot_id, "Manual", {...rectangle, x_max:2.5});
  gate(child.active_plot_id, "Automatic");
  gate(child.active_plot_id, "Black");
  call("compensate", {method:"compensation", channels:[2,3], matrix:[[1,0],[0.1,1]]});
  const doc = JSON.parse(a.export_project());
  const [first] = doc.session.samples;
  // Display order intentionally differs from vector order.
  first.plots[0].order = 1;
  first.plots[1].order = 0;
  const bits = x => new Uint32Array(new Float32Array([x]).buffer)[0];
  doc.session.samples.forEach(({ original }, i) => {
    const [x,y] = original.column_bits;
    x.fill(bits(12)).fill(bits(3), 0, [300,110,210][i]).fill(bits(1), 0, [20,60,40][i]);
    y.fill(bits(4));
  });
  const before = JSON.parse(a.import_project(JSON.stringify(doc)));
  const [source, target] = before.samples;
  const [p,m,auto,black] = source.gates.map(g => g.id);
  const oldGate = target.gates[0].id;
  const initial = {
    styles:new Map([[source.id,new Map([[m,style],[black,{blackOnCreate:true}]])],
      [target.id,new Map([[oldGate,{color:"#16863b"}]])]]),
    offsets:new Map([[pos(source,0),new Map([[p,[0.3,-0.15]]])],
      [pos(source,1),new Map([[m,[0.15,0.2]],[auto,[-0.2,0.2]]])],
      [pos(target,0),new Map([[oldGate,[0,0.4]]])]]),
    orders:new Map([[source.id,[p,m,auto,black]],[target.id,[oldGate]]]),
    custom:new Map([[source.plots[0].id,{format:{...defaultFormat, point:"#ab1234", gateWidth:3,
      objects:{gateLabel:{autoColor:true}}}}]]),
  };
  const native = id => id === p ? "#e85502" : undefined;
  return { a, call, ids, select, gate, source, initial, before, native };
}

function copyPresentation(old, ids, native) {
  return {
    styles:copyGateStyles(old.styles, ids, native), orders:copyGateOrders(old.orders, ids),
    offsets:copyLabelOffsets(old.offsets, ids), custom:copyGateFormats(old.custom, ids, defaultFormat),
  };
}
function archive(w, state) {
  const { labels } = archivePlots(w, undefined, state.offsets, new Map(), () => undefined);
  return presentationFor(w, { labels, gateStyles:archiveGateStyles(w, state.styles, state.orders),
    appearance:archiveAppearance(w, state.custom) });
}

for (const specimen of [false, true]) test(`${specimen ? "specimen" : "sample"} drop keeps colors and offsets across undo, redo and project reopen`, t => {
  const {a, call, ids, select, source, initial, before, native} = setup(t);
  const destination = specimen ? {kind:"node", id:"sp"} : {kind:"sample", id:ids[1]};
  const targets = replacementTargets(ids[0], destination, {nodes:[{id:"sp",kind:"specimen",sample_ids:ids}]}, 10, 20);
  const old = JSON.parse(a.export_project()).session.samples;
  const request = {source_id:ids[0], targets};
  const next = call("replace_sample_analysis", request);
  const state = copyPresentation(initial, analysisIds(next, source.id, targets), native);
  const saved = archive(next, state);
  assert.deepEqual(saved.labels.length, 2 * (1 + targets.length));
  assert.deepEqual(next.samples[0].gates, source.gates);
  const current = JSON.parse(a.export_project()).session.samples;
  if (!specimen) assert.deepEqual(current[2], old[2]);
  for (const [index, id] of targets.entries()) {
    const sample = next.samples[index+1];
    const [parent, manual, automatic, black] = sample.gates;
    const styles = state.styles.get(id);
    assert.deepEqual(current[index+1].original, old[index+1].original);
    assert.deepEqual(current[index+1].post_gain, old[index+1].post_gain);
    assert.deepEqual(sample.compensation_state, source.compensation_state);
    assert.equal(parent.count, [110,210][index]);
    assert.equal(parent.percent_parent, 100*parent.count/sample.events);
    assert.equal(manual.count, [60,40][index]);
    assert.equal(manual.percent_parent, 100*manual.count/parent.count);
    assert.notEqual(parent.percent_parent, source.gates[0].percent_parent);
    assert.deepEqual(styles.get(manual.id), style);
    assert.notEqual(styles.get(manual.id), style);
    assert.deepEqual(styles.get(black.id), {blackOnCreate:true});
    assert.equal(resolveGateColor(parent.id, defaultFormat, styles.get(parent.id)), "#e85502");
    assert.equal(resolveGateColor(automatic.id, defaultFormat, styles.get(automatic.id)),
      resolveGateColor(source.gates[2].id, defaultFormat));
    assert.equal(showsEventColor(defaultFormat, styles.get(automatic.id)), false);
    assert.equal(showsEventColor(defaultFormat, styles.get(manual.id)), false);
    assert.deepEqual(state.offsets.get(pos(sample,0)).get(parent.id), [0.3,-0.15]);
    assert.deepEqual(state.offsets.get(pos(sample,1)).get(manual.id), [0.15,0.2]);
    assert.deepEqual(saved.gateStyles.priorities.find(r=>r.sample===id).order, sample.gates.map(g=>g.id));
    const format = state.custom.get(sample.plots[0].id).format;
    assert.equal(format.gateWidth, 3);
    assert.equal(format.objects.gateLabel.autoColor, true);
    assert.equal(format.point, defaultFormat.point);
  }
  select(targets.at(-1));
  assert.deepEqual(archive(call("undo_edit"), state), archive(before, initial));
  assert.deepEqual(JSON.parse(a.export_project()).session.samples, old);
  const redone = call("redo_edit");
  assert.deepEqual(archive(redone, state), saved);
  const project = splitPresentation(encodeWebProject(a.export_project(), saved));
  const b = new Analyzer();
  t.after(() => b.free());
  const reopened = JSON.parse(b.import_project(project.text));
  const presentation = boundPresentation(reopened, project.presentation);
  const gates = restoreGateStyles(presentation.gateStyles, reopened);
  const plots = restorePlots(reopened, undefined, presentation);
  const formats = restoreAppearance(presentation.appearance, reopened);
  assert.equal(gates.invalid + plots.skipped + formats.invalid, 0);
  assert.deepEqual(archive(reopened, {...gates,...plots,...formats}), saved);
  assert.deepEqual(reopened.samples[1].gates, next.samples[1].gates);
});

test("append maps reordered source plots to their new IDs and leaves the original target graph alone", async t => {
  const {call, ids, source, initial, native, before} = setup(t);
  const plan = {source_id:source.id, targets:[ids[1]], mode:"append"};
  const next = await applyWithPresentation(Promise.resolve(call("apply_template",plan)), source.id, plan);
  const copy = takePresentationCopy(next);
  assert.equal(takePresentationCopy(next), undefined);
  const state = copyPresentation(initial, copy, native);
  const target = next.samples[1];
  assert.equal(target.plots.length, 3);
  assert.equal(target.plots[1].name, "Child");
  assert.deepEqual(state.offsets.get(pos(target,1)).get(target.gates[2].id), [0.15,0.2]);
  assert.deepEqual(state.offsets.get(pos(target,2)).get(target.gates[1].id), [0.3,-0.15]);
  assert.equal(state.offsets.get(pos(target,0)), initial.offsets.get(pos(target,0)));
  assert.equal(state.styles.get(target.id).get(target.gates[0].id).color, "#16863b");
  assert.equal(state.styles.get(target.id).get(target.gates[2].id).color, style.color);
  assert.deepEqual(archive(call("undo_edit"), state), archive(before, initial));
  for (const [from, mode] of [[undefined,"replace"], [source.id,"match"], [source.id,"plot"]]) {
    const view = await applyWithPresentation(Promise.resolve(before), from, {mode,targets:[ids[1]]});
    assert.equal(takePresentationCopy(view), undefined);
  }
});

test("undo followed by another replacement or a new gate cannot leak the prior style", t => {
  const {call, ids, source, initial, select, gate, native} = setup(t);
  const request = {source_id:source.id,targets:[ids[1]]};
  const first = call("replace_sample_analysis", request);
  const state = copyPresentation(initial, analysisIds(first, source.id, request.targets), native);
  call("undo_edit");
  const second = call("replace_sample_analysis", request);
  const newIds = analysisIds(second, source.id, request.targets);
  const repeat = copyPresentation(state, newIds, native);
  const target = second.samples[1];
  assert.notEqual(target.gates[0].id, first.samples[1].gates[0].id);
  assert.equal(archive(second, repeat).labels.length, 4);
  select(target.id);
  const deleted = target.gates[1].id;
  call("delete_gate", {id:deleted});
  const fresh = gate(target.plots[1].id, "Fresh").gates.at(-1);
  assert.notEqual(fresh.id, deleted);
  assert.equal(repeat.styles.get(target.id).has(fresh.id), false);
  assert.equal(repeat.offsets.get(pos(target,1)).has(fresh.id), false);
});

test("a workspace specimen template copies its presentation without opting into a gain or matrix transfer", async t => {
  const {call, ids, source, initial, native, before} = setup(t);
  const template = call("export_template", {sample_id:source.id});
  const plan = {template, targets:ids.slice(1), mode:"replace"};
  const next = await applyWithPresentation(Promise.resolve(call("apply_template", plan)), source.id, plan);
  const state = copyPresentation(initial, takePresentationCopy(next), native);
  for (const [i, target] of next.samples.entries()) {
    if (i === 0) continue;
    assert.deepEqual(target.post_gain, before.samples[i].post_gain);
    assert.deepEqual(target.compensation_state, before.samples[i].compensation_state);
    assert.deepEqual(state.styles.get(target.id).get(target.gates[1].id), style);
    assert.deepEqual(state.offsets.get(pos(target,1)).get(target.gates[2].id), [-0.2,0.2]);
  }
  call("undo_edit");
  assert.deepEqual(archive(call("undo_edit"), state), archive(before, initial));
});

test("a second transfer keeps the first palette, respects plot overrides and skips malformed archived swatches", t => {
  const {call, ids, source, initial, native} = setup(t);
  const first = call("replace_sample_analysis", {source_id:source.id,targets:[ids[1]]});
  const state = copyPresentation(initial, analysisIds(first, source.id, [ids[1]]), native);
  const second = call("replace_sample_analysis", {source_id:ids[1],targets:[ids[2]]});
  const copy = copyPresentation(state, analysisIds(second, ids[1], [ids[2]]), native);
  const dest = second.samples[2], gate = dest.gates[0].id;
  const ink = copy.styles.get(dest.id).get(gate);
  assert.equal(resolveGateColor(gate, defaultFormat, ink), "#e85502");
  assert.equal(resolveGateColor(gate, {...defaultFormat, sourceColors:false}, ink), defaultFormat.gateColor);
  const raw = archive(second, copy).gateStyles;
  raw.gates.find(g => g.gate === gate).style.paletteColor = "red";
  const restored = restoreGateStyles(raw, second);
  assert.equal(restored.invalid, 1);
  assert.equal(restored.styles.get(dest.id).has(gate), false);
});
