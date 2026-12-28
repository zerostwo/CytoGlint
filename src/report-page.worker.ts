/// <reference lib="webworker" />

// A single page per worker. The caller owns the report and its cancellation.
const owner = self as unknown as DedicatedWorkerGlobalScope;
owner.onmessage = async ({ data: image }: MessageEvent<ImageBitmap>) => {
  try {
    const page = new OffscreenCanvas(image.width, image.height);
    const context = page.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    context.drawImage(image, 0, 0);
    image.close();
    const jpeg = await page.convertToBlob({ type: "image/jpeg", quality: 0.96 });
    owner.postMessage(jpeg);
  } catch {
    // Let the main thread encode its original canvas on unsupported platforms.
    owner.postMessage(null);
  }
};
export {};
