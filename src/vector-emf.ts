// EMF uses an integer logical grid. A high-resolution reference device keeps
// subpixel ticks, thin curves and font sizes at their 96 dpi physical size.
export const units = 8;
const dpi = 96 * units;
const nullPen = 0x80000008,
  nullBrush = 0x80000005;
const invalidRect = [0, 0, -1, -1]; // ignored per EMR_EXTTEXTOUTW
const align4 = (n: number) => Math.ceil(n / 4) * 4;
function coord(n: number) {
  const v = Math.round(n * units);
  if (!(Math.abs(v) <= 0x3fffffff)) throw Error("EMF coordinate out of range");
  return v;
}
function utf16(record: DataView, offset: number, text: string) {
  for (let i = 0; i < text.length; i++) record.setUint16(offset + 2 * i, text.charCodeAt(i), true);
}

export type Pen = {
  color: number;
  width: number;
  cap: CanvasLineCap;
  join: CanvasLineJoin;
  dash: number[];
};
export type Ink = number | Pen;
export type Rect = [number, number, number, number];
export type EmfText = {
  face: string;
  height: number;
  weight: number;
  italic: boolean;
  angle: number;
  color: number;
  // One advance per UTF-16 code unit in logical units (including surrogates).
  advances: number[];
};

// Classic GDI records only. No EMF+, image escapes or embedded bitmap fallback.
// Keep the handle table alive until EOF: saved DCs can still reference a brush.
export class VectorEMF {
  private parts: BlobPart[] = [];
  private block = new ArrayBuffer(65536);
  private offset = 0;
  private bytes = 0;
  private records = 0;
  private handles = new Map<string, number>();
  private brush = 0;
  private pen = 0;
  private font = 0;
  private depth = 0;
  private header: DataView;
  private ended = false;

