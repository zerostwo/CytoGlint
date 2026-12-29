import { test } from "node:test";
import assert from "node:assert/strict";
import {
  drawingColors,
  indexRows,
  rowColors,
  validateMasks,
  fetchMasks,
} from "../src/event-colors.ts";

test("the same event in different axis pairs and parents keeps its highest-priority ink", () => {
  const { indices, lookup } = indexRows([
    { id: "CD3", indices: [9, 3, 7, 2, 13], count: 5 },
    { id: "time", indices: [13, 3, 9], count: 3 },
  ]);
  assert.deepEqual(indices, [9, 3, 7, 2, 13]);
  const masks = validateMasks(
    { sample_id: "well", indices_count: 5, masks: { red: "31", blue: "a0" } },
    "well",
    ["blue", "red"],
    5,
  );
  const priority = [
    { id: "blue", color: "#123456" },
    { id: "red", color: "#aabbcc" },
  ];
  const colors = rowColors(masks, priority, indices.length);
  assert.deepEqual(colors, [
    "#aabbcc",
    "#123456",
    undefined,
    "#123456",
    "#aabbcc",
  ]);
  assert.deepEqual(
    Array.from(lookup.get("time")!, (i) => colors[i]),
    ["#aabbcc", "#123456", "#aabbcc"],
  );
  assert.equal(
    rowColors(masks, [...priority].reverse(), indices.length)[1],
    "#aabbcc",
  );
  assert.equal(masks.red, "31");
});
test("a different well, bad nibble, unknown gate or mismatched rows cannot be painted", () => {
  const value = { sample_id: "s", indices_count: 1, masks: { g: "1" } };
  for (const m of ["0x1", "1a", "", "2", "x"])
    assert.throws(() =>
      validateMasks({ ...value, masks: { g: m } }, "s", ["g"], 1),
    );
  assert.throws(() => validateMasks(value, "next", ["g"], 1));
  assert.throws(() => validateMasks(value, "s", ["foo"], 1));
  assert.throws(() => indexRows([{ id: "bad", indices: [42], count: 2 }]));
  assert.throws(() => indexRows([{ id: "bad", indices: [-3], count: 1 }]));
});
test("large drawings are batched on aligned boundaries and cancelled requests discard results", async () => {
  const requests: number[][] = [];
  const data = Array.from({ length: 80001 }, (_, i) => i);
  const ids = Array.from({ length: 257 }, (_, i) => "gate" + i);
  const read = async (sample: string, ids: string[], indices: number[]) => {
    requests.push([indices.length, ids.length]);
    return {
      sample_id: sample,
      indices_count: indices.length,
      masks: Object.fromEntries(
        ids.map((k) => [
          k,
          "0".repeat(Math.ceil(indices.length / 4) - 1) + "1",
        ]),
      ),
    };
  };
  const result = await fetchMasks("s", ids, data, read, () => false);
  assert.deepEqual(requests, [
    [80000, 256],
    [1, 256],
    [80000, 1],
    [1, 1],
  ]);
  assert.equal(result?.gate256.length, 20001);
  assert.equal(result?.gate256.slice(-2), "11");
  requests.length = 0;
  assert.equal(
    await fetchMasks("s", ids, data, read, () => requests.length > 0),
    undefined,
  );
  assert.equal(requests.length, 1);
});

test("quick compensation joins the current drawing by acquisition row and color priority", () => {
  const plots = [
    {id:"a", kind:"scatter", selected_gate_id:"first"},
    {id:"b", kind:"density", selected_gate_id:"second"},
    {id:"c", kind:"scatter"},
  ];
  const view = (id: string, indices: number[], members: number[], sample_id="one") => ({
    id, sample_id, data:{indices, points:indices.map(i => [0,0,members.includes(i)])},
  });
  const solve = (members: number[], rows=[0,1,2], source="one") => {
    const target = view("c",rows,[]);
    const second = view("b",[2,1,0],members);
    Object.assign(second.data,{sample_id:source});
    const workspace = {
      samples:[{id:"one", plots, events:5, gates:[{id:"first"},{id:"second"}]}],
      plot_views:[view("a",[1,0,2],[0,2]), second, target, view("b",[0,1,2],[0,1,2],"another")],
    } as unknown as import("../src/types").Workspace;
    const colors = drawingColors(workspace, "one",
      [["c",[{id:"second",color:"blue"},{id:"first",color:"red"}]]]);
    const data = workspace.plot_views[2].data;
    assert.equal(colors.has({...data}), false, "another window cannot consume these ordinals");
    return colors.get(data);
  };
  assert.deepEqual(solve([1,2]), ["red","blue","blue"]);
  // Identical counts and coordinates can have different memberships.
  assert.deepEqual(solve([2,0]), ["blue",undefined,"blue"]);
  assert.equal(solve([1,2],[1,2,4]), undefined, "an unobserved row needs a full mask");
  assert.equal(solve([1,2],[-1]), undefined);
  assert.equal(solve([1,2],[0],"another"), undefined, "missing higher priority gate");
  assert.deepEqual(solve([1,2],[]), []);
  assert.deepEqual(rowColors({},[{id:"first",color:"red"}],0), []);
});

test("a child drawing can exclude rows outside its parent but cannot guess missing positive rows", () => {
  const child = {id:"child",parent_id:"first",count:2};
  const workspace = {
    samples:[{id:"s",events:8,gates:[{id:"first",count:4},child],plots:[
      {id:"p",kind:"scatter",selected_gate_id:"first"},
      {id:"c",kind:"scatter",population_gate_id:"first",selected_gate_id:"child"},
    ]}],
    plot_views:[
      {id:"p",sample_id:"s",data:{indices:[0,1,2],points:[[0,0,false],[1,0,true],[2,0,true]]}},
      {id:"c",sample_id:"s",data:{indices:[1,2],points:[[1,0,true],[2,0,false]]}},
    ],
  } as unknown as import("../src/types").Workspace;
  const data = workspace.plot_views[0].data;
  const draw = () => drawingColors(workspace,"s",[["p",[{id:"child",color:"blue"}]]]).get(data);
  assert.deepEqual(draw(), [undefined,"blue",undefined]);
  data.points[0][2] = true;
  assert.equal(draw(), undefined);
  child.count = 1;
  assert.deepEqual(draw(), [undefined,"blue",undefined]);
});
