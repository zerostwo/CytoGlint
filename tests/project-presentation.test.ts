import { test } from "node:test";
import assert from "node:assert/strict";
import type { PlotState, Sample, Workspace } from "../src/types";
import {
  splitPresentation,
  checkedServerProject,
  encodeWebProject,
  isProjectFormat,
  serializePresentation,
  embedPresentation,
  presentationFor,
  boundPresentation,
} from "../src/project-presentation.ts";
import { overlayAfterBi, archivePlots, restorePlots, replaceWell, overlayKey, labelKey } from "../src/plot-archive.ts";
import { projectionKey, choiceId } from "../src/overlay-query.ts";
import { addLayers } from "../src/overlay-data.ts";
import type { AppliedOverlay } from "../src/overlay-workspace";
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
  const w = { samples: [base, other], plot_views: [] } as unknown as Workspace;
  return { base, plot, other, w };
}

test("An optional presentation can be stripped without parsing, rounding or rewriting event JSON", () => {
  const { w } = fixture();
  const plain =
    '{"format":"flowforge-project","version":74,"large":18446744073709551615,"nested":{"quote":"{[]}"}}';
  const data = presentationFor(w, {
    fits: [{ name: '界面 \\"}, " quoted\n { [😀] }', values: [1, 2, {}, []] }],
  })!;
  const saved = embedPresentation(plain, data);
  assert.deepEqual(splitPresentation(saved), { text: plain, presentation: data });
  assert.equal(JSON.parse(saved).flowforge_presentation.version, 1);
  assert.equal(splitPresentation(plain).text, plain);
  assert.equal(presentationFor(w, {}), undefined);
  assert.throws(() => embedPresentation(saved, data));
  assert.throws(() => splitPresentation('{"flowforge_presentation":{} "version":8}'));
  assert.throws(() => splitPresentation('{"flowforge_presentation":null,"version":8}'));
  assert.throws(() => splitPresentation('{"flowforge_presentation":{'));
});
test("The header is bounded in bytes and nesting on import and export", () => {
  const { w } = fixture();
  const data = presentationFor(w, { fits: "细".repeat(350000) })!;
  assert.throws(() => serializePresentation(data));
  assert.throws(() => splitPresentation(JSON.stringify({ flowforge_presentation: data, version: 2 })));
  assert.throws(() =>
    splitPresentation(
      '{"flowforge_presentation":{"x":' + "[".repeat(70) + "]".repeat(70) + '},"version":2}',
    ),
  );
});
test("Refuse unknown settings versions, channel permutations and count changes even with identical IDs", () => {
  const { w, base } = fixture();
  const stored = presentationFor(w, { appearance: {} })!;
  assert.equal(boundPresentation(w, stored), stored);
  assert.equal(boundPresentation(w, { ...stored, version: 2 }), undefined);
  base.channels.reverse();
  assert.equal(boundPresentation(w, stored), undefined);
  base.channels.reverse();
  base.events++;
  assert.equal(boundPresentation(w, stored), undefined);
});
function drawing() {
  const { base, other, w, plot } = fixture();
  const key = projectionKey(base, plot);
  const entry: AppliedOverlay = {
    key,
    layers: addLayers([], [choiceId(base.id, null), choiceId(other.id, "b")]),
    gates: [
      { name: "M1", shape: { type: "ellipse", cx: 0, cy: 0, angle: 0, rx: 2, ry: 3 } },
      {
        name: "M2",
        shape: {
          type: "polygon",
          vertices: [
            [1, 1],
            [0, 2],
            [1, 3],
          ],
        },
      },
    ],
    legend: true,
    position: { x: 123, y: 74 },
    normalize: true,
    style: "half",
    smooth: false,
    fill: "tinted",
  };
  return { base, other, w, plot, key, entry };
}
test("Bi edits requery layers without moving old guides, retargeting channels or substituting missing samples",()=>{
  const {w,base,plot,entry}=drawing();
  const from={type:"logicle" as const,t:65536,m:4.5,a:0,w:0.5};
  plot.settings.x_transform=from;
  entry.key=projectionKey(base,plot);
  const next=structuredClone(w), owner=next.samples[0], target=owner.plots[0];
  target.settings.x_transform={...from,w:1.5};
  assert.equal(overlayAfterBi(next,base,plot,entry),undefined);
  entry.gates=[];
  const changed=overlayAfterBi(next,base,plot,entry)!;
  assert.equal(changed.key,projectionKey(owner,target));
  assert.notEqual(changed.key,entry.key);
  assert.deepEqual(changed.layers.map(l=>l.id),entry.layers.map(l=>l.id));
  assert.equal(overlayAfterBi(w,base,plot,entry),undefined);
  target.settings.x=1;
  assert.equal(overlayAfterBi(next,base,plot,entry),undefined);
  target.settings.x=0;
  target.settings.x_transform={type:"linear"};
  assert.equal(overlayAfterBi(next,base,plot,entry),undefined);
  target.settings.x_transform={...from,w:1};
  next.samples.pop();
  assert.equal(overlayAfterBi(next,base,plot,entry),undefined);
});

