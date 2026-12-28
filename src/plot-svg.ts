import { plotLayers, type PlotSource } from "./plot-paint.ts";
import { copyBorderPadding, drawCopyBorder, type PlotFormat } from "./plot-format.ts";

const escape = (s: unknown) =>
  String(s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const n = (v: number) => String(Math.round(v * 1000) / 1000);

// Replay the same display list. The real canvas context retains transforms,
// font metrics and graphics state. No raster image or active content is embedded.
export function plotSVG(tile: PlotSource, border?: Pick<PlotFormat, "text" | "background">) {
  const scene = plotLayers(tile);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!scene || !ctx) throw Error("SVG");
  const out: string[] = [];
  let path = "",
    clip = 0;
  const rect = (x: number, y: number, w: number, h: number) =>
    "M" + n(x) + " " + n(y) + "h" + n(w) + "v" + n(h) + "h" + n(-w) + "Z";
  function transformation() {
    const transform = ctx!.getTransform();
    return transform.isIdentity
      ? ""
      : ' transform="matrix(' +
        [
          transform.a,
          transform.b,
          transform.c,
          transform.d,
          transform.e,
          transform.f,
        ]
          .map(n)
          .join(" ") +
        ')"';
  }
  function style(fill: boolean) {
    const color = String(fill ? ctx!.fillStyle : ctx!.strokeStyle);
    const rgb = color.match(/^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([.\d]+)\)$/);
    const c = rgb ? "rgb(" + rgb.slice(1, 4).join(",") + ")" : color;
    const alpha = ctx!.globalAlpha * (rgb ? Number(rgb[4]) : 1);
    // Layer guides use flat dashes. Only dotted copy borders need round caps.
    const dash = fill ? [] : ctx!.getLineDash();
    return (
      transformation() +
      (!fill && ctx!.lineCap !== "butt" ? ' stroke-linecap="' + ctx!.lineCap + '"' : "") +
      (dash.length ? ' stroke-dasharray="' + dash.map(n).join(" ") + '"' : "") +
      (dash.length && ctx!.lineDashOffset ? ' stroke-dashoffset="' + n(ctx!.lineDashOffset) + '"' : "") +
      (alpha === 1 ? "" : ' opacity="' + n(alpha) + '"') +
      (fill
        ? ' fill="' + escape(c) + '"'
        : ' fill="none" stroke="' +
          escape(c) +
          '" stroke-width="' +
          n(ctx!.lineWidth) +
          '"')
    );
  }
  const emit = (d: string, fill: boolean) => {
    if (d) out.push('<path d="' + d + '"' + style(fill) + "/>");
  };
  const methods = {
    save() {
      ctx!.save();
      out.push("<g>");
    },
    restore() {
      ctx!.restore();
      out.push("</g>");
    },
    beginPath() {
      path = "";
    },
    moveTo(x: number, y: number) {
      path += "M" + n(x) + " " + n(y);
    },
    lineTo(x: number, y: number) {
      path += "L" + n(x) + " " + n(y);
    },
    closePath() {
      path += "Z";
    },
    rect(x: number, y: number, w: number, h: number) {
      path += rect(x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      emit(rect(x, y, w, h), true);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      emit(rect(x, y, w, h), false);
    },
    stroke() {
      emit(path, false);
    },
    fill() {
      emit(path, true);
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      if (start !== 0 || end !== 2 * Math.PI) throw Error("Unsupported arc");
      path +=
        "M" +
        n(x - r) +
        " " +
        n(y) +
        "a" +
        n(r) +
        " " +
        n(r) +
        " 0 1 0 " +
        n(2 * r) +
        " 0a" +
        n(r) +
        " " +
        n(r) +
        " 0 1 0 " +
        n(-2 * r) +
        " 0Z";
    },
    ellipse(x: number, y: number, rx: number, ry: number, rotation: number, start: number, end: number) {
      if (rotation || start !== 0 || end !== 2 * Math.PI) throw Error("Unsupported ellipse");
      const arc = "a" + n(rx) + " " + n(ry) + " 0 1 0 ";
      path += "M" + n(x - rx) + " " + n(y) + arc + n(2 * rx) + " 0" + arc + n(-2 * rx) + " 0Z";
    },
    clip() {
      const id = "clip" + ++clip;
      // Clip rectangles share the layer's coordinate system. A table can
      // center the chart horizontally or vertically inside the outer scene.
      // The optional clipboard border translates the entire SVG separately.
      if (out.at(-1) !== "<g>") throw Error("Unsupported clip");
      out.pop();
      out.push(
        '<defs><clipPath id="' +
          id +
          '"><path d="' +
          path +
          '"' + transformation() + '/></clipPath></defs><g clip-path="url(#' +
          id +
          ')">',
      );
    },
    fillText(text: string, x: number, y: number, max?: number) {
      const anchor =
        ctx!.textAlign === "center"
          ? "middle"
          : ctx!.textAlign === "right"
            ? "end"
            : "start";
      // The gate labels start just inside the clip at the top of a histogram.
      // SVG defaults to alphabetic. Convert every canvas baseline to that
      // coordinate, or retain the alignment if the browser lacks metrics.
      const align = ctx!.textBaseline;
      const offset = align === "alphabetic" ? 0 : ctx!.measureText(text).alphabeticBaseline;
      const fallback = { top: "text-before-edge", bottom: "text-after-edge", middle: "central",
        hanging: "hanging", ideographic: "ideographic", alphabetic: "alphabetic" };
      const baseline = Number.isFinite(offset) ? "" : ' dominant-baseline="' + fallback[align] + '"';
      const squeeze =
        max && ctx!.measureText(text).width > max
          ? ' textLength="' + n(max) + '" lengthAdjust="spacingAndGlyphs"'
          : "";
      out.push(
        '<text x="' +
          n(x) +
          '" y="' +
          n(Number.isFinite(offset) ? y - offset : y) +
          '" text-anchor="' +
          anchor +
          '" style="font:' +
          escape(ctx!.font) +
          '"' +
          baseline +
          (/^ | $|  /.test(text) ? ' xml:space="preserve"' : "") +
          squeeze +
          style(true) +
          ">" +
          escape(text) +
          "</text>",
      );
    },
  };
  const writer = new Proxy(ctx, {
    get(target, key) {
      if (Object.hasOwn(methods, key))
        return methods[key as keyof typeof methods];
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set: (target, key, value) => Reflect.set(target, key, value, target),
  });
  const margin = border ? copyBorderPadding : 0;
  const width = scene.width + 2 * margin, height = scene.height + 2 * margin;
  if (border) {
    drawCopyBorder(writer, width, height, border);
    // Move the entire scene, including clip paths, without changing plot coordinates.
    out.push(`<g transform="translate(${margin} ${margin})">`);
  }
  for (const layer of scene.list) {
    writer.save();
    layer!.paint(writer, true);
    writer.restore();
  }
  if (border) out.push("</g>");
  const wh = n(width) + " " + n(height);
  // Keep the complete visible labels with this exact render, even if another
  // plot becomes active before an asynchronous multi-slide export completes.
  const axisDescription = scene.axisDescription;
  const vector = new Blob(
    [
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
        n(width) +
        '" height="' +
        n(height) +
        '" viewBox="0 0 ' +
        wh +
        '">',
      axisDescription ? "<desc>" + escape(axisDescription) + "</desc>" : "",
      ...out,
      "</svg>",
    ],
    { type: "image/svg+xml" },
  );
  return Object.assign(vector, { axisDescription });
}
