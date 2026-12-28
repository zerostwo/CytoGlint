import { Zip, ZipDeflate, ZipPassThrough } from "fflate";

export type PlotPptxSlide = {
  name: string;
  svg: Blob & { readonly axisDescription?: string };
  png: Blob;
  width: number;
  height: number;
};

export const PPTX_MAX_SLIDES = 512;
export const PPTX_MAX_BYTES = 256 * 1024 * 1024;
const mime = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
const namespaces = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="${drawing}" xmlns:r="${office}"`;
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
// Standard wide screen, in English Metric Units. Leave 0.25" around the picture.
const width = 12192000,
  height = 6858000,
  inset = 228600;

function label(name: string, n: number, limit = 255) {
  const text = name.replace(/[\u0000-\u001f\ud800-\udfff\ufffe\uffff]/gu, " ").trim();
  return Array.from(text || `Plot ${n}`)
    .slice(0, limit)
    .join("")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

// Only package-internal, generated paths are ever used as relationship targets.
type Link = [type: string, target: string];
function relationships(links: Link[]) {
  return (
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    links
      .map(
        ([type, target], i) =>
          `<Relationship Id="rId${i + 1}" Type="${office}/${type}" Target="${target}"/>`,
      )
      .join("") +
    "</Relationships>"
  );
}
function contentTypes(indices: number[]) {
  const part = (path: string, type: string) =>
    `<Override PartName="/ppt/${path}.xml" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`;
  return (
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/><Default Extension="svg" ContentType="image/svg+xml"/>' +
    part("presentation", "presentationml.presentation.main") +
    part("slideMasters/slideMaster1", "presentationml.slideMaster") +
    part("slideLayouts/slideLayout1", "presentationml.slideLayout") +
    part("theme/theme1", "theme") +
    indices.map((n) => part(`slides/slide${n}`, "presentationml.slide")).join("") +
    "</Types>"
  );
}
function presentation(indices: number[]) {
  return (
    `<p:presentation ${namespaces}>` +
    '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
    "<p:sldIdLst>" +
    indices.map((n) => `<p:sldId id="${255 + n}" r:id="rId${n + 1}"/>`).join("") +
    "</p:sldIdLst>" +
    `<p:sldSz cx="${width}" cy="${height}" type="screen16x9"/><p:notesSz cx="6858000" cy="9144000"/>` +
    "</p:presentation>"
  );
}

// A shared blank layout, master and minimal complete theme keep the slides editable.
const group =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';
const master =
  `<p:sldMaster ${namespaces}><p:cSld>` +
  '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' +
  `<p:spTree>${group}</p:spTree></p:cSld>` +
  '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
  '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>';
const colors = "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>";
const layout = `<p:sldLayout ${namespaces} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${group}</p:spTree></p:cSld>${colors}</p:sldLayout>`;
function theme() {
  const palette = {
    dk1: "000000",
    lt1: "FFFFFF",
    dk2: "182E42",
    lt2: "F2F5F8",
    accent1: "007B74",
    accent2: "3562BF",
    accent3: "5750AA",
    accent4: "BC4E24",
    accent5: "19854A",
    accent6: "BD8D00",
    hlink: "004CB3",
    folHlink: "774493",
  };
  const fonts = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>';
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  // DrawingML requires at least three entries in each style list.
  return (
    `<a:theme xmlns:a="${drawing}" name="CytoGlint"><a:themeElements><a:clrScheme name="CytoGlint">` +
    Object.entries(palette)
      .map(([key, value]) => `<a:${key}><a:srgbClr val="${value}"/></a:${key}>`)
      .join("") +
    `</a:clrScheme><a:fontScheme name="Arial"><a:majorFont>${fonts}</a:majorFont><a:minorFont>${fonts}</a:minorFont></a:fontScheme>` +
    `<a:fmtScheme name="CytoGlint"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>` +
    [6350, 12700, 19050]
      .map((w) => `<a:ln w="${w}">${fill}<a:prstDash val="solid"/></a:ln>`)
      .join("") +
    "</a:lnStyleLst><a:effectStyleLst>" +
    "<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3) +
    `</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`
  );
}

function slideXml(slide: PlotPptxSlide, n: number) {
  const scale = Math.min((width - 2 * inset) / slide.width, (height - 2 * inset) / slide.height);
  const w = Math.round(scale * slide.width),
    h = Math.round(scale * slide.height);
  const x = Math.round((width - w) / 2),
    y = Math.round((height - h) / 2);
  const text = slide.svg.axisDescription;
  const alt = text ? ` descr="${label(text, n, 8192)}"` : "";
  // Office SVG support is an extension of a single picture. Other readers see its PNG.
  return (
    `<p:sld ${namespaces}><p:cSld><p:spTree>${group}<p:pic><p:nvPicPr>` +
    `<p:cNvPr id="2" name="${label(slide.name, n)}"${alt}/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    '<p:blipFill><a:blip r:embed="rId2"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">' +
    '<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rId3"/>' +
    "</a:ext></a:extLst></a:blip><a:stretch><a:fillRect/></a:stretch></p:blipFill>" +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree></p:cSld>${colors}</p:sld>`
  );
}

function checkPng(bytes: Uint8Array, slide: PlotPptxSlide) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.length < 45 ||
    data.getUint32(0) !== 0x89504e47 ||
    data.getUint32(4) !== 0x0d0a1a0a ||
    data.getUint32(8) !== 13 ||
    data.getUint32(12) !== 0x49484452
  )
    throw Error("Invalid plot PNG");
  const w = data.getUint32(16),
    h = data.getUint32(20);
  // Raster exports may have been scaled and rounded to whole pixels independently.
  if (!w || !h || Math.abs(w * slide.height - h * slide.width) > slide.width + slide.height)
    throw Error("Mismatched plot PNG");
}

// plotSVG references local clip paths only. A bitmap belongs in the separate
// PNG fallback, never inside the presentation’s vector picture.
function checkSvg(bytes: Uint8Array) {
  const svg = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (
    !/^\s*<svg\b[^>]*\sxmlns=["']http:\/\/www\.w3\.org\/2000\/svg["']/.test(svg) ||
    !/<\/svg>\s*$/.test(svg) ||
    /<!|<\?|<(?:script|style|foreignObject|image)\b|<[^>]*\s(?:on\w+|(?:xlink:)?href(?!\s*=\s*["']#))\s*=|<[^>]*url\(\s*[^#\s]/i.test(
      svg,
    )
  )
    throw Error("Invalid plot SVG");
}

export async function plotPptx(slides: PlotPptxSlide[]): Promise<Blob> {
  if (!slides.length || slides.length > PPTX_MAX_SLIDES) throw new RangeError("PPTX slide count");
  let bytes = 0;
  const input = slides.map((slide) => {
    if (
      ![slide.width, slide.height].every((n) => Number.isFinite(n) && n >= 1 && n <= 16384) ||
      !slide.png.size ||
      !slide.svg.size
    )
      throw Error("Invalid plot");
    bytes += slide.png.size + slide.svg.size;
    if (bytes > PPTX_MAX_BYTES) throw new RangeError("PPTX media size");
    return { ...slide };
  });
  const indices = input.map((_, i) => i + 1);
  const parts: BlobPart[] = [];
  let error: Error | undefined,
    complete = false;
  const archive = new Zip((err, chunk, final) => {
    if (err) error = err;
    else parts.push(new Uint8Array(chunk));
    complete = final;
  });
  const add = (path: string, data: Uint8Array) => {
    const file = path.endsWith(".png")
      ? new ZipPassThrough(path)
      : new ZipDeflate(path, { level: 3 });
    archive.add(file);
    file.push(data, true);
    if (error) throw error;
  };
  const encoder = new TextEncoder();
  const xml = (path: string, data: string) => add(path, encoder.encode(declaration + data));
  try {
    xml("[Content_Types].xml", contentTypes(indices));
    xml("_rels/.rels", relationships([["officeDocument", "ppt/presentation.xml"]]));
    xml("ppt/presentation.xml", presentation(indices));
    xml(
      "ppt/_rels/presentation.xml.rels",
      relationships([
        ["slideMaster", "slideMasters/slideMaster1.xml"],
        ...indices.map((n): Link => ["slide", `slides/slide${n}.xml`]),
      ]),
    );
    xml("ppt/theme/theme1.xml", theme());
    xml("ppt/slideMasters/slideMaster1.xml", master);
    xml(
      "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      relationships([
        ["slideLayout", "../slideLayouts/slideLayout1.xml"],
        ["theme", "../theme/theme1.xml"],
      ]),
    );
    xml("ppt/slideLayouts/slideLayout1.xml", layout);
    xml(
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
      relationships([["slideMaster", "../slideMasters/slideMaster1.xml"]]),
    );
    for (const n of indices) {
      const slide = input[n - 1];
      xml(`ppt/slides/slide${n}.xml`, slideXml(slide, n));
      xml(
        `ppt/slides/_rels/slide${n}.xml.rels`,
        relationships([
          ["slideLayout", "../slideLayouts/slideLayout1.xml"],
          ["image", `../media/plot${n}.png`],
          ["image", `../media/plot${n}.svg`],
        ]),
      );
      const png = new Uint8Array(await slide.png.arrayBuffer());
      checkPng(png, slide);
      add(`ppt/media/plot${n}.png`, png);
      const svg = new Uint8Array(await slide.svg.arrayBuffer());
      checkSvg(svg);
      add(`ppt/media/plot${n}.svg`, svg);
    }
    archive.end();
    if (error || !complete) throw error ?? Error("Incomplete PPTX");
    return new Blob(parts, { type: mime });
  } catch (err) {
    archive.terminate();
    throw err;
  }
}
