import { bundlePresentation, captureBundle, checkBundleTargets } from "../src/sample-bundle.ts";
import { aliasIdentity } from "../src/channel-aliases.ts";
import { presentationFor } from "../src/project-presentation.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { automaticLayout, reportItem, type ReportLayout } from "../src/report-layout.ts";
import { bindReport, reportGateKey, reportPlotKey } from "../src/report-bindings.ts";
import { defaultReportPlotOptions } from "../src/report-plot-options.ts";
import { archiveReports, readReports } from "../src/report-library.ts";
import { sampleRules } from "../src/report-preferences.ts";
import { exportReportObjects, importReportObjects, automaticReport, copyReport, applyReport, fileReport, sampleTemplate, sampleReportLayout } from "../src/report-transfer.ts";
import type { Sample, Workspace } from "../src/types";

function sample(id = "a"): Sample {
  return {
    id,
    name: "File " + id,
    display_name: "Tube " + id,
    channels: [
      { name: "A", label: "One" },
      { name: "B", label: "Two" },
    ],
    gates: [
      { id: id + "0", name: "Parent", parent_id: null },
      { id: id + "1", name: "Child", parent_id: id + "0" },
      { id: id + "2", name: "Other parent", parent_id: null },
    ],
    plots: [
      {
        id: id + "p",
        name: "Named",
        kind: "scatter",
        visible: true,
        population_gate_id: id + "1",
        settings: { x: 0, y: 1 },
      },
      {
        id: id + "h",
        name: "Hist",
        kind: "histogram",
        visible: true,
        population_gate_id: null,
        settings: { x: 1, y: 0 },
      },
    ],
  } as unknown as Sample;
}
const gateKeys = (s: Sample) => s.gates.slice(0, 2).map((g) => reportGateKey(s.id, g.id, g.parent_id));
const first = (s: Sample) => reportPlotKey(s.id, s.plots[0].id);
function custom(s: Sample) {
  const key = first(s);
  const layout = automaticLayout([key], 2, 2, false, { plots: new Map([[key, 1]]) });
  layout.pages[0].find((item) => item.kind === "gates")!.gateRows = gateKeys(s);
  return layout;
}
const asFile = (layout: ReportLayout, s: Sample) =>
  fileReport(JSON.stringify(bindReport(layout, s, "export")), false);

test("automatic reports use visible available plots, including histograms with irrelevant Y", () => {
  const s = sample();
  s.plots.push({ ...s.plots[0], id: "spectrum", kind: "spectrum" });
  s.plots.push({ ...s.plots[1], id: "hidden", visible: false });
  s.plots[1].settings.y = -1;
  assert.deepEqual(
    automaticReport(s,reportWorkspace(s),sampleRules)
      .pages.flat()
      .filter((r) => r.kind === "plot")
      .map((r) => r.text),
    [first(s), reportPlotKey(s.id, "ah")],
  );
  s.gates[0].available = false;
  assert.equal(
    automaticReport(s,reportWorkspace(s),sampleRules)
      .pages.flat()
      .filter((r) => r.kind === "plot").length,
    1,
  );
  s.unavailable_channels = { 1: "missing" };
  assert.deepEqual(
    automaticReport(s,reportWorkspace(s),sampleRules)
      .pages.flat()
      .map((r) => r.kind),
    ["text", "gates"],
  );
});

test("detached report snapshots map plots, stats and filtered gates; each paste has new IDs", () => {
  const a = sample(),
    b = sample("b");
  const doc = custom(a);
  doc.header = "{sample} {keyword:Study}";
  const clip = copyReport(doc, a, false);
  assert.equal(clip.sourceId, "a");
  assert.equal(clip.pages, 1);
  assert.equal(clip.name, "Tube a");
  assert.equal(clip.staticContent, false);
  doc.pages[0][0].text = "changed";
  a.gates[0].name = "renamed outside";
  a.channels[0].name = "edited";
  a.plots.length = 0;
  b.channels.reverse();
  b.plots[0].settings.x = 1;
  b.plots[0].settings.y = 0;
  b.plots[0].name = "Other title";
  b.gates.push({ ...b.gates[1], id: "other", parent_id: "b2" });
  const pasted = applyReport(clip, b, false);
  assert.deepEqual(
    pasted.pages[0].slice(0, 2).map((i) => i.text),
    [first(b), first(b)],
  );
  assert.deepEqual(pasted.pages[0][2].gateRows, gateKeys(b));
  pasted.pages[0][2].gateRows!.shift();
  const again = applyReport(clip, b, false);
  assert.notEqual(again.pages[0][0].id, pasted.pages[0][0].id);
  assert.deepEqual(again.pages[0][2].gateRows, gateKeys(b));
  assert.equal(again.header, "{sample} {keyword:Study}");
});

