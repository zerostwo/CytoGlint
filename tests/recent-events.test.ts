import { test } from "node:test";
import assert from "node:assert/strict";
import type { PlotView, PlotData, Workspace, PlotState } from "../src/types";
import {
  parseWindow, readEventWindow, replaceWindows, percentInput,
  validWindow,
  latestSize,
  eligibleWindow, windowTargets, windowJobs, updateWindows,
} from "../src/recent-events.ts";
import { resetHint } from "../src/axis-reset.ts";

test("recent events accept only finite, unambiguous positive limits", () => {
  assert.deepEqual(parseWindow("percent", ".1"), { percent: 0.1 });
  assert.deepEqual(parseWindow("count", " 2500 "), { count: 2500 });
  assert.equal(parseWindow("all", "-1"), null);
  for (const bad of ["1.5", "NaN", "-0", "0", "4294967296", "1e30", "3em", ""])
    assert.equal(parseWindow("count", bad), undefined);
  for (const bad of ["101", "-1", "0", "NaN", "0x12", ""])
    assert.equal(parseWindow("percent", bad), undefined);
  assert.equal(eligibleWindow("histogram"), false);
  assert.equal(eligibleWindow("contour"), true);
});
test("windows follow the parent, cap counts, and include a positive tail", () => {
  assert.equal(latestSize(0, { percent: 100 }), 0);
  assert.equal(latestSize(1, { percent: 0.5 }), 1);
  assert.equal(latestSize(99, { count: 200 }), 99);
  assert.equal(latestSize(118221, { percent: 10 }), 11823);
});
test("rejects stale sample, plot, counts, bounds and row identities before painting", () => {
  const view: PlotView = {
    sample_id: "s",
    id: "p",
    gates: [],
    data: {
      total: 100,
      population_total: 70,
      points: [],
      shown: 0,
      bounds: [0, 1, 0, 1],
    },
  };
  const result: PlotData = {
    ...view.data,
    sample_id: "s",
    plot_id: "p",
    indices: [90, 96],
    points: [
      [0, 0, true],
      [0, 1, false],
    ],
    shown: 2,
    population_total: 2,
    full_population_total: 70,
  };
  assert(validWindow(view, { count: 2 }, result));
  for (const changed of [
    { plot_id: "p3" },
    { sample_id: "s2" },
    { full_population_total: 71 },
    { population_total: 3 },
    { shown: 3 },
    { indices: [98, 100] },
    { indices: [90, 90] },
    { bounds: [0, 1, 0, 2] as PlotData["bounds"] },
  ]) {
    assert(!validWindow(view, { count: 2 }, { ...result, ...changed }));
  }
  assert.match(
    resetHint(false, { kind: "scatter", id: "p" } as any, result),
    /both ends/,
  );
});

function roster() {
  const plots = ["scatter","density","scatter","contour","histogram","spectrum","density","scatter","scatter"]
    .map((kind,i) => ({kind, id:"p"+i, name:"Plot "+i, visible:i!==6} as PlotState));
  const workspace = {samples:[{id:"s", plots}]} as Workspace;
  const views = plots.map((p,i) => ({
    sample_id:"s", id:p.id, gates:[],
    data:{available:i!==7, total:900, population_total:i===3?0:700},
  } as unknown as PlotView));
  return {workspace, views};
}

