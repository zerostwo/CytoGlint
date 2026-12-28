import { criticalSlices } from "./gating-slices.ts";
import { polygonBoundary } from "./gating-polygon.ts";
import { logicleScale } from "./axis-preview.ts";
import { fcsLimit, linearT, sectorSides } from "./gating-sectors.ts";
import { gridOutline } from "./grid-outline.ts";
import type { Sample, Gate, Transform } from "./types.ts";
import { isGeometricGate, isLogicalGate } from "./types.ts";

const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const val = (v: number) => {
  if (!Number.isFinite(v)) throw Error("Non-finite coordinate");
  return String(v);
};
const coord = (v: number) =>
  '<gating:coordinate data-type:value="' + val(v) + '"/>';
const refs = (gate: Gate) =>
  [
    gate.parent_id,
    ...(isLogicalGate(gate) ? [gate.logic.left_id, gate.logic.right_id] : []),
  ].filter((v): v is string => !!v);
// Rectangle membership in the engine is closed. Gating-ML 2.0 maxima are exclusive.
function upper(v: number) {
  if (!v) return Number.MIN_VALUE;
  const f = new Float64Array([v]),
    u = new BigUint64Array(f.buffer);
  u[0] += v > 0 ? 1n : -1n;
  return f[0];
}

// A rectangle is axis aligned across monotone transformations. Use signal
// thresholds on the current FCS float32 values for transformed intervals to avoid
// disagreement between third-party solvers near zero and at the boundaries.
function signalBounds(
  transform: Exclude<Transform, { type: "linear" }>,
  min: number,
  max: number,
) {
  const forward =
    transform.type === "logicle"
      ? logicleScale(transform).forward
      : transform.type === "asinh"
        ? (v: number) => Math.asinh(v / transform.cofactor)
        : (v: number) => (v > 0 ? Math.log10(v) : -Infinity);
  const floats = new Float32Array(1),
    bits = new Uint32Array(floats.buffer);
  function value(i: number) {
    bits[0] = i < 0 ? 0x80000000 - i : i;
    return floats[0];
  }
  function first(test: (x: number) => boolean) {
    let lo = -0x7f7fffff,
      hi = 0x7f800000;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (test(forward(value(mid)))) hi = mid;
      else lo = mid + 1;
    }
    return value(lo);
  }
  const a = first((x) => x >= min),
    b = first((x) => x > max);
  if (a >= b || !Number.isFinite(a)) return;
  return {
    a:
      min === -Number.MAX_VALUE && transform.type !== "log10"
        ? ""
        : ' gating:min="' + val(a) + '"',
    b: !Number.isFinite(b) ? "" : ' gating:max="' + val(b) + '"',
  };
}

