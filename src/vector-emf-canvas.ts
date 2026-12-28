import { VectorEMF, type Ink, type Rect } from "./vector-emf.ts";

type Shape = { points: number[]; closed: boolean } | { box: Rect; ellipse: boolean };
type Color = [number, number, number, number];

// Canvas serializes the sRGB styles used by CytoGlint as hex or rgba().
function rgba(style: string): Color {
  if (/^#[\da-f]{6}$/i.test(style)) {
    const rgb = parseInt(style.slice(1), 16);
    return [rgb >> 16, (rgb >> 8) & 255, rgb & 255, 1];
  }
  const rgba = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([.\d]+))?\)$/.exec(style);
  if (!rgba) throw Error("Unsupported EMF color");
  return [+rgba[1], +rgba[2], +rgba[3], Number(rgba[4] ?? 1)];
}

// Keep the browser's text metrics and state stack, but replace every painting
// operation. Unknown drawing commands must fail rather than draw on a scratch
// canvas and disappear from a successfully exported file.
export function emfCanvas(width: number, height: number) {
  const out = new VectorEMF(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d")!;
  if (!ctx) throw Error("EMF canvas unavailable");
  let path: Shape[] = [];
  const clips: Rect[] = [[0, 0, width, height]];
  const saved: number[] = [];
  const colors = new Map<string, Color>();
  let background: Color = [255, 255, 255, 1];
  let transform = ctx.getTransform(),
    scale = 1;
  function refresh() {
    transform = ctx.getTransform();
    const { a, b, c, d } = transform;
    scale = Math.hypot(a, b);
    if (scale <= 0 || Math.abs(a - d) > 1e-6 || Math.abs(b + c) > 1e-6)
      throw Error("Unsupported EMF transform");
  }
  const point = (x: number, y: number) => [
    transform.a * x + transform.c * y + transform.e,
    transform.b * x + transform.d * y + transform.f,
  ];
  const bounds = (x: number, y: number, w: number, h: number): Rect => {
    const [x0, y0] = point(x, y),
      [x1, y1] = point(x + w, y + h);
    return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
  };
  function color(fill: boolean) {
    const css = fill ? ctx.fillStyle : ctx.strokeStyle;
    if (typeof css !== "string" || ctx.globalCompositeOperation !== "source-over")
      throw Error("Unsupported EMF paint");
    let c = colors.get(css);
    if (!c) {
      c = rgba(css);
      if (colors.size < 4096) colors.set(css, c);
    }
    // Classic GDI brushes are opaque. Flatten each mark against the plot
    // background, never the previous event (overlaps will not accumulate).
    const alpha = c[3] * ctx.globalAlpha;
    const channel = (i: number) => Math.round(c[i] * alpha + background[i] * (1 - alpha));
    return { rgb: channel(0) | (channel(1) << 8) | (channel(2) << 16), alpha, c };
  }
  function pen(rgb: number) {
    return {
      color: rgb,
      width: ctx.lineWidth * scale,
      cap: ctx.lineCap,
      join: ctx.lineJoin,
      dash: ctx.getLineDash().map((v) => v * scale),
    };
  }
  function draw(shape: Shape, ink: Ink) {
    if ("points" in shape) {
      out.path(shape.points, ink, shape.closed);
      return;
    }
    const [l, t, r, b] = clips.at(-1)!;
    const pad = typeof ink === "number" ? 0 : ink.width;
    const [x0, y0, x1, y1] = shape.box;
    if (x0 > r + pad || x1 < l - pad || y0 > b + pad || y1 < t - pad) return;
    out.box(shape.box, ink, shape.ellipse);
  }
  // Draw the outlines of translucent histogram/fit profiles last. An opaque
  // approximation of a later tint would otherwise hide earlier curves.
  let profiles = false;
  const outlines: [Shape, Ink][] = [];
  function flush() {
    for (const [shape, ink] of outlines) draw(shape, ink);
    outlines.length = 0;
    profiles = false;
  }
  function paint(fill: boolean) {
    const { rgb, alpha } = color(fill);
    if (!alpha) return;
    const ink = fill ? rgb : pen(rgb);
    for (const shape of path) {
      if (fill && "points" in shape && alpha < 1) profiles = true;
      if (profiles && !fill && "points" in shape) {
        // A fit can extend a stroked curve to its baseline for a subsequent fill.
        outlines.push([{ ...shape, points: shape.points.slice() }, ink]);
      } else draw(shape, ink);
    }
  }
  function rectangle(x: number, y: number, w: number, h: number): Shape {
    if (Math.abs(transform.b) < 1e-7 || Math.abs(transform.a) < 1e-7)
      return { box: bounds(x, y, w, h), ellipse: false };
    return {
      points: [...point(x, y), ...point(x + w, y), ...point(x + w, y + h), ...point(x, y + h)],
      closed: true,
    };
  }
  function text(value: string, x: number, y: number, maxWidth?: number, runWidth?: number) {
    flush();
    if (!value || (maxWidth !== undefined && maxWidth <= 0)) return;
    const { rgb, alpha } = color(true);
    if (!alpha) return;
    const font = /^(.*?)([\d.]+)px\s+("[^"]+"|'[^']+'|[^,]+)/i.exec(ctx.font);
    if (!font) throw Error("Unsupported EMF font");
    const face = font[3].replace(/["']/g, "").trim();
    const metric = ctx.measureText(value);
    const squeeze = maxWidth && metric.width > maxWidth ? maxWidth / metric.width : 1;
    const anchor = ctx.textAlign === "center" ? 0.5 : ["end", "right"].includes(ctx.textAlign) ? 1 : 0;
    const height = Number(font[2]);
    const baseline =
      metric.alphabeticBaseline ??
      height *
        { top: -0.8, hanging: -0.7, middle: -0.3, alphabetic: 0, bottom: 0.2, ideographic: 0.1 }[
          ctx.textBaseline
        ];
    const [left, base] = point(x - anchor * metric.width * squeeze, y - baseline * squeeze);
    const advances: number[] = [];
    let sum = 0;
    for (const ch of value) {
      const w = ctx.measureText(ch).width;
      advances.push(w);
      if (ch.length === 2) advances.push(0);
      sum += w;
    }
    const factor = sum > 0 ? (scale * (runWidth ?? (squeeze * metric.width))) / sum : 0;
    out.text(left, base, value, {
      face: /^(system-ui|sans-serif)$/i.test(face) ? "Arial" : face,
      color: rgb,
      height: height * scale * squeeze,
      weight: /\bbold\b/.test(font[1]) ? 700 : Number(/\b\d00\b/.exec(font[1])?.[0] ?? 400),
      italic: /italic|oblique/.test(font[1]),
      angle: Math.round((-Math.atan2(transform.b, transform.a) * 1800) / Math.PI),
      advances: advances.map((v) => v * factor),
    });
  }
  const methods = {
    save() {
      ctx.save();
      saved.push(clips.length);
    },
    restore() {
      const n = saved.pop();
      if (!n) throw Error("Unbalanced EMF restore");
      while (clips.length > n) {
        flush();
        out.unclip();
        clips.pop();
      }
      ctx.restore();
      refresh();
    },
    beginPath() {
      path = [];
    },
    moveTo(x: number, y: number) {
      path.push({ points: point(x, y), closed: false });
    },
    lineTo(x: number, y: number) {
      const sub = path.at(-1);
      if (!sub) return methods.moveTo(x, y);
      if (!("points" in sub) || sub.closed) throw Error("Unsupported EMF continuation");
      sub.points.push(...point(x, y));
    },
    closePath() {
      const sub = path.at(-1);
      if (sub && "points" in sub) sub.closed = true;
    },
    rect(x: number, y: number, w: number, h: number) {
      path.push(rectangle(x, y, w, h));
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      if (start !== 0 || end !== Math.PI * 2 || r < 0) throw Error("Unsupported EMF arc");
      const [cx, cy] = point(x, y),
        d = r * scale;
      path.push({ box: [cx - d, cy - d, cx + d, cy + d], ellipse: true });
    },
    ellipse(x: number, y: number, rx: number, ry: number, rotation: number, start: number, end: number) {
      if (rotation || transform.b || transform.c || start !== 0 || end !== Math.PI * 2)
        throw Error("Unsupported EMF ellipse");
      path.push({ box: bounds(x - rx, y - ry, 2 * rx, 2 * ry), ellipse: true });
    },
    clip(...args: unknown[]) {
      flush();
      const shape = path[0];
      if (args.length || path.length !== 1 || !("box" in shape) || shape.ellipse)
        throw Error("Unsupported EMF clip");
      out.clip(shape.box);
      clips.push(shape.box);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      flush();
      const { rgb, alpha, c } = color(true);
      if (!alpha || !w || !h) return;
      if (x === 0 && y === 0 && w === width && h === height && alpha === 1 && transform.isIdentity)
        background = c;
      draw(rectangle(x, y, w, h), rgb);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      flush();
      const { rgb, alpha } = color(false);
      if (alpha) draw(rectangle(x, y, w, h), pen(rgb));
    },
    stroke(...args: unknown[]) {
      if (args.length) throw Error("Unsupported EMF stroke path");
      paint(false);
    },
    fill(...args: unknown[]) {
      if (args.length) throw Error("Unsupported EMF fill path");
      paint(true);
    },
    fillText: text,
  };
  const writer = new Proxy(ctx, {
    get(target, key) {
      if (Object.hasOwn(methods, key)) return methods[key as keyof typeof methods];
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (["getTransform", "measureText", "getLineDash", "setLineDash"].includes(String(key)))
        return value.bind(target);
      if (
        ["scale", "rotate", "translate", "transform", "setTransform", "resetTransform"].includes(String(key))
      )
        return (...args: unknown[]) => {
          value.apply(target, args);
          refresh();
        };
      throw Error("Unsupported EMF command: " + String(key));
    },
    set: (target, key, value) => Reflect.set(target, key, value, target),
  });
  return {
    writer,
    // SVG textLength controls advances independently of the font height.
    textRun(value: string, x: number, y: number, width: number) {
      text(value, x, y, undefined, width);
    },
    roundedBox(x: number, y: number, w: number, h: number, radius: number) {
      flush();
      const { rgb, alpha } = color(true);
      if (alpha) out.roundedBox(bounds(x, y, w, h), rgb, radius * scale);
    },
    finish() {
      flush();
      if (saved.length) throw Error("Unbalanced EMF state");
      return out.finish();
    },
  };
}