test("missing, invisible, ambiguous and incompatible plots never fall through to nearby plots", () => {
  const a = sample(),
    clip = copyReport(custom(a), a, false);
  for (const mutate of [
    (b: Sample) => b.plots.shift(),
    (b: Sample) => (b.plots[0].visible = false),
    (b: Sample) => (b.plots[0].kind = "spectrum"),
    (b: Sample) => (b.channels[0].label = "different marker"),
    (b: Sample) => (b.unavailable_channels = { 0: "missing" }),
    (b: Sample) => b.plots.push({ ...b.plots[0], id: "also", visible: false }),
    (b: Sample) => (b.gates[0].name = "wrong parent"),
    (b: Sample) => (b.gates[1].parent_id = "b2"),
    (b: Sample) => (b.gates[0].available = false),
    (b: Sample) => (b.gates[0].parent_id = "b1"),
    (b: Sample) => b.gates.push({ ...b.gates[0], id: "duplicate" }),
  ]) {
    const b = sample("b");
    mutate(b);
    assert.throws(() => applyReport(clip, b, false), /missing|Check|match/);
    assert.throws(() => applyReport(clip, b, true), /门|图/);
  }
  a.plots[0].visible = false;
  assert.throws(() => copyReport(custom(a), a, false), /visibility/);
});

test("duplicates are safe only for live links in their original sample", () => {
  const a = sample(),
    b = sample("b");
  a.plots.push({ ...a.plots[0], id: "duplicate" });
  const doc = custom(a);
  const clip = copyReport(doc, a, false);
  assert.throws(() => applyReport(clip, b, false), /match/);
  assert.throws(() => applyReport(asFile(doc, a), a, false), /match/);
  const key = first(a);
  a.plots[0].name = "new name";
  a.plots.reverse();
  assert.equal(applyReport(clip, a, false).pages[0][0].text, key);
  a.plots.pop();
  assert.throws(() => applyReport(clip, a, false), /visibility/);
});

test("file v1 bindings resolve full selected paths, reject forged keys and ambiguous leaves", () => {
  const a = sample(),
    b = sample("b"),
    layout = custom(a);
  const clip = asFile(layout, a);
  assert.equal(clip.sourceId, undefined);
  const copy = applyReport(clip, b, false);
  assert.equal(copy.pages[0][0].text, first(b));
  assert.deepEqual(copy.pages[0][2].gateRows, gateKeys(b));
  b.gates.push({ ...b.gates[1], id: "sibling", parent_id: "b2" });
  assert.throws(() => applyReport(clip, b, false), /gates/);
  b.gates.pop();
  const live = fileReport(JSON.stringify(automaticLayout([first(a)], 0, 2)), false);
  assert.throws(() => applyReport(live, b, false), /plot/);
  const partial = bindReport(layout, a, "export");
  partial.pages[0][2].gateRows!.shift();
  assert.throws(() => applyReport(fileReport(JSON.stringify(partial), false), b, false), /gates/);
  assert.throws(() => fileReport("{}", false), /CytoGlint/);
  assert.throws(() => fileReport("invalid", true), /报告模板/);
});

test("explicit gate selection works without plots and detects ambiguous or stale ancestors", () => {
  const a = sample(),
    b = sample("b");
  const doc = automaticLayout([], 1, 2);
  doc.pages[0][0].gateRows = [gateKeys(a)[1]];
  const clip = copyReport(doc, a, false);
  assert.deepEqual(applyReport(clip, b, false).pages[0][0].gateRows, [gateKeys(b)[1]]);
  b.gates.push({ ...b.gates[1], id: "another" });
  assert.throws(() => applyReport(clip, b, false), /gates/);
  a.gates[1].parent_id = "a2";
  assert.throws(() => applyReport(clip, a, false), /gates/);
});