test("recent limits include other open plots in focus while reads cover only the rendered plot", () => {
  const {workspace, views} = roster();
  const targets = windowTargets(workspace, views, (_,p) => p.id==="p8");
  assert.deepEqual(targets.map(t=>t.plot),["p0","p1","p2","p3"]);
  assert.equal(targets[3].total,0);
  const limits=updateWindows(new Map(),targets,targets[0],{count:500},"same");
  assert.deepEqual([...limits.keys()],["p0","p2"]);
  assert.deepEqual(windowJobs(targets,[views[0]],limits),[["p0",{count:500}]]);
  assert.equal(windowJobs(targets,views,limits).length,2);
  const all=updateWindows(limits,targets,targets[3],{percent:7.3},"all");
  assert.equal(windowJobs(targets,views,all).length,4);
  assert.equal(windowJobs(targets,[views[3]],all,{id:"p3",win:null}).length,0);
  assert.deepEqual(windowJobs(targets,[views[0]],all,{id:"p0",win:{count:9}}),[["p0",{count:9}]]);
  assert.deepEqual(all.get("p0"),{percent:7.3});
  assert.equal(updateWindows(all,targets,targets[1],null,"current").size,3);
  assert.equal(updateWindows(all,targets,targets[1],null,"all").size,0);
});

test("recent scope rejects stale plot types and wrong sample ownership without widening the selection", () => {
  const {workspace,views}=roster();
  const targets=windowTargets(workspace,views.slice(0,3));
  const old=new Map([["other",{count:77}]]);
  assert.deepEqual(updateWindows(old,targets,{...targets[0],kind:"density"},null,"all"),old);
  assert.deepEqual(updateWindows(old,targets,{...targets[0],sample:"another"},{count:5},"all"),old);
  const active=updateWindows(old,targets,targets[0],{count:5},"same");
  assert.deepEqual(active.get("other"),{count:77});
  assert.equal(windowJobs(targets,[{...views[0],sample_id:"unrelated"}],active).length,0);
  assert.deepEqual(windowTargets(undefined,views),[]);
  assert.deepEqual(windowTargets(workspace,[{...views[0],sample_id:"unrelated"}]),[]);
});

test("Recent event live preview follows the same scope as Apply without changing saved windows",()=>{
  const {workspace,views}=roster();
  const targets=windowTargets(workspace,views.slice(0,4));
  const old=new Map([["p1",{count:13}]]);
  const proposal={id:"p0",target:targets[0],win:{percent:64}};
  assert.deepEqual(windowJobs(targets,views,old,{...proposal,scope:"same"}),[
    ["p0",{percent:64}],["p1",{count:13}],["p2",{percent:64}]]);
  assert.equal(windowJobs(targets,views,old,{...proposal,scope:"all"}).length,4);
  assert.deepEqual(windowJobs(targets,views,old,{...proposal,scope:"all",win:null}),[]);
  assert.deepEqual(windowJobs(targets,views,old),[["p1",{count:13}]]);
});

test("Saved windows accept exactly one numeric limit and reopen tiny percentages without exponent syntax", () => {
  for (const invalid of [null,undefined,42,[],{count:0},{count:1.1},{count:"2"},{count:2 ** 32},
    {percent:0},{percent:-1},{percent:101},{percent:NaN},{percent:Infinity},{percent:"1"},
    {count:1,percent:40},{percent:1,indices:[1,2]}]) assert.equal(readEventWindow(invalid), undefined);
  for (const value of [5e-324,1e-10,2.4125e-7,0.0001,12.5,93.42,100]) {
    assert.deepEqual(parseWindow("percent",percentInput(value)),{percent:value});
    assert.deepEqual(readEventWindow({percent:value}),{percent:value});
  }
  assert.deepEqual(readEventWindow({count:0xffffffff}), {count:0xffffffff});
});

test("Identical plot IDs across cached wells keep independent windows. Cold loads clear only their own scope", () => {
  const a = new Map([["p1",{percent:12.5}]]), b = new Map([["p1",{count:43}]]);
  const first = replaceWindows(new Map(), "1", a);
  const next = replaceWindows(first, "2", b);
  assert.equal(first.size,1);
  assert.deepEqual(next.get("1")?.get("p1"),{percent:12.5});
  assert.deepEqual(next.get("2")?.get("p1"),{count:43});
  assert.deepEqual(replaceWindows(next,"2",new Map()),first);
  assert.deepEqual(replaceWindows(next,undefined,b),new Map([[undefined,b]]));
  assert.equal(replaceWindows(next,undefined,new Map()).size,0);
});
