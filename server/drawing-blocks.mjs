// A small dictionary of *exact* prior JSON substrings for this one well.
// Full redraws (e.g. undo) often contain the very same large point arrays.
// Never replace a block on the strength of plot ID, length or a digest alone.
export function drawingBlocks(version = "v1") {
  if (version === "v2") return packedDrawings();
  const cache = new Map();
  let bytes = 0,
    cursor = 0;
  return (text) => {
    if (text.length < 8192) return text;
    const parts = [];
    let pos = 0;
    for (const match of text.matchAll(/"(?:indices|points)":\[/g)) {
      const start = match.index + match[0].length - 1;
      if (start < pos) continue;
      const end = text.indexOf('],"', start) + 1;
      if (end - start < 4096 || end - start > 2 * 1024 ** 2) continue;
      const block = text.slice(start, end);
      parts.push(text.slice(pos, start));
      const last = cache.get(block);
      if (last !== undefined) parts.push(last);
      else {
        while (cache.size >= 48 || bytes + block.length > 12 * 1024 ** 2) {
          const oldest = cache.keys().next().value;
          cache.delete(oldest);
          bytes -= oldest.length;
        }
        // Copy the slice so one cached array does not retain an entire view.
        cache.set(Buffer.from(block).toString(), cursor);
        bytes += block.length;
        parts.push([cursor, block]);
        cursor = (cursor + 1) % 48;
      }
      pos = end;
    }
    if (!pos) return text;
    parts.push(text.slice(pos));
    return JSON.stringify({ flow_drawing_blocks_v1: parts });
  };
}

// V2 works on complete pairs from the engine's sorted-key JSON, leaving
// statistics and all other literals byte-for-byte intact. It is only a wire
// encoding. The plot-wide reuse decision still belongs to dispatch_delta.
function packedDrawings() {
  const slots = [],
    byText = new Map(),
    latest = new Map();
  let cursor = 0,
    bytes = 0;
  return (text) => {
    if (text.length < 2048 || text.includes('"flow_rows_v2"')) return text;
    let pos = 0;
    const parts = [];
    for (const match of text.matchAll(/"indices":\[\d/g)) {
      const start = match.index;
      if (start < pos) continue;
      const split = text.indexOf("]", start) + 1;
      if (!split || split - start > 256 * 1024) continue;
      const head = /^,"plot_id":"([^"\\]{1,128})","points":\[\[/.exec(
        text.slice(split, split + 180),
      );
      if (!head) continue;
      const key = head[1],
        pointsStart = split + head[0].length - 2;
      const end = text.indexOf("]]", pointsStart) + 2;
      if (end - start < 1024 || end - start > 2 * 1024 ** 2) continue;
      const raw = text.slice(start, end);
      let tag = byText.get(raw);
      if (tag === undefined) {
        let data;
        try {
          data = JSON.parse("{" + raw + "}");
        } catch {
          continue;
        }
        const { indices, points } = data;
        const prior = latest.get(key);
        const packed = encodeRows(indices, points, slots[prior]);
        if (!packed) continue;
        while (byText.size >= 24 || bytes + raw.length > 12 * 1024 ** 2) {
          const [old, id] = byText.entries().next().value;
          byText.delete(old);
          if (latest.get(slots[id].key) === id) latest.delete(slots[id].key);
          slots[id] = undefined;
          bytes -= old.length;
        }
        const slot = cursor++ % 24;
        const copy = Buffer.from(raw).toString(); // avoid retaining the whole view
        byText.set(copy, slot);
        bytes += copy.length;
        // Keep typed columns, not arrays of JS objects, across gestures.
        const x = new Float64Array(indices.length),
          y = new Float64Array(indices.length);
        for (let i = 0; i < points.length; i++) {
          x[i] = points[i][0];
          y[i] = points[i][1];
        }
        slots[slot] = { key, indices: new Uint32Array(indices), x, y };
        tag = [slot, prior ?? -1, indices.length, ...packed];
        latest.set(key, slot);
      } else latest.set(key, tag);
      parts.push(
        text.slice(pos, start),
        '"indices":{"flow_rows_v2":',
        JSON.stringify(tag),
        "}",
        text.slice(split, pointsStart),
        "null",
      );
      pos = end;
    }
    return pos
      ? '{"flow_drawing_blocks_v2":' + parts.join("") + text.slice(pos) + "}"
      : text;
  };
}

// Two bit planes for membership and row reuse, then variable-length positive
// gaps of event IDs (or prior row ranks), then raw IEEE coordinate columns.
function encodeRows(ids, points, prior) {
  const n = ids.length;
  if (!Array.isArray(points) || !n || n > 20000 || n !== points.length) return;
  const flags = Math.ceil(n / 8);
  const out = Buffer.alloc(2 * flags + n * 21);
  let i = 2 * flags,
    cursor = 0,
    last = -1,
    oldRank = -1,
    count = 0;
  const widths = [4, 4],
    columns = [new Float64Array(n), new Float64Array(n)];
  for (let row = 0; row < n; row++) {
    const id = ids[row],
      point = points[row];
    if (
      !Number.isSafeInteger(id) ||
      id <= last ||
      id > 0x7fffffff ||
      !Array.isArray(point) ||
      point.length !== 3 ||
      typeof point[2] !== "boolean"
    )
      return;
    const bit = 1 << (row & 7);
    if (point[2]) out[row >> 3] |= bit;
    if (prior)
      while (cursor < prior.indices.length && prior.indices[cursor] < id)
        cursor++;
    let delta;
    if (
      prior &&
      prior.indices[cursor] === id &&
      Object.is(prior.x[cursor], point[0]) &&
      Object.is(prior.y[cursor], point[1])
    ) {
      out[flags + (row >> 3)] |= bit;
      delta = cursor - oldRank;
      oldRank = cursor;
    } else {
      delta = id - last;
      for (let k = 0; k < 2; k++) {
        const value = point[k];
        if (!Number.isFinite(value)) return;
        if (Math.fround(value) !== value) widths[k] = 8;
        columns[k][count] = value;
      }
      count++;
    }
    last = id;
    while (delta > 127) {
      out[i++] = (delta & 127) | 128;
      delta >>>= 7;
    }
    out[i++] = delta;
  }
  for (let k = 0; k < 2; k++) {
    // Byte planes put shared exponents and trailing zeros together for gzip.
    const width = widths[k],
      scratch = new DataView(new ArrayBuffer(8));
    for (let row = 0; row < count; row++) {
      if (width === 4) scratch.setFloat32(0, columns[k][row]);
      else scratch.setFloat64(0, columns[k][row]);
      for (let b = 0; b < width; b++)
        out[i + b * count + row] = scratch.getUint8(b);
    }
    i += count * width;
  }
  return [widths[0], widths[1], out.toString("base64", 0, i)];
}
