// Main-thread canvas encoding may wait for an idle period for every page.
// Transfer a pixel snapshot only. Keep the source for the compatibility path.
const isJpeg = (value: unknown): value is Blob =>
  value instanceof Blob && value.type === "image/jpeg" && value.size > 0;

async function encodeSnapshot(canvas: HTMLCanvasElement, signal?: AbortSignal) {
  if (typeof Worker !== "function" || typeof createImageBitmap !== "function" ||
      typeof OffscreenCanvas !== "function" || typeof OffscreenCanvas.prototype.convertToBlob !== "function")
    return;
  const image = await createImageBitmap(canvas);
  let worker: Worker | undefined;
  try {
    signal?.throwIfAborted();
    const encoder = worker = new Worker(new URL("./report-page.worker.ts", import.meta.url), { type: "module" });
    return await new Promise<Blob | undefined>(resolve => {
      // A blocked or unavailable worker must never leave the preview pending.
      const timeout = setTimeout(fallback, 5000);
      function finish(data?: Blob) {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", fallback);
        resolve(data);
      }
      function fallback() { finish(); }
      signal?.addEventListener("abort", fallback, { once: true });
      encoder.onmessage = ({ data }) => finish(isJpeg(data) ? data : undefined);
      encoder.onmessageerror = fallback;
      encoder.onerror = event => {
        event.preventDefault();
        fallback();
      };
      try {
        encoder.postMessage(image, [image]);
      } catch {
        fallback();
      }
    });
  } finally {
    worker?.terminate();
    image.close();
  }
}

export async function encodeReportPage(canvas: HTMLCanvasElement, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  const encoded = await encodeSnapshot(canvas, signal).catch(() => undefined);
  signal?.throwIfAborted();
  if (encoded) return encoded;
  return new Promise<Blob>((resolve, reject) => {
    const stop = () => reject(signal?.reason);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      canvas.toBlob(blob => {
        signal?.removeEventListener("abort", stop);
        if (isJpeg(blob)) resolve(blob);
        else reject(new Error("JPEG encoding failed"));
      }, "image/jpeg", 0.96);
    } catch (error) {
      signal?.removeEventListener("abort", stop);
      reject(error);
    }
  });
}