test("fits and experiment-scoped tables stay in their original sample", () => {
  const a = sample(),
    b = sample("b");
  for (const item of [
    reportItem("fit", { text: JSON.stringify(["session", "a", "f1", null, 0, "watson"]) }),
    reportItem("table", {
      table: { saved: true, scope: "0".repeat(64), uid: "11111111-2222-3333-4444-555555555555" },
    }),
  ]) {
    const doc = automaticLayout([], 0, 2);
    doc.pages[0].push(item);
    const clip = copyReport(doc, a, false);
    const next = applyReport(clip, a, false).pages[0][0];
    assert.equal(next.text, item.text);
    assert.deepEqual(next.table, item.table);
    assert.throws(() => applyReport(clip, b, false), /original sample/);
    assert.throws(() => applyReport(asFile(doc, a), a, false), /original sample/);
  }
});

test("warns about literal text or embedded pictures, never accepts external image URLs", () => {
  const a = sample(),
    doc = custom(a);
  assert.equal(copyReport(doc, a, false).staticContent, false);
  doc.header = "研究组 {page}";
  assert.equal(copyReport(doc, a, false).staticContent, true);
  doc.header = "";
  const t = reportItem("text", { text: "{sample}" });
  doc.pages[0].push(t);
  assert.equal(copyReport(doc, a, false).staticContent, false);
  t.text = "Original label";
  assert.equal(copyReport(doc, a, false).staticContent, true);
  doc.pages[0].pop();
  const pic = reportItem("picture", { text: "data:image/png;base64,AAAA" });
  doc.pages[0].push(pic);
  assert.equal(copyReport(doc, a, false).staticContent, true);
  pic.text = "https://invalid.example/image.png";
  assert.throws(() => copyReport(doc, a, false), /CytoGlint/);
});

test("two distinct source plots cannot collapse onto a single renamed target", () => {
  const a = sample(),
    b = sample("b");
  a.plots.push({ ...a.plots[0], id: "second", name: "Second" });
  const layout = automaticReport(a,reportWorkspace(a),sampleRules);
  const clip = copyReport(layout, a, false);
  assert.throws(() => applyReport(clip, b, false), /match/);
  assert.throws(() => applyReport(asFile(layout, a), b, false), /match/);
  b.plots.push({ ...b.plots[0], id: "other", name: "Second" });
  b.plots.reverse();
  assert.deepEqual(
    applyReport(clip, b, false)
      .pages.flat()
      .filter((r) => r.kind === "plot")
      .map((r) => r.text),
    ["bp", "bh", "other"].map((id) => reportPlotKey(b.id, id)),
  );
});

test("matrix and gain blocks resolve from target only, rejecting missing data or columns", () => {
  const a = sample(),
    b = sample("b");
  a.compensation_state = { method: "compensation", channels: [0], matrix: [[0.555123]], weights: null };
  a.native_acquisition = {
    channel_gains: { status: "decoded", value: { A: 987654 } },
    detector_channels: {},
    linear_gain: { status: "missing" },
    height_qc: { status: "missing" },
    area_qc: { status: "missing" },
    laser_powers: { status: "missing" },
    laser_power_percentages: { status: "missing" },
    provenance: null,
  };
  const layout = automaticLayout([], 0, 2);
  layout.pages[0].push(reportItem("matrix"), reportItem("gains"));
  const clip = copyReport(layout, a, false);
  assert.doesNotMatch(JSON.stringify(clip), /555123|987654/);
  assert.throws(() => applyReport(clip, b, false), /matrix/);
  b.compensation_state = { ...a.compensation_state, matrix: [[]] };
  assert.throws(() => applyReport(clip, b, true), /矩阵/);
  b.compensation_state.matrix = [[1]];
  assert.throws(() => applyReport(clip, b, false), /gains/);
  b.native_acquisition = {
    ...a.native_acquisition,
    channel_gains: { status: "decoded", value: { A: 0 } },
  };
  assert.deepEqual(
    applyReport(clip, b, false).pages[0].map((r) => r.kind),
    ["matrix", "gains"],
  );
});

test("stale fit references cannot reuse a nearby sample, channel or parent", () => {
  const a = sample();
  const layout = automaticLayout([], 0, 2);
  const fit = reportItem("fit");
  layout.pages[0].push(fit);
  for (const key of [
    ["session", "b", "f", null, 0, "watson"],
    ["session", "a", "f", "missing", 0, "watson"],
    ["session", "a", "f", null, 2, "watson"],
    ["session", "a"],
  ]) {
    fit.text = JSON.stringify(key);
    assert.throws(() => copyReport(layout, a, false), /fit/);
  }
});