export function gatingDocument(
  sample: Sample,
  selected?: string | readonly string[],
  zh = false,
  closedPolygons = true,
) {
  const gates = new Map(sample.gates.map((gate) => [gate.id, gate]));
  const done = new Map<string, string>(),
    visiting = new Set<string>();
  if (gates.size !== sample.gates.length)
    throw Error(
      zh ? "样本中的门标识重复。" : "Duplicate gate IDs in the sample.",
    );
  const helpers: string[] = [];
  let limited = false;
  const names = new Set<string>(),
    transforms = new Map<string, string>();
  const definitions: string[] = [],
    body: string[] = [];
  const unavailable = (name: string) =>
    new Error(
      zh
        ? "无法用 Gating-ML 表示此门或其依赖 · " + name
        : "Unsupported gate or dependency · " + name,
    );
  function transformId(xml: string) {
    let id = transforms.get(xml);
    if (!id) {
      id = "transform_" + (transforms.size + 1);
      // A ratio becomes a column in readers such as FlowKit. Never shadow
      // even a channel whose literal $PnN happens to look like a transform ID.
      while (sample.channels.some((ch) => ch.name === id)) id += "_";
      transforms.set(xml, id);
      definitions.push(
        '<transforms:transformation transforms:id="' +
          id +
          '">' +
          xml +
          "</transforms:transformation>",
      );
    }
    return id;
  }
  function register(spec: string) {
    return (
      ' gating:transformation-ref="' +
      transformId("<transforms:" + spec + "/>") +
      '"'
    );
  }
  function transformation(tr: Transform) {
    if (tr.type === "linear") return "";
    // The normalized Gating-ML transforms reduce to log10(x) and asinh(x/cofactor).
    const spec =
      tr.type === "log10"
        ? 'flog transforms:T="10" transforms:M="1"'
        : tr.type === "asinh"
          ? 'fasinh transforms:T="' +
            val(tr.cofactor * Math.sinh(1)) +
            '" transforms:M="' +
            val(1 / Math.LN10) +
            '" transforms:A="0"'
          : 'logicle transforms:T="' +
            val(tr.t) +
            '" transforms:W="' +
            val(tr.w) +
            '" transforms:M="' +
            val(tr.m) +
            '" transforms:A="' +
            val(tr.a) +
            '"';
    return register(spec);
  }
  function dimension(
    index: number,
    tr: Transform,
    min?: number,
    max?: number,
    sector = false,
    ratio?: { other: number; mirror: boolean },
  ) {
    const name = sample.channels[index]?.name;
    if (
      !name ||
      sample.channels.filter((c) => c.name === name).length !== 1 ||
      /[\u0000-\u001f]/.test(name)
    )
      throw unavailable(name);
    const signal =
      tr.type !== "linear" && min !== undefined && max !== undefined
        ? signalBounds(tr, min, max)
        : undefined;
    const mapping =
      sector && tr.type === "linear"
        ? register('flin transforms:T="' + linearT + '" transforms:A="0"')
        : signal
          ? ""
          : transformation(tr);
    const a =
      min == null || min === -Number.MAX_VALUE
        ? ""
        : ' gating:min="' + val(min) + '"';
    const b =
      max == null || max === Number.MAX_VALUE
        ? ""
        : ' gating:max="' + val(upper(max)) + '"';
    const fcs = (n: string) =>
      '<data-type:fcs-dimension data-type:name="' + escape(n) + '"/>';
    let source = fcs(name);
    if (ratio) {
      // A ratio can reverse a coordinate even in readers with strictly
      // positive linear slopes. For any finite FCS float32 v, v ± 2^200
      // rounds to ±2^200 in binary64. Thus K*u/(v-K) = -u. On a log
      // axis use (v+K)/u/K = 1/u; the domain gate requires u > 0.
      const k = 2 ** 200,
        other = fcs(sample.channels[ratio.other].name);
      const params =
        ratio.mirror && tr.type === "log10"
          ? 'A="' +
            1 / k +
            '" transforms:B="' +
            -k +
            '" transforms:C="0">' +
            other +
            source
          : 'A="' +
            k +
            '" transforms:B="0" transforms:C="' +
            (ratio.mirror ? k : -k) +
            '">' +
            source +
            other;
      const id = transformId(
        "<transforms:fratio transforms:" + params + "</transforms:fratio>",
      );
      source =
        '<data-type:new-dimension data-type:transformation-ref="' + id + '"/>';
    }
    return (
      '<gating:dimension gating:compensation-ref="uncompensated"' +
      (signal ? signal.a + signal.b : mapping + a + b) +
      ">" +
      source +
      "</gating:dimension>"
    );
  }
  const gateRef = (id: string, complement = false) =>
    '<gating:gateReference gating:ref="' +
    id +
    '"' +
    (complement ? ' gating:use-as-complement="true"' : "") +
    "/>";
  const verticesXML = (points: [number, number][]) =>
    points
      .map(
        ([a, b]) =>
          "<gating:vertex>" + coord(a) + coord(b) + "</gating:vertex>",
      )
      .join("");
  // Auxiliary gates never become project nodes. Keep their IDs distinct from
  // every user name, even for a user gate serialized later in the document.
  const reserved = new Set(
    sample.gates.map((g) => g.name.replace(/[^\p{L}\p{N}_.-]/gu, "_")),
  );
  const helperIds = new Map<string, string>();
  function helper(tag: string, parent: string, content: string, kind: string) {
    const signature = tag + parent + content;
    const previous = helperIds.get(signature);
    if (previous) return previous;
    let id = "FF_" + kind + "_" + (helpers.length + 1);
    while (reserved.has(id) || names.has(id)) id += "_";
    names.add(id);
    helpers.push(id);
    helperIds.set(signature, id);
    body.push(
      "<gating:" +
        tag +
        ' gating:id="' +
        id +
        '"' +
        parent +
        ">" +
        content +
        "</gating:" +
        tag +
        ">",
    );
    return id;
  }
  function write(key: string) {
    if (done.has(key)) return;
    const gate = gates.get(key);
    if (!gate || gate.available === false || visiting.has(key))
      throw unavailable(gate?.name ?? key);
    visiting.add(key);
    for (const ref of refs(gate)) write(ref);
    visiting.delete(key);
    let id = gate.name.replace(/[^\p{L}\p{N}_.-]/gu, "_");
    if (!/^[\p{L}_]/u.test(id) || id.startsWith("transform_"))
      id = "Gate_" + id;
    while (names.has(id)) id += "_";
    done.set(key, id);
    names.add(id);
    const parent = gate.parent_id
      ? ' gating:parent_id="' + done.get(gate.parent_id) + '"'
      : "";
    const attrs = ' gating:id="' + id + '"' + parent;
    let tag = "",
      content = "";
    if (isLogicalGate(gate)) {
      const { op, left_id, right_id } = gate.logic;
      const ref = (v: string) =>
        '<gating:gateReference gating:ref="' + done.get(v) + '"/>';
      tag = "BooleanGate";
      content =
        "<gating:" +
        op +
        ">" +
        (left_id ? ref(left_id) : "") +
        ref(right_id) +
        "</gating:" +
        op +
        ">";
    } else if (isGeometricGate(gate)) {
      const sh = gate.shape;
      const x = (a?: number, b?: number) =>
        dimension(gate.x, gate.x_transform, a, b);
      const y = (a?: number, b?: number) =>
        dimension(
          gate.y,
          gate.y_transform,
          a,
          b,
          false,
          gate.x === gate.y ? { other: gate.y, mirror: false } : undefined,
        );
      if (sh.type === "quadrant") {
        const tx = gate.x_transform,
          ty = gate.y_transform;
        let sides;
        try {
          sides = sectorSides(sh, tx, ty);
        } catch {
          throw Error(
            zh
              ? `倾斜象限门「${gate.name}」的分界线超出可导出范围，请调整方向或保存项目。`
              : `Cannot preserve this tilted quadrant “${gate.name}”. Adjust its rays or save the project.`,
          );
        }
        const dims = [
          dimension(gate.x, tx, undefined, undefined, true),
          dimension(gate.y, ty, undefined, undefined, true),
        ];
        // A complement must not accept non-finite or log-invalid events.
        const valid = (index: number, tr: Transform) =>
          dimension(
            index,
            { type: "linear" },
            tr.type === "log10" ? 2 ** -149 : -fcsLimit,
            fcsLimit,
          );
        const same = gate.x === gate.y;
        const limits = same
          ? valid(gate.x, tx.type === "log10" ? tx : ty)
          : valid(gate.x, tx) + valid(gate.y, ty);
        const domain = helper("RectangleGate", parent, limits, "Domain");
        const refs = sides.map(
          ({ divider: { axis, mirror, halves }, complement }) => {
            // Use an identity ratio for the first dimension when both axes
            // show one channel. Readers need two distinct dimension labels.
            const first =
              !mirror && !same
                ? dims[axis]
                : axis === 0
                  ? dimension(gate.x, tx, undefined, undefined, true, {
                      other: gate.y,
                      mirror,
                    })
                  : dimension(gate.y, ty, undefined, undefined, true, {
                      other: gate.x,
                      mirror,
                    });
            const parts = halves.map((points) =>
              helper(
                "PolygonGate",
                parent,
                first + dims[1 - axis] + verticesXML(points),
                "Arm",
              ),
            );
            const id = helper(
              "BooleanGate",
              parent,
              "<gating:or>" +
                parts.map((p) => gateRef(p)).join("") +
                "</gating:or>",
              "Side",
            );
            return gateRef(id, complement);
          },
        );
        tag = "BooleanGate";
        content =
          "<gating:and>" + gateRef(domain) + refs.join("") + "</gating:and>";
      } else if (sh.type === "range" || sh.type === "rectangle") {
        tag = "RectangleGate";
        content =
          sh.type === "range"
            ? x(sh.min, sh.max)
            : x(sh.x_min, sh.x_max) + y(sh.y_min, sh.y_max);
      } else if (sh.type === "polygon") {
        tag = "PolygonGate";
        const vertices =
          gate.polygon_rule === "ncf_grid_v1"
            ? gridOutline(sh.vertices)
            : sh.vertices;
        content = x() + y() + verticesXML(vertices);
        if (closedPolygons && gate.polygon_rule !== "ncf_grid_v1") {
          const { mirror, runs } = polygonBoundary(
            vertices,
            gate.x_transform,
            gate.y_transform,
            (tr, v) =>
              tr.type === "linear"
                ? Math.fround(v) === v
                : !!signalBounds(tr, v, v),
          );
          const reversed = dimension(
            gate.x,
            gate.x_transform,
            undefined,
            undefined,
            false,
            { other: gate.x, mirror: true },
          );
          const parts = new Set([
            helper("PolygonGate", parent, content, "Contour"),
            helper(
              "PolygonGate",
              parent,
              reversed +
                dimension(gate.y, gate.y_transform) +
                verticesXML(mirror),
              "Mirror",
            ),
          ]);
          for (const [lo, hi, v] of runs)
            parts.add(
              helper("RectangleGate", parent, x(lo, hi) + y(v, v), "Edge"),
            );
          tag = "BooleanGate";
          content =
            "<gating:or>" +
            [...parts].map((p) => gateRef(p)).join("") +
            "</gating:or>";
          if (
            gate.x_transform.type === "linear" &&
            gate.y_transform.type === "linear"
          ) {
            const slices = criticalSlices(vertices);
            limited ||= slices.limited;
            const { exclude, include } = slices;
            if (exclude.length) {
              const box = ([x0, x1, y0, y1]: [
                number,
                number,
                number,
                number,
              ]) =>
                helper("RectangleGate", parent, x(x0, x1) + y(y0, y1), "Slice");
              const shape = helper("BooleanGate", parent, content, "Interior");
              const clipped =
                "<gating:and>" +
                gateRef(shape) +
                exclude.map((b) => gateRef(box(b), true)).join("") +
                "</gating:and>";
              content = include.length
                ? "<gating:or>" +
                  gateRef(helper("BooleanGate", parent, clipped, "Clipped")) +
                  include.map((b) => gateRef(box(b))).join("") +
                  "</gating:or>"
                : clipped;
            }
          }
        }
      } else {
        tag = "EllipsoidGate";
        const c = Math.cos(sh.angle),
          s = Math.sin(sh.angle),
          a = sh.rx ** 2,
          b = sh.ry ** 2,
          xy = c * s * (a - b);
        const row = (v: number, w: number) =>
          '<gating:row><gating:entry data-type:value="' +
          val(v) +
          '"/><gating:entry data-type:value="' +
          val(w) +
          '"/></gating:row>';
        content =
          x() +
          y() +
          "<gating:mean>" +
          coord(sh.cx) +
          coord(sh.cy) +
          "</gating:mean><gating:covarianceMatrix>" +
          row(c * c * a + s * s * b, xy) +
          row(xy, s * s * a + c * c * b) +
          // Match the tolerance in Shape::contains for the squared distance.
          '</gating:covarianceMatrix><gating:distanceSquare data-type:value="' +
          val(1 + 8 * Number.EPSILON) +
          '"/>';
      }
    } else throw unavailable(gate.name);
    body.push(
      "<gating:" + tag + attrs + ">" + content + "</gating:" + tag + ">",
    );
  }
  if (selected === undefined) {
    for (const key of gates.keys()) write(key);
  } else {
    // Shared ancestors and logical operands are emitted once before their dependents.
    for (const key of typeof selected === "string" ? [selected] : selected)
      write(key);
  }
  if (!body.length) throw unavailable("—");
  const uri = "http://www.isac-net.org/std/Gating-ML/v2.0/";
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gating:Gating-ML xmlns:gating="' +
      uri +
      'gating" xmlns:transforms="' +
      uri +
      'transformations" xmlns:data-type="' +
      uri +
      'datatypes">',
    "<!-- Apply to the full current-layer FCS export, without additional compensation. -->",
    ...(limited
      ? [
          "<!-- Complex polygon: verify events at crossings and turns in your reader. -->",
        ]
      : []),
    ...(helpers.length
      ? ["<!-- Auxiliary gates: " + helpers.join(" ") + " -->"]
      : []),
    ...definitions,
    ...body,
    "</gating:Gating-ML>",
  ].join("\n");
  // Preview user gates and their XML IDs separately from auxiliary regions.
  const chosen =
    selected === undefined
      ? undefined
      : new Set(typeof selected === "string" ? [selected] : selected);
  const rows = Array.from(done, ([id, xmlId]) => ({
    id,
    xmlId,
    name: gates.get(id)!.name,
    dependency: !!chosen && !chosen.has(id),
  }));
  return { xml, rows, helpers, limited };
}

export function gatingML(
  sample: Sample,
  selected?: string | readonly string[],
  zh = false,
) {
  return gatingDocument(sample, selected, zh).xml;
}
