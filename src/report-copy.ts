import { encodeReportPage } from "./report-page-image";

// Only selected rendered objects enter the clipboard. Preserve native tables for
// spreadsheets, and send a 2× PNG for mixed selections and graphics.
function copyStyles(source: Element, target: Element) {
  const props = [
    "box-sizing",
    "display",
    "position",
    "top",
    "left",
    "width",
    "height",
    "max-height",
    "gap",
    "white-space",
    "overflow",
    "overflow-wrap",
    "word-break",
    "object-fit",
    "font-size",
    "font-family",
    "font-style",
    "text-decoration-line",
    "font-weight",
    "line-height",
    "text-align",
    "text-overflow",
    "color",
    "padding",
    "margin",
    "background-color",
    "border-top",
    "border-bottom",
    "border-left",
    "border-right",
    "border-collapse",
    "table-layout",
    "grid-template-columns",
    "grid-template-rows",
    "align-items",
    "justify-content",
    "flex-wrap",
    "vertical-align",
  ];
  const styles = getComputedStyle(source);
  const clone = target as HTMLElement;
  for (const name of props) {
    if (
      (name === "width" || name === "height") &&
      source.matches(".report-model-values *, .report-curves span, th, td, tr")
    )
      continue;
    clone.style.setProperty(name, styles.getPropertyValue(name));
  }
  // The fitted SVG is self-contained. Preserve its viewBox coordinates and labels.
  if (source instanceof SVGSVGElement) return;
  Array.from(source.children).forEach((node, i) => copyStyles(node, target.children[i]));
}
async function selectionImage(nodes: HTMLElement[], page = false, signal?: AbortSignal) {
  const x = Math.min(...nodes.map((n) => n.offsetLeft)),
    y = Math.min(...nodes.map((n) => n.offsetTop));
  const w = Math.max(...nodes.map((n) => n.offsetLeft + n.offsetWidth)) - x;
  const h = Math.max(...nodes.map((n) => n.offsetTop + n.offsetHeight)) - y;
  if (!w || !h) throw Error();
  const container = document.createElement("div");
  container.style.cssText = "position:relative;width:" + w + "px;height:" + h + "px;background:white";
  for (const node of nodes) {
    const clone = node.cloneNode(true) as HTMLElement;
    copyStyles(node, clone);
    clone.style.left = node.offsetLeft - x + "px";
    clone.style.top = node.offsetTop - y + "px";
    clone.querySelectorAll(".report-grip,[data-fit-tools],.fit-drag-help").forEach((el) => el.remove());
    if (page) {
      clone.style.margin = "0";
      clone.style.position = "relative";
      clone.style.zoom = "1";
      clone.querySelectorAll(".report-band-grip,[data-band-editor],.report-guide,.report-marquee").forEach(el => el.remove());
      clone.querySelectorAll(".report-band").forEach(el => {
        el.removeAttribute("data-editing");
        el.removeAttribute("data-active");
      });
      clone.querySelectorAll(".report-band-item").forEach(el=>el.removeAttribute("data-picked"));
    }
    container.appendChild(clone);
  }
  const xml = new XMLSerializer().serializeToString(container);
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    w * 2 +
    '" height="' +
    h * 2 +
    '" viewBox="0 0 ' +
    w +
    " " +
    h +
    '"><foreignObject width="100%" height="100%">' +
    xml +
    "</foreignObject></svg>";
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  await image.decode();
  signal?.throwIfAborted();
  const canvas = document.createElement("canvas");
  canvas.width = w * 2;
  canvas.height = h * 2;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error();
  ctx.drawImage(image, 0, 0);
  if (page) {
    try { return await encodeReportPage(canvas, signal); }
    finally { canvas.width = 0; }
  }
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject()), "image/png", 0.96),
  );
}
export async function reportPageImage(paper: HTMLElement, signal?: AbortSignal) {
  // A 1px table rule is rounded to a device pixel at the current CSS zoom.
  // Measure at paper scale while cloning, then restore the preview before
  // decoding the image. Never write the user's zoom or the document styles.
  let image: Promise<Blob>, width: number, height: number;
  paper.setAttribute("data-paper-capture", "");
  try {
    width = paper.offsetWidth * 2;
    height = paper.offsetHeight * 2;
    image = selectionImage([paper], true, signal);
  } finally {
    paper.removeAttribute("data-paper-capture");
  }
  const blob = await image;
  if (blob.type !== "image/jpeg") throw Error("JPEG");
  return { width, height, bytes: new Uint8Array(await blob.arrayBuffer()) };
}
import { officeContents, writeOffice } from "./report-office";

// A hidden sheet has no offset metrics. Lay out selected sheets off screen
// just long enough to capture their styled nodes. Stack the selected bounds
// in page order without dragging the rest of the report onto the clipboard.
export async function copyForOffice(stage: HTMLElement, current = () => true) {
  const groups = Array.from(stage.querySelectorAll<HTMLElement>('.report-paper[data-owner="0"]'))
    .map(page=>({page,nodes:Array.from(page.querySelectorAll<HTMLElement>('.paper-item[data-picked="true"]'))}))
    .filter(group=>group.nodes.length);
  const nodes=groups.flatMap(g=>g.nodes);
  if (!nodes.length || nodes.some((n) => n.querySelector("[data-report-blocked]"))) throw Error();
  const reset = new Map<HTMLElement, string>();
  // Match the PDF capture scale. Fractional CSS zoom otherwise changes the
  // computed cell borders and line wrapping in the Office image.
  const fullSize = groups.map(g => g.page).filter(page => !page.hasAttribute("data-paper-capture"));
  const x = stage.scrollLeft, y = stage.scrollTop;
  let output:Promise<Blob>|undefined;
  let contents: ReturnType<typeof officeContents>;
  try {
    fullSize.forEach(page => page.setAttribute("data-paper-capture", ""));
    let offset=0;
    for(const {page,nodes} of groups) {
      if(!page.offsetHeight){
        reset.set(page,page.style.cssText);
        Object.assign(page.style,{display:"block",position:"fixed",left:"-300vw"});
      }
      const delta=offset-Math.min(...nodes.map(n=>n.offsetTop));
      const bottom=Math.max(...nodes.map(n=>n.offsetTop+n.offsetHeight))+delta;
      if(groups.length>1)for(const n of nodes){
        reset.set(n,n.style.cssText);
        n.style.top=n.offsetTop+delta+"px";
      }
      offset=bottom+18;
    }
    contents = officeContents(nodes);
    // Keep large selections available to the internal clipboard even when a
    // 2x raster would exceed a practical browser canvas size.
    if(offset<=8000 && typeof navigator.clipboard?.write==="function" && typeof window.ClipboardItem==="function")output=selectionImage(nodes);
  } finally {
    reset.forEach((css,node)=>{node.style.cssText=css});
    fullSize.forEach(page => page.removeAttribute("data-paper-capture"));
    if (stage.scrollLeft !== x || stage.scrollTop !== y) stage.scrollTo(x, y);
  }
  return writeOffice(contents, output, current);
}
