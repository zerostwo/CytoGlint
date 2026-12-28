// Vectorize the explicit NcfGridV1 membership rule, not its source control
// vertices. Coordinates stay in gate space. See flow-core/src/ncf_polygon.rs.
type Point = [number, number];
const side = 256;
const band = 10;
const sub = 16;

// Boundary between neighboring event bins. Using a half-bin boundary in f64
// misses values that round to the next bin in either of the f32 operations.
function breaks(factor: number) {
  const result = [0];
  for (let pixel = 1; pixel <= side * factor; pixel++) {
    let lo = (pixel - 1) / factor,
      hi = pixel / factor;
    for (let i = 0; i < 52; i++) {
      const m = (lo + hi) / 2;
      if (Math.round(Math.fround(Math.fround(m) * factor)) < pixel) lo = m;
      else hi = m;
    }
    result.push(hi);
  }
  result.push(side);
  return result;
}
const fine = breaks(10),
  coarse = breaks(1);
const cuts = [...new Set([...fine, ...coarse, band])].sort((a, b) => a - b);
const index = new Map(cuts.map((x, i) => [x, i]));
const stride = cuts.length;

export function gridOutline(vertices: Point[]): Point[] {
  const xs = vertices.map((v) => v[0]),
    ys = vertices.map((v) => v[1]);
  const xmin = Math.min(...xs),
    xmax = Math.max(...xs),
    ymin = Math.min(...ys),
    ymax = Math.max(...ys);
  const dx = xmax - xmin,
    dy = ymax - ymin;
  if (!(dx > 0 && dy > 0)) throw Error("Invalid grid polygon");
  function scan(factor: number) {
    const scale = side * factor * sub;
    const points = vertices.map(([x, y]) => [
      Math.round(((x - xmin) / dx) * scale),
      Math.round(((y - ymin) / dy) * scale),
    ]);
    const edges = points.map((a, i) => {
      const b = points[(i + 1) % points.length];
      const [low, high] = a[1] < b[1] ? [a, b] : [b, a];
      return {
        x: low[0],
        y: low[1],
        top: high[1],
        dx: high[0] - low[0],
        dy: high[1] - low[1],
      };
    });
    const boundaries = factor === 10 ? fine : coarse;
    return (v: number, left: number, right: number, out: number[]) => {
      const y = scale - Math.round(Math.fround(Math.fround(v) * factor)) * sub;
      const cross: number[] = [];
      for (const e of edges)
        if (e.y <= y && y < e.top) {
          const pixel = Math.ceil(
            (e.x * e.dy + (y - e.y) * e.dx) / (e.dy * sub),
          );
          cross.push(boundaries[pixel]);
        }
      cross.sort((a, b) => a - b);
      for (let i = 0; i < cross.length; i += 2) {
        const a = Math.max(left, cross[i]),
          b = Math.min(right, cross[i + 1]);
        if (a >= b) continue;
        const start = index.get(a)!;
        if (out.at(-1) === start) out.pop();
        else out.push(start);
        out.push(index.get(b)!);
      }
    };
  }
  const detailed = scan(10),
    normal = scan(1);
  // Join adjacent runs into an oriented boundary, dropping shared edges.
  const graph = new Map<number, number[]>();
  const edge = (from: number, to: number) => {
    const list = graph.get(from);
    if (list) list.push(to);
    else graph.set(from, [to]);
  };
  let before: number[] = [];
  for (let y = 0; y < stride; y++) {
    const row: number[] = [],
      base = y * stride;
    if (y < stride - 1) {
      const v = (cuts[y] + cuts[y + 1]) / 2;
      if (v <= band) detailed(v, 0, side, row);
      else {
        detailed(v, 0, band, row);
        normal(v, band, side, row);
      }
      for (let i = 0; i < row.length; i += 2) {
        const a = base + row[i],
          b = base + row[i + 1];
        edge(a + stride, a);
        edge(b, b + stride);
      }
    }
    let i = 0,
      j = 0,
      last = 0;
    while (i < before.length || j < row.length) {
      const x = Math.min(before[i] ?? Infinity, row[j] ?? Infinity);
      if (i % 2 !== j % 2) {
        if (j % 2) edge(base + last, base + x);
        else edge(base + x, base + last);
      }
      if (before[i] === x) i++;
      if (row[j] === x) j++;
      last = x;
    }
    before = row;
  }
  // Disconnected outlines and holes use retraced connectors. Their winding
  // contributions cancel. Collinear grid samples need only the two endpoints.
  const result: Point[] = [];
  while (graph.size) {
    const start = graph.keys().next().value!;
    let current = start;
    const loop: number[] = [];
    do {
      const outgoing = graph.get(current);
      if (!outgoing) throw Error("Invalid polygon boundary");
      const next = outgoing.pop()!;
      if (!outgoing.length) graph.delete(current);
      const prev = loop.at(-1);
      if (
        prev === undefined ||
        Math.sign(current - prev) !== Math.sign(next - current) ||
        (prev % stride === current % stride) !==
          (current % stride === next % stride)
      )
        loop.push(current);
      current = next;
    } while (current !== start);
    const points = loop.map((k): Point => [
      xmin + (dx * cuts[k % stride]) / side,
      ymax - (dy * cuts[Math.floor(k / stride)]) / side,
    ]);
    if (result.length) result.push(...points, points[0], result[0]);
    else result.push(...points, points[0]);
  }
  if (result.length < 4) throw Error("Empty grid polygon");
  if (result.at(-1) === result[0]) result.pop();
  return result;
}