test("Only active-well label positions, overlay choices and volumes are archived and rebound to the destination", () => {
  const { base, w, plot, key, entry } = drawing();
  const offsets = new Map([["a", [0.01, 0.25] as const]]);
  const perPlot = new Map([[labelKey("B2", base, plot), offsets]]);
  const settings = new Map([
    [overlayKey("B2", key), entry],
    [overlayKey("C3", key), { ...entry, legend: false }],
  ]);
  const data = archivePlots(w, "B2", perPlot, settings, (id) =>
    id === base.id ? { volume: 1, dilution: 2, unit: "mL" } : undefined,
  );
  assert.equal(data.overlays!.length, 1);
  const all = restorePlots(w, undefined, JSON.parse(JSON.stringify(data)));
  assert.equal(all.skipped, 0);
  assert.equal(all.layers.get(overlayKey(undefined, key))!.legend, true);
  assert.deepEqual(all.offsets.get(labelKey(undefined, base, plot)), offsets);
  assert.equal(all.volumes.get(base.id)?.volume, 1);
  assert.equal(all.layers.get(overlayKey("B2", key)), undefined);
  const replaced = replaceWell(settings, "B2", new Map());
  assert.equal(replaced.size, 1);
  assert.equal(replaced.get(overlayKey("C3", key))!.legend, false);
  assert.equal(restorePlots(w, "B2", {}).layers.size, 0);
});
test("Bad axes, stale layers and malformed gates cannot reduce an overlay silently or substitute a saved preview", () => {
  const { base, w, plot, key, entry } = drawing();
  const read = (value: unknown) =>
    restorePlots(w, "B2", { overlays: [{ sample: base.id, plot: plot.id, value }] });
  for (const patch of [
    { key: key + "x" },
    { layers: [entry.layers[0], entry.layers[0]] },
    { layers: entry.layers.map((l) => ({ ...l, visible: false })) },
    { position: { x: "2", y: 2 } },
    { layers: [{ ...entry.layers[0], color: "red" }] },
    { layers: [{ ...entry.layers[0], opacity: 105 }] },
    { layers: [{ ...entry.layers[0], marker: "wrong" }] },
    { layers: [{ ...entry.layers[0], weight: Infinity }] },
    { gates: [{ name: "M1", shape: { type: "range", min: 0, max: 1 } }] },
    { gates: [{ name: "M1", shape: { type: "polygon", vertices: [] } }] },
    { gates: [{ name: "M1", shape: { type: "ellipse", cx: 1, cy: 1, rx: -4, ry: 2, angle: 0 } }] },
  ]) {
    const result = read({ ...entry, ...patch });
    assert.equal(result.skipped, 1);
    assert.equal(result.layers.size, 0);
  }
  const injected = read({
    ...entry,
    layers: entry.layers.map((l) => ({ ...l, source: { count: 999 } })),
    preview: { points: [1] },
  });
  const clean = injected.layers.get(overlayKey("B2", key))!;
  assert.ok(clean && !("preview" in clean) && !("source" in clean.layers[0]));
  w.samples.pop();
  assert.equal(read(entry).skipped, 1);
});
test("Reject invalid volume units and off-project label references", () => {
  const { w, plot, base } = drawing();
  const result = restorePlots(w, undefined, {
    volumes: [{ sample: base.id, value: { unit: "oz", volume: 20, dilution: 1 } }],
    labels: [{ sample: base.id, plot: plot.id, value: [["no-such-gate", [0, 0]]] }],
  });
  assert.equal(result.skipped, 2);
  assert.equal(result.volumes.size + result.offsets.size, 0);
});

test("workspace title round trips independently of global preferences and per-plot styles",()=>{
  const {w}=fixture();
  for(const visible of [false,true]) {
    const header = presentationFor(w,{workspaceTitle:visible})!;
    const saved = embedPresentation('{"version":1}',header);
    const project=splitPresentation(saved);
    assert.equal(boundPresentation(w,project.presentation)?.workspaceTitle,visible);
    assert.equal(boundPresentation({...w,samples:[]},header),undefined);
    assert.equal(boundPresentation(w,presentationFor(w,{appearance:{}}))?.workspaceTitle,undefined);
  }
});

