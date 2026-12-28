// FitChart emits straight segments only. Use its actual bin, tail, tick and
// curve coordinates so vector output does not have to refit or resample.
type Pen = Pick<CanvasRenderingContext2D, "moveTo" | "lineTo" | "closePath">;
export function traceFitPath(ctx: Pen, d: string) {
  const command = /([MLHVhvZ])\s*/y;
  const number = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?\s*/y;
  let pos = 0, x = 0, y = 0;
  const read = () => {
    number.lastIndex = pos;
    const value = Number(number.exec(d)?.[0]);
    if (!Number.isFinite(value)) throw Error("Invalid fit coordinate");
    pos = number.lastIndex;
    return value;
  };
  while (pos < d.length) {
    command.lastIndex = pos;
    const op = command.exec(d)?.[1];
    pos = command.lastIndex;
    switch (op) {
      case "M": x = read(); y = read(); ctx.moveTo(x, y); continue;
      case "L": x = read(); y = read(); break;
      case "H": x = read(); break;
      case "h": x += read(); break;
      case "V": y = read(); break;
      case "v": y += read(); break;
      case "Z": ctx.closePath(); continue;
      default: throw Error("Unsupported fit segment");
    }
    ctx.lineTo(x, y);
  }
}

// Only the internal FitChart snapshot reaches this writer. No external SVG,
// browser layout, editor handles, selection highlight or CSS is needed.
export function paintFitChart(ctx: CanvasRenderingContext2D, root: SVGSVGElement) {
  for (const node of root.querySelectorAll<SVGGraphicsElement>("rect,path,text")) {
    const attr = (name: string) => node.closest("[" + name + "]")?.getAttribute(name);
    const num = (name: string) => Number(node.getAttribute(name));
    const fill = attr("fill"), stroke = attr("stroke");
    ctx.save();
    if (fill && fill !== "none") ctx.fillStyle = fill;
    if (node instanceof SVGTextElement) {
      const transforms = node.transform.baseVal;
      for (let i = 0; i < transforms.numberOfItems; i++) {
        const { a, b, c, d, e, f } = transforms.getItem(i).matrix;
        ctx.transform(a, b, c, d, e, f);
      }
      ctx.font = [attr("font-style"), attr("font-weight"), attr("font-size"), attr("font-family")].join(" ");
      const anchor = attr("text-anchor");
      ctx.textAlign = anchor === "end" ? "right" : anchor === "middle" ? "center" : "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(node.textContent ?? "", num("x"), num("y"));
    } else {
      ctx.beginPath();
      if (node instanceof SVGPathElement) traceFitPath(ctx, node.getAttribute("d") ?? "");
      else ctx.rect(num("x"), num("y"), num("width"), num("height"));
      if (fill && fill !== "none") {
        ctx.globalAlpha = Number(attr("fill-opacity") ?? 1);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      if (stroke && stroke !== "none") {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = Number(attr("stroke-width") ?? 1);
        const dash = attr("stroke-dasharray");
        if (dash) ctx.setLineDash(dash.split(" ").map(Number));
        if (attr("stroke-linecap") === "round") ctx.lineCap = "round";
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}
