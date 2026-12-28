import { emfCanvas } from "./vector-emf-canvas.ts";

// Replay only the geometry emitted by HeatPlate, HeatScale and BatchHeatMap.
// Work on the detached, filtered export snapshot, never on interactive nodes.
export function heatEMF(svg: SVGSVGElement) {
  const width = svg.width.baseVal.value, height = svg.height.baseVal.value;
  const view = svg.viewBox.baseVal;
  const scale = Math.min(width / view.width, height / view.height);
  const { writer: ctx, finish, textRun, roundedBox } = emfCanvas(width, height);
  // The viewBox uses the default xMidYMid meet, with rounded CSS dimensions.
  ctx.translate((width - scale * view.width) / 2, (height - scale * view.height) / 2);
  ctx.scale(scale, scale);
  const family = svg.getAttribute("font-family");
  const size = svg.getAttribute("font-size");
  const style = svg.getAttribute("font-style");
  ctx.fillStyle = svg.getAttribute("fill")!;
  ctx.lineCap = "butt";

  function caption(node: SVGTextElement, x: number, y: number) {
    const weight = node.getAttribute("font-weight") ?? svg.getAttribute("font-weight");
    ctx.font = [style, weight, size, family].join(" ");
    // Join adjacent React text fragments before measuring or writing a label.
    // A colored tspan stays separate from the rest of the caption.
    node.normalize();
    const runs = Array.from(node.childNodes, child => {
      const text = child.textContent ?? "";
      return { text, width: ctx.measureText(text).width,
        color: child instanceof Element ? child.getAttribute("fill") : null };
    });
    const natural = runs.reduce((sum, run) => sum + run.width, 0);
    if (!natural) return;
    const length = node.hasAttribute("textLength") ? node.textLength.baseVal.value : natural;
    const anchor = node.getAttribute("text-anchor");
    x -= length * (anchor === "end" ? 1 : anchor === "middle" ? 0.5 : 0);
    const base = ctx.fillStyle;
    for (const run of runs) {
      const advance = run.width * length / natural;
      ctx.fillStyle = run.color ?? base;
      textRun(run.text, x, y, advance);
      x += advance;
    }
  }

  function draw(node: Element) {
    if (node.getAttribute("fill") === "transparent" && !node.hasAttribute("stroke")) return;
    ctx.save();
    const attr = (name: string) => Number(node.getAttribute(name));
    const x = attr("x"), y = attr("y");
    if (node instanceof SVGGraphicsElement && node.hasAttribute("transform")) {
      const matrix = node.transform.baseVal.consolidate()!.matrix;
      ctx.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
    }
    const fill = node.getAttribute("fill"), stroke = node.getAttribute("stroke");
    if (fill && fill !== "none") ctx.fillStyle = fill;
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = attr("stroke-width") || 1;
    }
    if (node instanceof SVGGElement) {
      for (const child of node.children) draw(child);
    } else if (node instanceof SVGTextElement) {
      caption(node, x, y);
    } else if (node instanceof SVGRectElement) {
      const w = attr("width"), h = attr("height");
      if (fill !== "none") {
        if (attr("rx")) roundedBox(x, y, w, h, attr("rx"));
        else ctx.fillRect(x, y, w, h);
      }
      if (stroke) ctx.strokeRect(x, y, w, h);
    } else if (node instanceof SVGPolygonElement) {
      ctx.beginPath();
      for (let i = 0; i < node.points.numberOfItems; i++) {
        const p = node.points.getItem(i);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      if (fill !== "none") ctx.fill();
      if (stroke) ctx.stroke();
    } else if (node instanceof SVGLineElement) {
      ctx.beginPath();
      ctx.moveTo(attr("x1"), attr("y1"));
      ctx.lineTo(attr("x2"), attr("y2"));
      ctx.stroke();
    } else {
      throw Error("Unsupported heat map geometry: " + node.localName);
    }
    ctx.restore();
  }
  for (const child of svg.children) draw(child);
  return finish();
}
