import { heatEMF } from "./heat-emf.ts";
import { copyVector } from "./vector-clipboard.ts";
import { encodeImage, imageExtension, imageFormats, type ImageFormat } from "./image-formats.ts";
import { plotPptx } from "./plot-pptx.ts";

export const heatFormats = [...imageFormats, "svg", "pptx"] as const;
export type HeatFormat = typeof heatFormats[number];
export const heatExtension = (format: HeatFormat) =>
  format === "svg" || format === "pptx" ? format : imageExtension(format);

// HeatPlate, HeatScale and the separate-panel layout use these primitives.
// Build an inert picture, without tooltips, raw readings, tube IDs, hidden
// series or the attributes that make a well interactive in the workspace.
const elements = new Set(["svg", "g", "rect", "polygon", "line", "path", "text", "tspan"]);
const attributes = new Set([
  "width", "height", "viewBox", "transform", "x", "y", "x1", "x2", "y1", "y2", "rx", "ry", "points", "d",
  "font-family", "font-size", "font-weight", "font-style", "text-anchor",
  "textLength", "lengthAdjust", "fill", "stroke", "stroke-width", "shape-rendering",
]);
const ns = "http://www.w3.org/2000/svg";
function pictureNode(node: Element): Element {
  const output = document.createElementNS(ns, node.localName);
  for (const attr of Array.from(node.attributes)) {
    if (!attributes.has(attr.name)) continue;
    if (/url\s*\(/i.test(attr.value)) throw Error("External reference in heat map");
    output.setAttribute(attr.name, attr.value);
  }
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE && (node.localName === "text" || node.localName === "tspan"))
      output.append(document.createTextNode(child.textContent ?? ""));
    else if (child instanceof Element && child.namespaceURI === ns && elements.has(child.localName))
      output.append(pictureNode(child));
  }
  return output;
}

export function heatRasterSize(width: number, height: number) {
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) throw Error("Invalid heat map size");
  // Preserve the existing 2x resolution within the plate export pixel budget.
  const scale = Math.min(2, Math.sqrt(16_000_000 / (width * height)), 16384 / Math.max(width, height));
  return {width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale))};
}

export function heatPicture(node: SVGSVGElement) {
  // Freeze once before image decoding or clipboard permission prompts.
  const size = heatRasterSize(node.width.baseVal.value, node.height.baseVal.value);
  const snapshot = pictureNode(node) as SVGSVGElement;
  const svg = new Blob([new XMLSerializer().serializeToString(snapshot)], {type:"image/svg+xml"});
  async function bitmap(format: Exclude<ImageFormat, "emf">) {
    const url = URL.createObjectURL(svg);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("Heat map canvas unavailable");
      ctx.drawImage(image, 0, 0, size.width, size.height);
      return await encodeImage(canvas, format);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return {
    svg,
    bitmap,
    async file(format: HeatFormat, name: string) {
      if (format === "svg") return svg;
      if (format === "emf") return heatEMF(snapshot);
      if (format === "pptx") return plotPptx([{ name, svg, png: await bitmap("png"), ...size }]);
      return bitmap(format);
    },
    async copyVector(zh: boolean) {
      const png = bitmap("png");
      try {
        const message = await copyVector(svg, png, zh, () => heatEMF(snapshot));
        if (message) return message;
      } catch {
        // The caller downloads this same SVG if vector copy is denied.
      }
      await png.catch(() => undefined);
    },
  };
}