function reportWorkspace(...samples: Sample[]): Workspace {
  return {
    samples,
    active_id: samples.at(-1)!.id,
    plot_views: samples.flatMap(s=>s.plots.map(plot=>({
      sample_id:s.id, id:plot.id,
      data:{sample_id:s.id, plot_id:plot.id, available:true}, gates:[],
    }))),
  } as unknown as Workspace;
}
const portable = (doc: ReportLayout) => doc.pages.map(page=>page.map(({id:_, ...item})=>item));

test("tree and editor share automatic filters, statistics, gate pages and orientation for inactive samples", () => {
  const a = sample(), b = sample("b"), w = reportWorkspace(a,b);
  const options = {
    ...sampleRules,
    runInfo:false, perRow:3, landscape:true, stats:true, header:"Study {sample}", footer:"Page {page}",
    selection:{plots:[first(a)], gatePaths:[JSON.stringify(["Parent"])], plotColumns:["count","gate"]},
  };
  const before = JSON.stringify(w);
  const src = a.plots.map((plot,i) => ({
    key:reportPlotKey(a.id,plot.id), source:{sample:a,plot,view:w.plot_views[i]},
  }));
  const tree = automaticReport(a,w,options);
  const editor = sampleReportLayout(w,a,options,src);
  assert.deepEqual(portable(tree),portable(editor));
  assert.equal(tree.header,options.header);
  assert.equal(tree.footer,options.footer);
  assert.equal(tree.landscape,true);
  const [plot,stats,gates] = tree.pages.flat();
  assert.deepEqual([plot.kind,stats.kind,gates.kind],["plot","plotStats","gates"]);
  assert.deepEqual(stats.columns,["gate","count"]);
  assert.deepEqual(gates.gateRows,[gateKeys(a)[0]]);
  const transferred = applyReport(copyReport(tree,a,false), b, false);
  assert.equal(transferred.pages.flat()[0].text,first(b));
  assert.equal(transferred.pages.flat()[1].text,first(b));
  assert.deepEqual(transferred.pages.flat()[2].gateRows,[gateKeys(b)[0]]);
  assert.equal(JSON.stringify(w),before);
  const empty = automaticReport(a,w,{...options,gates:false,selection:{plots:[]}});
  assert.equal(empty.pages.flat().length,0);
});

test("single-tube acquisition, matrix and gain layouts never leak a specimen owner or borrow missing plots", () => {
  const a = sample(), b = sample("b");
  Object.assign(a, {
    compensation_state:{method:"compensation",channels:[0,1],matrix:[[1,0],[0,1]]},
    native_acquisition:{channel_gains:{status:"decoded",value:{A:123}}},
  });
  const w = reportWorkspace(a,b);
  w.plot_views[0].data.sample_id=b.id;
  const settings = {...sampleRules, acquisition:true,matrix:true,gains:true,stats:true};
  for (const matrix of [false,true]) {
    const doc = automaticReport(a,w,matrix ? settings : sampleRules);
    const items = doc.pages.flat();
    assert.deepEqual(items.filter(i=>i.kind==="plot").map(i=>i.text),[reportPlotKey(a.id,"ah")]);
    assert.ok(items.every(i=>i.ownerId===undefined));
    if (matrix) {
      for (const kind of ["matrix","gains","text","plotStats"]) assert.ok(items.some(i=>i.kind===kind));
      const serialized = JSON.stringify(doc);
      assert.doesNotMatch(serialized, /channel_gains|native_acquisition|compensation_state|column_bits/);
      assert.equal(JSON.parse(copyReport(doc,a,false).raw).header,settings.header);
    }
  }
});

test("transferred label choices survive paste and project restore without mutating manual or legacy layouts", () => {
  const a = sample(), b = sample("b"), w = reportWorkspace(a,b);
  const doc = custom(a);
  const appearance = {...defaultReportPlotOptions,sample:true,gatePercent:false};
  const rules = {...sampleRules,appearance};
  assert.equal(sampleTemplate(doc,sampleRules),doc);
  const withLabels = sampleTemplate(doc,rules);
  assert.equal(doc.appearance,undefined);
  const clip = copyReport(withLabels,a,false);
  appearance.gatePercent=true;
  const pasted = applyReport(clip,b,false);
  assert.equal(pasted.appearance?.gatePercent,false);
  const reopened = readReports(w,archiveReports(w,new Map([[b.id,pasted]])));
  assert.equal(reopened.skipped,0);
  assert.deepEqual(reopened.docs.get(b.id)?.appearance,pasted.appearance);
  const explicit = {...pasted,appearance:null};
  assert.equal(sampleTemplate(explicit,rules).appearance,null);
  assert.equal(applyReport(asFile(explicit,b),a,false).appearance,null);
  assert.equal(applyReport(asFile(doc,a),b,false).appearance,undefined);
  for (const bad of [[], {sample:true}, {...appearance,extra:true}, {...appearance,title:1}])
    assert.throws(()=>fileReport(JSON.stringify({...doc,appearance:bad}),false),/CytoGlint/);
});

