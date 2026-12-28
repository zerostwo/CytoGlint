import assert from "node:assert/strict";
import test from "node:test";
import { ellipsePoint, gateHit, plotOverlayHit, polygonVertexAction } from "../src/gate-pointer.ts";
import { resetQuadrant } from "../src/quadrant-gates.ts";
import type { GeometricGate, Shape } from "../src/types";

type Point = [number, number];
const bounds = [0, 100, 0, 100];
const pixel = ([x,y]: Point): Point => [x * 4, 200 - y * 2];
const gate = (id: string, shape: Shape) => ({ id, shape }) as GeometricGate;
const hit = (gates: GeometricGate[], point: Point, selected: string | null = null) =>
  gateHit(gates, selected, point, [point[0]/4, (200-point[1])/2], bounds, pixel);

test("a polygon closes on its starting point without appending a duplicate vertex", () => {
  const a: Point = [25,30], b: Point = [63,31], c: Point = [48,62];
  assert.equal(polygonVertexAction([],a),"append");
  assert.equal(polygonVertexAction([a],a),"skip");
  assert.equal(polygonVertexAction([a,b],a),"skip");
  assert.equal(polygonVertexAction([a,b],c),"append");
  assert.equal(polygonVertexAction([a,b,c],c),"skip");
  assert.equal(polygonVertexAction([a,b,c],a),"close");
  assert.equal(polygonVertexAction([a,b,c],[31,30]),"close");
  assert.equal(polygonVertexAction([a,b,c],[32,30]),"append");
});

test("rectangle vertices, polygon strokes and interval endpoints tolerate clicks just outside", () => {
  const box = gate("box", { type:"rectangle", x_min:20, x_max:80, y_min:20, y_max:80 });
  const poly = gate("triangle", { type:"polygon", vertices:[[20,20],[80,20],[50,80]] });
  const range = gate("range", { type:"range", min:-Number.MAX_VALUE, max:40 });
  assert.equal(hit([box], [77,37])?.edge, true);
  assert.equal(hit([box], [75,40]), undefined);
  assert.equal(hit([poly], [138,98])?.edge, true);
  assert.equal(hit([poly], [134,94]), undefined);
  assert.equal(hit([poly], [200,100])?.edge, false);
  assert.equal(hit([range], [162,50])?.edge, true);
  assert.equal(hit([range], [0,50])?.edge, false);
  assert.equal(hit([range], [165,70]), undefined);
});

test("rotated ellipse uses its drawn outline with unequal axis scales", () => {
  const shape: Shape = {type:"ellipse",cx:48,cy:53,rx:35,ry:19,angle:Math.PI/4};
  const ellipse = gate("ellipse",shape);
  for(const i of [0,15,42,73,99]) {
    const [x,y]=pixel(ellipsePoint(shape,i));
    assert.equal(hit([ellipse],[x-2,y+1])?.edge,true);
  }
  assert.equal(hit([ellipse],pixel([48,53]))?.edge,false);
  assert.equal(hit([ellipse],pixel([95,1])),undefined);
});

test("visible strokes beat another gate's interior and the selected overlapping gate wins ties", () => {
  const inner=gate("in",{type:"rectangle",x_min:30,x_max:45,y_min:30,y_max:65});
  const outer=gate("out",{type:"polygon",vertices:[[0,0],[95,0],[95,95],[0,95]]});
  assert.equal(hit([inner,outer],pixel([30,40]),outer.id)?.gate,inner);
  assert.equal(hit([inner,outer],pixel([39,40]),inner.id)?.gate,inner);
  assert.equal(hit([inner,outer],pixel([39,40]))?.gate,outer);
});

test("linked quadrants keep the selected owner at shared lines, including tilted and legacy shapes", () => {
  const gates=[0,1,2,3].map(part=>gate("g10_Q"+(part+1),resetQuadrant({part,center:[50,50]})));
  const selected=gates[0].id;
  const opposite=hit(gates,pixel([80,20]),selected);
  assert.equal(opposite?.gate,gates[3]);
  assert.equal(opposite?.edge,false);
  assert.equal(hit(gates,[202,50])?.gate,gates[1]);
  assert.equal(hit(gates,[202,50],selected)?.gate,gates[0]);
  assert.equal(hit(gates,[202,50],selected)?.divider,1);
  for (const g of gates) if (g.shape.type==="quadrant") g.shape.rays[1]=[1,2];
  assert.equal(hit(gates,[242,60],selected)?.gate,gates[0]);
  const legacy=gate("g8_Q2",{type:"rectangle",x_min:50,x_max:Number.MAX_VALUE,
    y_min:50,y_max:Number.MAX_VALUE});
  assert.equal(hit([legacy],[199,50],legacy.id)?.divider,1);
  assert.equal(hit([legacy],[300,30],legacy.id)?.edge,false);
});

test("only the visible title bounds accept a gate as a population, including fractional extents", () => {
  const title = { x: 41.25, y: 12, w: 33.5, h: 14.4 };
  const at = (x: number, y: number) => plotOverlayHit([x, y], title, [], [])?.kind;
  assert.equal(at(41.25, 12), "title");
  assert.equal(at(74.74, 26.39), "title");
  assert.equal(at(41.24, 17), undefined);
  assert.equal(at(74.75, 17), undefined);
  assert.equal(at(55, 11.99), undefined);
  assert.equal(at(55, 26.4), undefined);
  assert.equal(plotOverlayHit([55, 17], undefined, [], []), undefined);
});

test("handles and gate captions over a plot title keep their visual priority", () => {
  const title = { x: 25, y: 12, w: 65, h: 18 };
  const bottom = { id: "A", left: 40, top: 14, width: 36, height: 16, anchor: [40, 14] as const };
  const top = { ...bottom, id: "B", left: 58 };
  const hit = (x: number) => plotOverlayHit([x, 19], title, [bottom, top], [[65, 19]]);
  assert.deepEqual(hit(34), { kind: "title" });
  assert.deepEqual(hit(45), { kind: "label", id: "A" });
  assert.deepEqual(hit(59), { kind: "label", id: "B" });
  assert.deepEqual(hit(60), { kind: "handle" });
});
