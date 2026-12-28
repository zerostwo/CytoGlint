import { test } from "node:test";
import assert from "node:assert/strict";
import type { Sample } from "../src/types.ts";
import { gatingDocument, gatingML } from "../src/gating-ml.ts";
import { gridOutline } from "../src/grid-outline.ts";

const base = {
  id: "s",
  name: "A",
  channels: [{ name: 'FSC & "label"' }, { name: "SSC" }],
};
const r = {
  id: "r",
  name: "P1",
  parent_id: null,
  x: 0,
  y: 1,
  x_transform: { type: "linear" },
  y_transform: { type: "linear" },
  shape: { type: "range", min: 0, max: 1 },
};
function sample(...gates: unknown[]) {
  return { ...base, gates } as Sample;
}
test("selected Gating-ML includes ancestors and logical operands with escaped labels", () => {
  const b = {
    ...r,
    id: "b",
    name: "P2",
    parent_id: "r",
    shape: { type: "ellipse", cx: 4, cy: 3, angle: 0, rx: 1, ry: 2 },
  };
  const gates = sample(
    {
      id: "l",
      name: "Both",
      logic: { op: "and", left_id: "r", right_id: "b" },
    },
    b,
    r,
    { ...r, id: "c", name: "Skip" },
  );
  const xml = gatingML(gates, "l");
  assert(xml.includes("FSC &amp; &quot;label&quot;"));
  assert(xml.includes('gating:max="1.0000000000000002"'));
  assert(xml.includes('gating:parent_id="P1"'));
  assert(xml.includes("covarianceMatrix"));
  assert(xml.includes('<gating:gateReference gating:ref="P2"/>'));
  assert(!xml.includes("Skip"));
  assert.throws(() => gatingML(sample({ ...r, parent_id: "r" })));
  assert.throws(() => gatingML(sample({ id: "u", name: "time", quality: {} })));
  assert.throws(() => gatingML(sample({ ...r, available: false })));
});
test("open-ended signal split uses correct single-precision limits", () => {
  const gate = {
    ...r,
    shape: { type: "range", min: -Number.MAX_VALUE, max: 0 },
    x_transform: { type: "logicle", t: 262144, w: 0.5, m: 4.5, a: 0 },
  };
  const xml = gatingML(sample(gate));
  assert(!xml.includes("gating:min="));
  assert(!xml.includes("logicle"));
  assert(Number(xml.match(/gating:max="([^"]+)"/)?.[1]) < 0);
});
test("grid outline follows the coarse and fine membership bands in transformed space", () => {
  const outline = gridOutline([
    [0, 0],
    [256, 0],
    [0, 256],
  ]);
  function contains(x: number, y: number) {
    let hit = false;
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i],
        b = outline[(i + 1) % outline.length];
      if (
        a[1] > y !== b[1] > y &&
        x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]
      )
        hit = !hit;
    }
    return hit;
  }
  for (let i = 1; i < 256; i += 3)
    for (const d of [-0.61, -0.19, 0.2, 0.33, 0.51]) {
      const x = i + 0.11,
        y = 256 - x + d;
      const f = x <= 10 || 256 - y <= 10 ? 10 : 1;
      const round = (v: number) => Math.round(Math.fround(Math.fround(v) * f));
      assert.equal(contains(x, y), round(x) < round(256 - y));
    }
});

test("preview lists only serialized gates with resolved IDs and explicit dependencies", () => {
  const a = { ...r, name: "α & β" };
  const b = { ...r, id: "b", name: "α / β", parent_id: "r" };
  const c = { ...r, id: "c", name: "α + β", parent_id: "r" };
  const d = {
    id: "both",
    name: "12+",
    logic: { op: "and", left_id: "b", right_id: "c" },
  };
  const w = sample(a, b, c, d, { ...r, id: "unused" });
  const doc = gatingDocument(w, ["both", "c", "c"]);
  assert.deepEqual(
    doc.rows.map(({ id, dependency }) => [id, dependency]),
    [
      ["r", true],
      ["b", true],
      ["c", false],
      ["both", false],
    ],
  );
  assert.deepEqual(
    doc.rows.map((x) => x.xmlId),
    Array.from(doc.xml.matchAll(/gating:id="([^"]+)"/g), (m) => m[1]),
  );
  assert.equal(new Set(doc.rows.map((x) => x.xmlId)).size, 4);
  assert.equal(gatingDocument(w).rows.length, 5);
  assert.throws(() => gatingDocument(sample(a, a)), /Duplicate/);
  assert.throws(() => gatingDocument(w, ["missing"]));
  const tilted = sample(a, { ...r, id: "bad", shape: { type: "quadrant" } });
  assert.throws(() => gatingDocument(tilted), /tilted/);
  assert.equal(gatingDocument(tilted, ["r"]).rows.length, 1);
});

const sectors = (
  rays = [
    [4, 1],
    [-1, 4],
    [-3, -1],
    [2, -5],
  ],
) =>
  Array.from({ length: 4 }, (_, part) => ({
    ...r,
    id: "q" + part,
    name: "Q" + (part + 1),
    parent_id: "r",
    shape: { type: "quadrant", center: [18500, 17900], rays, part },
  }));
test("Tilted sectors share arm geometry across selections without adding user populations", () => {
  const w = sample(r, ...sectors(), {
    ...r,
    id: "helper",
    name: "FF_Domain_1",
  });
  const before = structuredClone(w);
  const full = gatingDocument(w);
  const selected = gatingDocument(w, ["q2"]);
  assert.equal(full.helpers.length, 7);
  assert.equal(full.rows.length, 6);
  assert.equal(full.rows.at(-1)?.xmlId, "FF_Domain_1");
  assert.deepEqual(
    selected.rows.map((g) => [g.id, g.dependency]),
    [
      ["r", true],
      ["q2", false],
    ],
  );
  assert.deepEqual(selected.helpers, full.helpers);
  assert.deepEqual(gatingDocument(w, "r").helpers, []);
  assert.equal(full.xml.match(/<gating:PolygonGate /g)?.length, 4);
  assert.equal(full.xml.match(/gating:use-as-complement="true"/g)?.length, 4);
  assert.equal(full.xml.match(/gating:parent_id="P1"/g)?.length, 11);
  assert.equal(
    new Set(Array.from(full.xml.matchAll(/gating:id="([^"]+)"/g), (m) => m[1]))
      .size,
    13,
  );
  assert(!full.xml.includes("fratio"));
  assert.deepEqual(w, before);
});
test("Rotated quadrants and repeated channels keep distinct Gating-ML dimension names", () => {
  const turned = sectors([
    [-1, 0],
    [0, -1],
    [1, 0],
    [0, 1],
  ]);
  const w = sample(r, ...turned);
  assert.match(gatingML(w), /transforms:fratio/);
  const repeated = sample(
    r,
    ...sectors().map((g) => ({
      ...g,
      x: 0,
      y: 0,
      y_transform: { type: "log10" },
    })),
  );
  repeated.channels = [{ ...repeated.channels[0], name: "transform_2" }];
  const xml = gatingML(repeated);
  assert.match(xml, /data-type:new-dimension/);
  assert.doesNotMatch(xml, /transforms:id="transform_2"/);
  assert.match(xml, /data-type:name="transform_2"/);
  assert.match(xml, /gating:min="1.401298464324817e-45"/);
  assert.throws(
    () =>
      gatingML(
        sample(
          r,
          ...sectors([
            [1, 0],
            [2, 0],
            [-1, 0],
            [0, -1],
          ]),
        ),
      ),
    /tilted quadrant/,
  );
});