test("sample bundle binds plots and gates to every new identity and preserves other report owners",()=>{
  const samples=["a","b","c"].map(sample);
  const owner={samples} as Workspace;
  const snapshot=captureBundle(owner,"a",custom(samples[0]),sampleRules,new Map(),false);
  const recent = samples.map(s=>({sample:s.id,plot:first(s),value:{kind:"density",window:{percent:20}}}));
  const saved=presentationFor(owner,{reports:archiveReports(owner,new Map(samples.slice(0,2).map(s=>[s.id,custom(s)]))),
    eventWindows:recent,
    appearance:{plots:[{sample:"a"},{sample:"b"}]}});
  const raw=JSON.stringify(saved);
  const data=bundlePresentation(owner,owner,saved,snapshot,["b","c"],false);
  assert.deepEqual(data.appearance,{plots:[{sample:"a"}]});
  assert.deepEqual(data.eventWindows,[recent[0]]);
  const {docs,skipped}=readReports(owner,data.reports);
  assert.equal(skipped,0);
  for(const s of samples){
    const items=docs.get(s.id)!.pages.flat();
    assert.equal(items.find(i=>i.kind==="plot")?.text,first(s));
    assert.deepEqual(items.find(i=>i.kind==="gates")?.gateRows,gateKeys(s));
  }
  assert.equal(JSON.stringify(saved),raw);
});

test("sample bundle rejects stale working labels and repeated recipients before staging",()=>{
  const a=sample(),b=sample("b"),owner={samples:[a,b]} as Workspace;
  const clip=captureBundle(owner,a.id,custom(a),sampleRules,new Map(),false);
  const sheet={identity:aliasIdentity(b),values:new Map([[0,"Alternative"]])};
  assert.throws(()=>checkBundleTargets(owner,clip,["b"],new Map([[b.id,sheet]]),false),/aliases differ/);
  assert.throws(()=>checkBundleTargets(owner,clip,["b","b"],new Map(),false),/target/);
  assert.throws(()=>checkBundleTargets(owner,clip,["a"],new Map(),false),/target/);
  b.channels.reverse();
  assert.doesNotThrow(()=>checkBundleTargets(owner,clip,["b"],new Map(),false));
});

test("sample bundle rejects broken late bindings, live overlays and fit owners without altering the book",()=>{
  const a=sample(),b=sample("b"),c=sample("c"),owner={samples:[a,b,c]} as Workspace;
  const clip=captureBundle(owner,a.id,custom(a),sampleRules,new Map(),false);
  const original=presentationFor(owner,{reports:archiveReports(owner,new Map([[a.id,custom(a)]]))})!;
  const snapshot=JSON.stringify(original);
  const check=(after:Workspace,fields:Partial<typeof original>)=>
    bundlePresentation(owner,after,{...original,...fields},clip,["b","c"],false);
  assert.throws(()=>check(owner,{fits:{rows:[{input:{sample_id:"b"}}]}}),/fits/);
  assert.throws(()=>check(owner,{overlays:[{sample:"a",value:{layers:[{id:first(c)}]}}]}),/overlays/);
  assert.throws(()=>check({...owner,samples:[a,b,{...c,plots:[]}]},{}));
  assert.equal(JSON.stringify(original),snapshot);
});

