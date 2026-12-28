import { test } from "node:test";
import assert from "node:assert/strict";
import { gateKeys, withGateParents } from "../src/report-analysis.ts";
import { gateFilterResult, gateFilterView, reportGateHints } from "../src/report-gate-filter.ts";
import { reportItem } from "../src/report-layout.ts";
import type { Sample } from "../src/types";

const tube = (id = "s1") => ({
  id, name: "Twin",
  gates: [
    { id: "a", parent_id: null, name: "First" },
    { id: "b", parent_id: "a", name: "Gate" },
    { id: "c", parent_id: "b", name: "Tip" },
    { id: "d", parent_id: null, name: "Second" },
    { id: "e", parent_id: "d", name: "Gate" },
    { id: "f", parent_id: "e", name: "Tip" },
  ],
} as unknown as Sample);

test("Folding report branches hides only descendants. Search and flat lists stay independent", () => {
  const s = tube();
  const view = (ids: string[], flat = false, term = "") =>
    gateFilterView(s, flat, term, new Set(ids)).map(row => row.index);
  assert.deepEqual(view(["a", "e"]), [0, 3, 4]);
  assert.deepEqual(view(["a", "e"], true), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(view([], false, "tip"), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(view(["a"], false, "tip"), [0, 3, 4, 5]);
  assert.deepEqual(view([], true, "tip"), [2, 5]);
  assert.deepEqual(view([], false, "missing"), []);
  const keys = gateKeys(s);
  assert.deepEqual(withGateParents(s, [keys[5]]), keys.slice(3));
});

test("Duplicate report gate labels include stable identities even on duplicate or cyclic paths", () => {
  const s=tube();
  const names=reportGateHints(s);
  assert.equal(names[0], undefined);
  assert.deepEqual(names[2], {path:"First › Gate", id:"c"});
  assert.deepEqual(names[5], {path:"Second › Gate", id:"f"});
  s.gates[3].name = "First";
  assert.notDeepEqual(reportGateHints(s)[2], reportGateHints(s)[5]);
  s.gates[0].parent_id = "c";
  assert.match(reportGateHints(s)[2]!.path,/^…/);
});

test("Changing parent or sample never silently drops, retargets or broadens the chosen rows", () => {
  const s=tube(), original=gateKeys(s);
  const item=reportItem("gates", {gateRows:original.slice(0,3),start:1,limit:3});
  s.gates[2].parent_id="d";
  const now=gateKeys(s);
  const result=gateFilterResult(s,item,original.slice(0,3),false);
  assert.equal(result.allowed,false);
  assert.equal(result.change,undefined);
  assert.deepEqual(result.missing,[original[2]]);
  assert.equal(gateFilterResult(s,item,now,true).allowed,false);
  assert.equal(gateFilterResult(s,item,[],false,result.token).allowed,false);
  assert.equal(gateFilterResult(tube("s7"),item,gateKeys(tube("s7")),false,result.token).allowed,false);
  assert.deepEqual(gateFilterResult(s,item,original.slice(0,3),false,result.token).change?.gateRows,now.slice(0,2));
  assert.deepEqual(gateFilterResult(s,item,now,true,result.token).change?.gateRows,now);
  assert.deepEqual(item.gateRows,original.slice(0,3));
});

test("Untouched selections retain page bounds. Ordinary all-gate lists still follow future gates", () => {
  const s=tube(), keys=gateKeys(s);
  const item=reportItem("gates",{gateRows:keys.slice(0,3),start:1,limit:2});
  assert.equal(gateFilterResult(s,item,keys.slice(0,3),false).change,undefined);
  assert.deepEqual(gateFilterResult(s,item,keys.slice(0,3),true).change,{flatGates:true});
  assert.deepEqual(gateFilterResult(s,item,keys,false).change,
    {gateRows:undefined,flatGates:undefined,start:0,followGates:true});
  const ample=tube();
  ample.gates=Array.from({length:1002},(_,n)=>({...s.gates[0],id:"x"+n}));
  assert.equal(gateFilterResult(ample,item,gateKeys(ample).slice(1),false).withinLimit,false);
  assert.equal(gateFilterResult(ample,item,gateKeys(ample),false).withinLimit,true);
});
