import { zipSync } from "fflate";

export type RasterPage = { width: number; height: number; bytes: Uint8Array };
export type PDFDocument = { filename: string; pages: RasterPage[] };

// A single DCT stream per page preserves the exact chart, CJK labels, colors
// and line breaks of the preview. Only numeric constants enter the PDF syntax.
export function reportPDF(pages: RasterPage[]) {
  if (!pages.length) throw Error("Missing page");
  const chunks: Uint8Array[] = [],
    offsets: number[] = [0];
  const encoder = new TextEncoder();
  let length = 0;
  const write = (raw: string | Uint8Array) => {
    const bytes = typeof raw === "string" ? encoder.encode(raw) : raw;
    chunks.push(bytes);
    length += bytes.length;
  };
  function begin(id: number) {
    offsets.push(length);
    write(id + " 0 obj\n");
  }
  write("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  begin(1);
  write("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  begin(2);
  write(
    "<< /Type /Pages /Count " +
      pages.length +
      " /Kids [" +
      pages.map((_, i) => 3 + i * 3 + " 0 R").join(" ") +
      "] >>\nendobj\n",
  );
  pages.forEach(({ width, height, bytes }, i) => {
    if (
      !Number.isSafeInteger(width) ||
      width < 1 ||
      !Number.isSafeInteger(height) ||
      height < 1 ||
      bytes.length < 4 ||
      bytes[0] !== 255 ||
      bytes[1] !== 216 ||
      bytes.at(-2) !== 255 ||
      bytes.at(-1) !== 217
    )
      throw Error("Invalid JPEG page");
    const page = 3 + i * 3;
    const size = width > height ? "841.89 595.28" : "595.28 841.89";
    const [x, y] = size.split(" ");
    begin(page);
    write(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " +
        size +
        "] /Resources << /XObject << /P " +
        (page + 1) +
        " 0 R >> >> /Contents " +
        (page + 2) +
        " 0 R >>\nendobj\n",
    );
    begin(page + 1);
    write(
      "<< /Type /XObject /Subtype /Image /Width " +
        width +
        " /Height " +
        height +
        " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " +
        bytes.length +
        " >>\nstream\n",
    );
    write(bytes);
    write("\nendstream\nendobj\n");
    const stream = "q\n" + x + " 0 0 " + y + " 0 0 cm\n/P Do\nQ\n";
    begin(page + 2);
    write("<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream\nendobj\n");
  });
  const xref = length;
  write("xref\n0 " + offsets.length + "\n0000000000 65535 f \n");
  for (const offset of offsets.slice(1)) write(String(offset).padStart(10, "0") + " 00000 n \n");
  write("trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");
  const result = new Uint8Array(length);
  let pos = 0;
  for (const bytes of chunks) {
    result.set(bytes, pos);
    pos += bytes.length;
  }
  return result;
}

export async function downloadDocuments(
  documents: PDFDocument[],
  stamp: string,
  signal: AbortSignal,
  progress: (index: number, total: number, name: string) => void,
) {
  if (!documents.length) throw Error("No documents");
  const single = documents.length === 1;
  const files: Record<string, Uint8Array> = {};
  for (const [i, d] of documents.entries()) {
    signal.throwIfAborted();
    progress(i, documents.length, d.filename);
    await new Promise((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
    files[d.filename] = reportPDF(d.pages);
  }
  const payload = single ? files[documents[0].filename] : zipSync(files, { level: 0 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  signal.throwIfAborted();
  const link = document.createElement("a");
  link.download = single ? documents[0].filename : "CytoGlint_" + stamp + ".zip";
  link.href = URL.createObjectURL(
    new Blob([new Uint8Array(payload)], { type: single ? "application/pdf" : "application/zip" }),
  );
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
export function pageURL(page: RasterPage) {
  return URL.createObjectURL(new Blob([new Uint8Array(page.bytes)], { type: "image/jpeg" }));
}

// Printing in a separate document keeps an already open single-plot report,
// and any other visible dialogs, out of the browser print job.
export async function printDocuments(documents: PDFDocument[], signal: AbortSignal,
  progress?: (done: number, total: number, name: string) => void) {
  const frame = document.createElement("iframe");
  frame.title = "CytoGlint";
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1px;height:1px;border:0";
  document.body.appendChild(frame);
  const urls: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", close);
    frame.remove();
    urls.forEach((url) => URL.revokeObjectURL(url));
  };
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", close, { once: true });
    const w = frame.contentWindow!,
      doc = w.document;
    const style = doc.createElement("style");
    style.textContent = `
      @page ffPortrait {size:A4 portrait;margin:0}
      @page ffLandscape {size:A4 landscape;margin:0}
      body{margin:0}
      img{display:block;object-fit:contain;page:ffPortrait;width:209mm;height:296mm;break-after:page}
      img.landscape{page:ffLandscape;width:296mm;height:209mm}
      img:last-child{break-after:auto}
    `;
    doc.head.appendChild(style);
    doc.title = documents[0].filename;
    const total = documents.reduce((sum, d) => sum + d.pages.length, 0);
    for (const d of documents)
      for (const page of d.pages) {
        signal.throwIfAborted();
        const img = doc.createElement("img");
        if (page.width > page.height) img.className = "landscape";
        img.src = pageURL(page);
        urls.push(img.src);
        doc.body.appendChild(img);
        await img.decode();
        signal.throwIfAborted();
        progress?.(urls.length, total, d.filename);
      }
    signal.throwIfAborted();
    w.addEventListener("afterprint", close, { once: true });
    w.focus();
    w.print();
    if (frame.isConnected) timer = setTimeout(close, 120000);
  } catch (err) {
    close();
    throw err;
  }
}