test("Only eligible plots keep display limits, including minimized plots. Never archive event lists",()=>{
  const {w,base,other,plot}=fixture();
  const owner={...plot,id:"density",kind:"density" as const,visible:false};
  other.plots.push(owner,{...plot,id:"hist",kind:"histogram"});
  const limits=new Map<string,{percent:number}|{count:number}>([
    [plot.id,{percent:0.051}],[owner.id,{count:11}],["hist",{count:4}],["orphan",{count:12}]
  ]);
  const data=archivePlots(w,"a",new Map(),new Map(),()=>undefined,limits);
  assert.deepEqual(data.eventWindows,[
    {sample:base.id,plot:plot.id,value:{kind:"scatter",window:{percent:0.051}}},
    {sample:other.id,plot:owner.id,value:{kind:"density",window:{count:11}}}
  ]);
  const text=embedPresentation('{"version":15}',presentationFor(w,data)!);
  const loaded=restorePlots(w,"b",boundPresentation(w,splitPresentation(text).presentation)!);
  assert.equal(loaded.skipped,0);
  assert.equal(loaded.limits.size,2);
  assert.deepEqual(loaded.limits.get(plot.id),{percent:0.051});
  assert.deepEqual(loaded.limits.get(owner.id),{count:11});
  assert.equal(archivePlots(w,"b",new Map(),new Map(),()=>undefined).eventWindows,undefined);
  base.events++;
  assert.equal(boundPresentation(w,splitPresentation(text).presentation),undefined);
});

test("Reject unknown, mismatched or ambiguous plot bindings and malformed recent event settings",()=>{
  const {w,base,other,plot}=fixture();
  const good={sample:base.id,plot:plot.id,value:{kind:"scatter",window:{count:5}}};
  for(const row of [{...good,sample:other.id},{...good,plot:"other"},{...good,value:null},
      {...good,value:{kind:"density",window:{count:5}}},{...good,value:{kind:"scatter",window:{count:0}}}]){
    const read=restorePlots(w,undefined,{eventWindows:[row]});
    assert.equal(read.skipped,1);assert.equal(read.limits.size,0);
  }
  assert.equal(restorePlots(w,undefined,{eventWindows:[good,good]}).skipped,1);
  assert.equal(restorePlots(w,undefined,{eventWindows:{}}).skipped,1);
  other.plots.push({...plot});
  assert.equal(restorePlots(w,undefined,{eventWindows:[good]}).limits.size,0);
});

test("New Web files guard the required format and restore the original engine document exactly", async () => {
  const raw = '{"format":"flowforge-project","version":77,"huge":18446744073709551615,"sample":"flowforge-web-002"}';
  const data = presentationFor(fixture().w,{channelAliases:["别名"],qcHistory:{enabled:true}})!;
  assert.ok(isProjectFormat("flowforge-project"));
  assert.ok(isProjectFormat("flowforge-web-002"));
  assert.ok(!isProjectFormat("flowforge-web-003"));
  assert.throws(()=>encodeWebProject(raw.replace("flowforge-project","unknown")));
  assert.throws(()=>encodeWebProject(encodeWebProject(raw)));
  for (const settings of [undefined, data]) {
    const file = encodeWebProject(raw,settings);
    assert.equal(JSON.parse(file).format,"flowforge-web-002");
    assert.equal(JSON.parse(file).version,77);
    assert.equal(splitPresentation(file).text,raw);
    assert.deepEqual(splitPresentation(file).presentation,settings);
    const blob = new Blob([file]);
    assert.equal(await checkedServerProject(blob,settings),blob);
  }
  const sorted = Object.fromEntries(Object.entries(data).sort()) as typeof data;
  const server = new Blob([encodeWebProject(raw, sorted)]);
  assert.equal(await checkedServerProject(server,data),server);
  await assert.rejects(checkedServerProject(server));
  await assert.rejects(checkedServerProject(server,{...data,channelAliases:[]}));
  await assert.rejects(checkedServerProject(new Blob([raw])));
  await assert.rejects(checkedServerProject(new Blob([embedPresentation(raw,data)]),data));
  assert.throws(()=>splitPresentation(encodeWebProject(raw,data).replace('"version":1','"version":2')));
});