test("the standard two-up sample report keeps the summary, plots and corresponding statistics together", () => {
  const a=sample(), w=reportWorkspace(a);
  const doc=automaticReport(a,w,sampleRules);
  const [lead,p1,p2,s1,s2] = doc.pages[0];
  assert.deepEqual([lead,p1,p2,s1,s2].map(r=>r.kind), ["text","plot","plot","plotStats","plotStats"]);
  assert.equal(lead.text, "{runTime}   ·   {cytometer}   ·   {acquisitionSoftware}");
  assert.ok(lead.y+lead.h<=p1.y && p1.y===p2.y && p1.x+p1.w<p2.x);
  for (const [plot,table] of [[p1,s1],[p2,s2]]) {
    assert.equal(plot.text,table.text);
    assert.equal(plot.x,table.x);
    assert.equal(plot.w,table.w);
    assert.equal(plot.y+plot.h,table.y);
  }
  assert.deepEqual(s1.columns, ["gate","count","parent","x.mean","y.mean"]);
  assert.deepEqual(s2.columns, ["gate","count","parent","x.mean"]);
  for (const landscape of [false,true]) for (const perRow of [1,2,3,4])
    for (const selection of [undefined,sampleRules.selection]) {
      const layout=automaticReport(a,w,{...sampleRules,landscape,perRow,selection});
      assert.ok(layout.pages[0].some(r=>r.kind==="plot"));
      for (const r of layout.pages.flat()) assert.ok(r.y+r.h<=(landscape?760:1074)-46);
    }
  const scope=automaticReport(a,w,{...sampleRules,acquisition:true}).pages.flat().map(i=>i.text).join(" ");
  for (const token of ["{runTime}","{cytometer}","{operator}","{file}","{acquisitionSoftware}"])
    assert.equal(scope.split(token).length,2);
  const legacy=automaticReport(a,w,{...sampleRules,stats:false,runInfo:false,selection:undefined});
  assert.deepEqual(legacy.pages.flat().map(i=>i.kind),["plot","plot","gates"]);
});

test("object files transfer only selected rows, complete paths and live plot bindings across projects", () => {
  const a = sample("secret-id"), b = sample("target");
  const layout = custom(a);
  const gates = layout.pages[0].find(row => row.kind === "gates")!;
  gates.gateRows = gateKeys(a).slice(1);
  const rows = [...layout.pages, [], [reportItem("text", {text: "{sample}"} )]];
  const before = structuredClone(rows);
  const raw = exportReportObjects({rows, first: gates.id, page: 0}, false, a, false);
  assert.doesNotMatch(raw, /secret-id|"header"|"footer"|"id"|ownerId/);
  assert.deepEqual(rows, before);
  b.gates.push({...b.gates[1], id: "cousin", parent_id: b.gates[2].id});
  const next = importReportObjects(raw,b,false);
  assert.equal(next.rows.length, rows.length);
  assert.deepEqual(next.rows.at(-2), []);
  assert.equal(next.rows.at(-1)?.[0].text, "{sample}");
  assert.deepEqual(next.rows.flat().find(r => r.kind === "gates")!.gateRows,gateKeys(b).slice(1));
  assert.deepEqual(next.rows.flat().filter(r=>r.kind.startsWith("plot")).map(r=>r.text), [first(b), first(b)]);
  assert.notEqual(next.first, rows[0][0].id);
  b.gates[0].name = "Unrelated";
  assert.throws(() => importReportObjects(raw,b,true), /父级/);
});

test("selection transfer fails as a unit on duplicate names, hidden plots, mismatched channels or a missing reference", () => {
  const a = sample();
  const rows = custom(a).pages;
  const encode = () => exportReportObjects({rows, first: rows[0][0].id, page: 0}, false, a, false);
  const raw = encode();
  const b = sample("b");
  b.plots[0].visible = false;
  assert.throws(() => importReportObjects(raw,b,false), /visibility/);
  b.plots[0].visible = true;
  b.channels[0].label = "Other";
  assert.throws(() => importReportObjects(raw,b,false), /channels/);
  b.channels[0].label = "One";
  b.plots.push({...b.plots[0],id:"duplicate"});
  assert.throws(() => importReportObjects(raw,b,false), /Several plots/);
  a.gates.push({...a.gates[0],id:"duplicate"});
  assert.throws(encode, /duplicate gates/);
});

test("object file input rejects whole reports, foreign owners, linked fits, unsafe pictures and malformed files", () => {
  const a = sample();
  const rows = [[reportItem("box")]];
  const pick = {rows, first:rows[0][0].id,page:0};
  const text = exportReportObjects(pick,false,a,false);
  const read = (s:string)=>importReportObjects(s,a,false);
  const change = (patch:object) => {
    const parsed = JSON.parse(text);
    Object.assign(parsed.pages[0][0],patch);
    return JSON.stringify(parsed);
  };
  for (const raw of [JSON.stringify(custom(a)), "{", "null", change({ownerId:"a"}),
      change({kind:"picture",text:"https://invalid.example"}), change({kind:"fit"}),
      change({kind:"gates",gateRows:['["Parent",1]']}), JSON.stringify({...JSON.parse(text),pages:[[]]})])
    assert.throws(()=>read(raw));
  assert.throws(()=>exportReportObjects({...pick,rows:[[reportItem("fit")]]},false,a,true),/拟合/);
});
