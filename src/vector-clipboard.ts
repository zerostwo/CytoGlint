// Chromium treats "web image/emf" as a web custom format. An Office app
// may only see the standard representations. Never label this as native EMF.
function emfClipboardType() {
  if (typeof ClipboardItem.supports !== "function") return;
  for (const type of ["image/emf", "web image/emf"]) {
    try {
      if (ClipboardItem.supports(type)) return type;
    } catch {
      // Some browsers throw on unfamiliar MIME types.
    }
  }
}

export function clipboardFormatError(error: unknown) {
  return error instanceof TypeError ||
    error instanceof DOMException && ["DataError", "NotSupportedError"].includes(error.name);
}

export function supportsSvgClipboard() {
  try {
    return typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write &&
      ClipboardItem.supports?.("image/svg+xml") === true;
  } catch {
    return false;
  }
}

export async function copyVector(
  svg: Blob, png: Promise<Blob>, zh: boolean, makeEMF: () => Blob, current?: () => boolean,
) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return;
  const supported = emfClipboardType();
  const useSVG = typeof ClipboardItem.supports !== "function" || ClipboardItem.supports(svg.type);
  if (!useSVG && supported !== "image/emf") return;
  // Capture all representations from the same render before the first await.
  const standard = { ...(useSVG ? { [svg.type]: svg } : {}), "image/png": png };
  if (supported) {
    let emf: Blob | undefined;
    try {
      emf = makeEMF();
    } catch {
      // EMF has stricter drawing and file size limits than SVG.
    }
    if (emf) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ ...standard, [supported]: emf })]);
        if (supported === "web image/emf")
          return zh ? "已复制 SVG 和 PNG，另含网页 EMF" : "SVG and PNG copied. Web EMF included.";
        return zh ? "已复制 EMF 和 PNG" : "EMF and PNG copied.";
      } catch (error) {
        // Retry once without the optional format on a format rejection.
        // Do not retry a denied, cancelled or superseded clipboard write.
        if (!clipboardFormatError(error) || (current && !current())) throw error;
      }
    }
  }
  if (!useSVG) return;
  await navigator.clipboard.write([new ClipboardItem(standard)]);
  return zh ? "已复制 SVG 和 PNG" : "SVG and PNG copied.";
}