  constructor(width: number, height: number) {
    const w = coord(width),
      h = coord(height);
    if (w < 1 || h < 1) throw Error("Empty EMF frame");
    this.header = this.record(1, [
      0,
      0,
      w - 1,
      h - 1,
      0,
      0,
      Math.round((w * 2540) / dpi),
      Math.round((h * 2540) / dpi),
      0x464d4520,
      0x10000,
      0,
      0,
      0,
      0,
      0,
      0,
      10 * dpi,
      10 * dpi,
      254,
      254,
    ]);
    this.record(18, [1]); // transparent background
    this.record(19, [2]); // WINDING
    this.record(22, [24]); // left aligned, alphabetic baseline
  }
  private record(type: number, values: number[], more = 0) {
    const n = 8 + values.length * 4 + more;
    if (this.ended || this.bytes + n > 64 * 1024 * 1024) throw Error("EMF export size limit");
    if (this.offset + n > this.block.byteLength) {
      this.parts.push(new Uint8Array(this.block, 0, this.offset));
      this.block = new ArrayBuffer(Math.max(65536, n));
      this.offset = 0;
    }
    const view = new DataView(this.block, this.offset, n);
    this.offset += n;
    this.bytes += n;
    this.records++;
    view.setUint32(0, type, true);
    view.setUint32(4, n, true);
    for (let i = 0; i < values.length; i++) view.setUint32(8 + i * 4, values[i], true);
    return view;
  }
  private handle(key: string, create: (id: number) => void) {
    let h = this.handles.get(key);
    if (!h) {
      h = this.handles.size + 1;
      if (h > 16384) throw Error("Too many EMF drawing objects");
      create(h);
      this.handles.set(key, h);
    }
    return h;
  }
  private select(kind: "pen" | "brush" | "font", id: number) {
    if (this[kind] === id) return;
    this.record(37, [id]);
    this[kind] = id;
  }
  private ink(ink: Ink) {
    if (typeof ink === "number") {
      this.select("pen", nullPen);
      this.select(
        "brush",
        this.handle("b" + ink, (h) => this.record(39, [h, 0, ink, 0])),
      );
      return;
    }
    this.select("brush", nullBrush);
    const dash = ink.dash.map((v) => Math.max(1, coord(v)));
    const style =
      0x10000 |
      { round: 0, square: 0x100, butt: 0x200 }[ink.cap] |
      { round: 0, bevel: 0x1000, miter: 0x2000 }[ink.join] |
      (dash.length ? 7 : 0);
    const pen = [style, Math.max(1, coord(ink.width)), 0, ink.color, 0, dash.length, ...dash];
    this.select(
      "pen",
      this.handle("p" + pen.join(","), (h) => {
        this.record(95, [h, 0, 0, 0, 0, ...pen]); // EMR_EXTCREATEPEN, solid brush
      }),
    );
  }
  clip(bounds: Rect) {
    this.record(33, []);
    this.depth++;
    this.record(30, bounds.map(coord));
  }
  unclip() {
    if (!this.depth) throw Error("Unbalanced EMF clip");
    this.record(34, [-1]);
    this.depth--;
    this.pen = this.brush = this.font = 0;
  }
  box(bounds: Rect, ink: Ink, ellipse = false) {
    this.ink(ink);
    this.record(ellipse ? 42 : 43, bounds.map(coord));
  }
  roundedBox(bounds: Rect, color: number, radius: number) {
    this.ink(color);
    // EMR_ROUNDRECT stores the corner ellipse diameters, not radii.
    const diameter = coord(2 * radius);
    this.record(44, [...bounds.map(coord), diameter, diameter]);
  }
  path(points: number[], ink: Ink, close: boolean) {
    if (points.length < 4) return;
    this.ink(ink);
    const n = points.length / 2;
    const rec = this.record(close || typeof ink === "number" ? 3 : 4, [0, 0, 0, 0, n], n * 8);
    let x0 = Infinity,
      x1 = -Infinity,
      y0 = Infinity,
      y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = coord(points[2 * i]),
        y = coord(points[2 * i + 1]);
      rec.setInt32(28 + i * 8, x, true);
      rec.setInt32(32 + i * 8, y, true);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    const pad = typeof ink === "number" ? 0 : coord(ink.width);
    [x0 - pad, y0 - pad, x1 + pad, y1 + pad].forEach((v, i) => rec.setInt32(8 + 4 * i, v, true));
  }
  text(x: number, y: number, text: string, style: EmfText) {
    if (!text.length) return;
    if (text.length !== style.advances.length || text.length > 65535) throw Error("Invalid EMF text run");
    const lf = [
      -Math.max(1, coord(style.height)),
      0,
      style.angle,
      style.angle,
      style.weight,
      (style.italic ? 1 : 0) | 0x1000000,
      0,
    ]; // DEFAULT_CHARSET
    this.select(
      "font",
      this.handle("f" + lf.join(",") + ":" + style.face, (h) => {
        const rec = this.record(82, [h, ...lf], 292); // EXTLOGFONTW = 320 bytes
        utf16(rec, 40, style.face.slice(0, 31));
      }),
    );
    this.record(24, [style.color]);
    const dx = 76 + align4(text.length * 2);
    const record = this.record(
      84,
      [...invalidRect, 1, 0, 0, coord(x), coord(y), text.length, 76, 0, ...invalidRect, dx],
      dx - 76 + 4 * text.length,
    );
    record.setFloat32(28, 2540 / dpi, true);
    record.setFloat32(32, 2540 / dpi, true);
    utf16(record, 76, text);
    let sum = 0,
      previous = 0;
    for (let i = 0; i < text.length; i++) {
      sum += style.advances[i];
      const end = coord(sum);
      record.setInt32(dx + i * 4, end - previous, true);
      previous = end;
    }
  }
  finish(): Blob {
    if (this.depth) throw Error("Unbalanced EMF clip");
    this.record(14, [0, 16, 20]);
    this.ended = true;
    this.header.setUint32(48, this.bytes, true);
    this.header.setUint32(52, this.records, true);
    this.header.setUint16(56, this.handles.size + 1, true);
    // Flush after fixing the header, also for multi-block files.
    this.parts.push(new Uint8Array(this.block, 0, this.offset));
    return new Blob(this.parts, { type: "image/emf" });
  }
}
