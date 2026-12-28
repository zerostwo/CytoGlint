// Ordered transport, private to one server session. Reassemble before the
// normal plot-delta decoder sees the view. V2 carries exact IEEE values.
export function decodeDrawings() {
  const blocks: string[] = [];
  let slots: (Rows | undefined)[] = [];
  return (encoded: any) => {
    if (encoded?.flow_drawing_blocks_v2) {
      const next = slots.slice();
      const value = encoded.flow_drawing_blocks_v2;
      restorePacked(value, next);
      slots = next;
      return value;
    }
    const parts = encoded?.flow_drawing_blocks_v1;
    if (!Array.isArray(parts)) return encoded;
    const restored = parts.map((part) => {
      if (typeof part === "string") return part;
      const key = Array.isArray(part) ? part[0] : part;
      if (!Number.isInteger(key) || key < 0 || key >= 48)
        throw Error("Invalid plot block.");
      if (Array.isArray(part)) {
        if (typeof part[1] !== "string") throw Error("Invalid plot payload.");
        blocks[key] = part[1];
      }
      if (!blocks[key]) throw Error("Missing previous plot block.");
      return blocks[key];
    });
    return JSON.parse(restored.join(""));
  };
}

// Up to 24 blocks of at most 20,000 rows, or <10 MiB per worker.
// Never expose mutable cached arrays to consumers of the restored view.
type Rows = {
  indices: Uint32Array;
  x: Float64Array;
  y: Float64Array;
  members: Uint8Array;
};

function restorePacked(value: any, slots: (Rows | undefined)[]) {
  if (!value || typeof value !== "object") return;
  if (value.points === null && value.indices?.flow_rows_v2 !== undefined) {
    const tag = value.indices.flow_rows_v2;
    const slot = Array.isArray(tag) ? tag[0] : tag;
    if (!Number.isInteger(slot) || slot < 0 || slot >= 24)
      throw Error("Invalid plot slot");
    if (Array.isArray(tag)) slots[slot] = readRows(tag, slots);
    const data = slots[slot];
    if (!data) throw Error("Missing plot block");
    const n = data.indices.length;
    const indices = new Array(n),
      points = new Array(n);
    for (let i = 0; i < n; i++) {
      indices[i] = data.indices[i];
      points[i] = [
        data.x[i],
        data.y[i],
        !!(data.members[i >> 3] & (1 << (i & 7))),
      ];
    }
    value.indices = indices;
    value.points = points;
    return;
  }
  for (const key of Object.keys(value)) restorePacked(value[key], slots);
}

function readRows(tag: any[], slots: (Rows | undefined)[]): Rows {
  const [, prior, n, wx, wy, text] = tag;
  if (
    tag.length !== 6 ||
    !Number.isInteger(prior) ||
    prior < -1 ||
    prior >= 24 ||
    !Number.isInteger(n) ||
    n <= 0 ||
    n > 20000 ||
    ![4, 8].includes(wx) ||
    ![4, 8].includes(wy) ||
    typeof text !== "string" ||
    text.length > 32 * n + 16
  )
    throw Error("Invalid plot descriptor");
  const old = slots[prior];
  if (prior >= 0 && !old) throw Error("Missing previous plot block");
  const native = (
    Uint8Array as typeof Uint8Array & {
      fromBase64?: (value: string) => Uint8Array;
    }
  ).fromBase64;
  let buf: Uint8Array;
  if (native) buf = native(text);
  else {
    const raw = atob(text);
    buf = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
  }
  const flags = Math.ceil(n / 8);
  const indices = new Uint32Array(n),
    x = new Float64Array(n),
    y = new Float64Array(n);
  let pos = 2 * flags,
    rank = -1,
    last = -1,
    count = 0;
  for (let row = 0; row < n; row++) {
    let delta = 0,
      shift = 0,
      byte;
    do {
      if (pos >= buf.length || shift > 28) throw Error("Invalid event gap");
      byte = buf[pos++];
      delta += (byte & 127) * 2 ** shift;
      shift += 7;
    } while (byte & 128);
    const bit = 1 << (row & 7);
    let id = last + delta;
    if (buf[flags + (row >> 3)] & bit) {
      rank += delta;
      if (!old || !delta || rank >= old.indices.length)
        throw Error("Invalid reference");
      id = old.indices[rank];
      x[row] = old.x[rank];
      y[row] = old.y[rank];
    } else count++;
    if (id <= last || id > 0x7fffffff) throw Error("Invalid event id");
    last = indices[row] = id;
  }
  if (pos + count * (wx + wy) !== buf.length)
    throw Error("Invalid coordinate length");
  const scratch = new DataView(new ArrayBuffer(8));
  for (const k of [0, 1] as const) {
    const width = k === 0 ? wx : wy,
      target = k === 0 ? x : y;
    let offset = 0;
    for (let row = 0; row < n; row++) {
      if (buf[flags + (row >> 3)] & (1 << (row & 7))) continue;
      for (let b = 0; b < width; b++)
        scratch.setUint8(b, buf[pos + b * count + offset]);
      const v = width === 4 ? scratch.getFloat32(0) : scratch.getFloat64(0);
      if (!Number.isFinite(v)) throw Error("Invalid coordinate");
      target[row] = v;
      offset++;
    }
    pos += count * width;
  }
  return { indices, x, y, members: buf.slice(0, flags) };
}
