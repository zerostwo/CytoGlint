// Single-frame plot and heat-map exports. Only PNG preserves transparency.
export const imageFormats = ["png", "jpeg", "bmp", "gif", "tiff", "emf"] as const;
export type ImageFormat = (typeof imageFormats)[number];
export function imageExtension(format: ImageFormat): string {
  return format === "jpeg" ? "jpg" : format === "tiff" ? "tif" : format;
}

// Preserve the physical size of the CSS frame on paper at 600 dots per inch.
export const printTiffDpi = 600;
export const printTiffScale = printTiffDpi / 96;
type Size = { width: number; height: number };
export function printTiffSize({ width, height }: Size): Size | undefined {
  // renderPlot limits a canvas to 6000 px on its longer side. Never label a
  // downsampled image as if it had been painted at the requested resolution.
  if (!(width > 0 && height > 0 && Math.max(width, height) * printTiffScale <= 6000)) return;
  const w = Math.round(width * printTiffScale), h = Math.round(height * printTiffScale);
  if (w && h) return { width: w, height: h };
}

function dimensions(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    // Keep the RGBA readback within a signed 32-bit buffer length.
    width * height > 0x1fffffff
  )
    throw new Error("Invalid image dimensions");
}

function dwords(view: DataView, offset: number, values: number[]) {
  values.forEach((v, i) => view.setUint32(offset + i * 4, v, true));
}

function white(channel: number, alpha: number) {
  return alpha === 255 ? channel : 255 - Math.round(((255 - channel) * alpha) / 255);
}

// BITMAPINFOHEADER and 24-bit BGR pixels, bottom scanline first. Both BMP
// files and the EMF raster record use this exact DIB, including row padding.
export function bmp24(width: number, height: number, data: Uint8ClampedArray) {
  dimensions(width, height);
  if (data.length !== width * height * 4) throw new Error("Invalid image");
  const stride = Math.ceil((width * 3) / 4) * 4;
  const bytes = new Uint8Array(54 + stride * height);
  const header = new DataView(bytes.buffer);
  header.setUint16(0, 0x4d42, true);
  dwords(header, 2, [bytes.length, 0, 54, 40, width, height]);
  header.setUint16(26, 1, true);
  header.setUint16(28, 24, true);
  header.setUint32(34, stride * height, true);
  for (let y = 0; y < height; y++) {
    let src = (height - 1 - y) * width * 4,
      dst = 54 + y * stride;
    for (let x = 0; x < width; x++, src += 4) {
      const a = data[src + 3];
      bytes[dst++] = white(data[src + 2], a);
      bytes[dst++] = white(data[src + 1], a);
      bytes[dst++] = white(data[src], a);
    }
  }
  return bytes;
}

// MS-EMF 2.3.4 and 2.3.1.7. The EMF contains one raster image.
// Reference device 960 px / 254 mm = 96 dpi.
function emf(w: number, h: number, data: Uint8ClampedArray) {
  const dib = bmp24(w, h, data).subarray(14);
  const recordSize = 80 + dib.length;
  const head = new DataView(new ArrayBuffer(88 + 80));
  const bounds = [0, 0, w - 1, h - 1];
  dwords(head, 0, [
    1,
    88,
    ...bounds,
    0,
    0,
    Math.round((w * 2540) / 96),
    Math.round((h * 2540) / 96),
    0x464d4520,
    0x10000,
    88 + recordSize + 20,
    3,
    1,
    0,
    0,
    0,
    960,
    960,
    254,
    254,
  ]);
  // EMR_STRETCHDIBITS offsets are relative to this record, not the file.
  dwords(head, 88, [
    81,
    recordSize,
    ...bounds,
    0,
    0,
    0,
    0,
    w,
    h,
    80,
    40,
    120,
    dib.length - 40,
    0,
    0x00cc0020,
    w,
    h,
  ]); // DIB_RGB_COLORS, SRCCOPY
  const eof = new DataView(new ArrayBuffer(20));
  dwords(eof, 0, [14, 20, 0, 16, 20]);
  return new Blob([head, dib, eof], { type: "image/emf" });
}

// Baseline little-endian TIFF, one chunky uncompressed RGB strip.
function tiff(w: number, h: number, data: Uint8ClampedArray, dpi: number) {
  const count = 13,
    bits = 8 + 2 + count * 12 + 4,
    resolution = bits + 6,
    start = resolution + 8;
  const pixels = new Uint8Array(start + w * h * 3);
  const header = new DataView(pixels.buffer);
  dwords(header, 0, [0x002a4949, 8]);
  header.setUint16(8, count, true);
  let cursor = 10;
  function tag(id: number, type: number, value: number, n = 1) {
    header.setUint16(cursor, id, true);
    header.setUint16(cursor + 2, type, true);
    dwords(header, cursor + 4, [n, value]);
    cursor += 12;
  }
  tag(256, 4, w);
  tag(257, 4, h);
  tag(258, 3, bits, 3);
  tag(259, 3, 1);
  tag(262, 3, 2);
  tag(273, 4, start);
  tag(277, 3, 3);
  tag(278, 4, h);
  tag(279, 4, w * h * 3);
  tag(282, 5, resolution);
  tag(283, 5, resolution);
  tag(284, 3, 1);
  tag(296, 3, 2);
  pixels.set([8, 0, 8, 0, 8, 0], bits);
  dwords(header, resolution, [dpi, 1]);
  for (let i = 0, j = start; i < data.length; i += 4) {
    for (let k = 0; k < 3; k++) pixels[j++] = white(data[i + k], data[i + 3]);
  }
  return new Blob([pixels], { type: "image/tiff" });
}

type Bin = { index: number; rgb: number[]; n: number };
function colorBox(bins: Bin[]) {
  const low = [255, 255, 255],
    high = [0, 0, 0];
  let weight = 0;
  for (const bin of bins) {
    weight += Math.sqrt(bin.n);
    for (let k = 0; k < 3; k++) {
      low[k] = Math.min(low[k], bin.rgb[k]);
      high[k] = Math.max(high[k], bin.rgb[k]);
    }
  }
  const span = high.map((v, k) => v - low[k]);
  const range = Math.max(...span);
  return { bins, weight, axis: span.indexOf(range), score: range * Math.sqrt(weight) };
}

// Median cut over a bounded 5-bit histogram. Square-root weights keep thin
// colored lines from being dominated by white space. No dither on text.
function quantize(data: Uint8ClampedArray, indices: Uint8Array) {
  const key = (i: number) => ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
  const histogram: Bin[] = new Array(32768);
  for (let i = 0; i < data.length; i += 4) {
    const index = key(i);
    const bin = (histogram[index] ??= { index, rgb: [0, 0, 0], n: 0 });
    bin.n++;
    for (let k = 0; k < 3; k++) bin.rgb[k] += data[i + k];
  }
  const bins = histogram.filter(Boolean);
  for (const bin of bins) for (let k = 0; k < 3; k++) bin.rgb[k] /= bin.n;
  const boxes = [colorBox(bins)];
  while (boxes.length < 256) {
    let index = 0;
    for (let i = 1; i < boxes.length; i++) if (boxes[i].score > boxes[index].score) index = i;
    const { bins, axis, weight, score } = boxes[index];
    if (!score) break;
    bins.sort((a, b) => a.rgb[axis] - b.rgb[axis]);
    let split = 0,
      left = 0;
    while (split < bins.length - 1 && left < weight / 2) left += Math.sqrt(bins[split++].n);
    boxes[index] = colorBox(bins.slice(0, split));
    boxes.push(colorBox(bins.slice(split)));
  }
  const lookup = new Uint8Array(32768);
  const colors = boxes.map(({ bins }, index) => {
    let n = 0;
    const sum = [0, 0, 0];
    for (const bin of bins) {
      lookup[bin.index] = index;
      n += bin.n;
      for (let k = 0; k < 3; k++) sum[k] += bin.rgb[k] * bin.n;
    }
    return sum.map((x) => Math.round(x / n));
  });
  for (let i = 0; i < indices.length; i++) indices[i] = lookup[key(i * 4)];
  return colors;
}

function palette(data: Uint8ClampedArray, indices: Uint8Array) {
  // getImageData gives a private copy. Preserve every RGB value when possible.
  const exact = new Map<number, number>();
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a !== 255) for (let k = 0; k < 3; k++) data[i + k] = white(data[i + k], a);
    if (exact.size > 256) continue;
    const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    if (!exact.has(key)) exact.set(key, exact.size);
    indices[i / 4] = exact.get(key)!;
  }
  return exact.size > 256
    ? quantize(data, indices)
    : Array.from(exact.keys(), (v) => [v >> 16, (v >> 8) & 255, v & 255]);
}

// GIF LZW, little-endian bit packing, maximum 12-bit dictionary. Each
// 256-byte block in a page holds a length byte and up to 255 payload bytes.
function gifData(indices: Uint8Array, minimum: number) {
  const clear = 1 << minimum,
    end = clear + 1;
  const table = new Map<number, number>();
  let bits = minimum + 1,
    next = end + 1,
    buffer = 0,
    pending = 0;
  const chunks: BlobPart[] = [];
  let page = new Uint8Array(65536),
    pos = 0;
  const byte = (v: number) => {
    if (pos === page.length) {
      chunks.push(page);
      page = new Uint8Array(65536);
      pos = 0;
    }
    if (!(pos % 256)) pos++;
    page[pos & ~255]++;
    page[pos++] = v;
  };
  const write = (v: number) => {
    buffer |= v << pending;
    pending += bits;
    while (pending >= 8) {
      byte(buffer & 255);
      buffer >>>= 8;
      pending -= 8;
    }
  };
  const literal = (code: number) => {
    write(code);
    // A decoder adds the previous phrase only after it reads this code.
    if (next === 1 << bits && bits < 12) bits++;
  };
  write(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const key = (prefix << 8) | indices[i],
      found = table.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    literal(prefix);
    if (next < 4096) table.set(key, next++);
    else {
      write(clear);
      table.clear();
      bits = minimum + 1;
      next = end + 1;
    }
    prefix = indices[i];
  }
  literal(prefix);
  write(end);
  if (pending) byte(buffer);
  chunks.push(page.subarray(0, pos), new Uint8Array([0, 0x3b]));
  return chunks;
}

function gif(w: number, h: number, data: Uint8ClampedArray) {
  const indices = new Uint8Array(w * h);
  const colors = palette(data, indices);
  const bits = Math.max(1, Math.ceil(Math.log2(colors.length)));
  const descriptor = 13 + 3 * (1 << bits);
  const header = new Uint8Array(descriptor + 11);
  const view = new DataView(header.buffer);
  header.set([71, 73, 70, 56, 57, 97]); // GIF89a
  for (const offset of [6, descriptor + 5]) {
    view.setUint16(offset, w, true);
    view.setUint16(offset + 2, h, true);
  }
  header[10] = 0xf0 | (bits - 1);
  colors.forEach((c, i) => header.set(c, 13 + i * 3));
  header[descriptor] = 0x2c;
  const minimum = Math.max(2, bits);
  header[descriptor + 10] = minimum;
  return new Blob([header, ...gifData(indices, minimum)], { type: "image/gif" });
}

export async function encodeImage(
  canvas: HTMLCanvasElement,
  format: ImageFormat,
  printPixels?: Size,
): Promise<Blob> {
  const { width, height } = canvas;
  dimensions(width, height);
  if (!imageFormats.includes(format)) throw new Error("Unsupported image format");
  if (printPixels && (format !== "tiff" || width !== printPixels.width || height !== printPixels.height))
    throw new Error("Unexpected 600 dpi TIFF dimensions");
  if (format === "gif" && (width > 65535 || height > 65535))
    throw new Error("GIF dimensions exceed 65535 pixels");
  if (format === "png" || format === "jpeg") {
    let source = canvas;
    // JPEG cannot preserve alpha. Match the white paper used by the DIBs.
    if (format === "jpeg") {
      source = canvas.ownerDocument.createElement("canvas");
      source.width = width;
      source.height = height;
      const ctx = source.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(canvas, 0, 0);
    }
    const mime = "image/" + format;
    return new Promise<Blob>((resolve, reject) =>
      source.toBlob(
        (blob) => {
          if (blob?.type === mime && blob.size) resolve(blob);
          else reject(new Error("Image encoding failed"));
        },
        mime,
        // At full quality Chromium keeps 4:4:4 chroma for fine colored lines.
        1,
      ),
    );
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  const data = ctx.getImageData(0, 0, width, height).data;
  if (data.length !== width * height * 4) throw new Error("Invalid image");
  if (format === "bmp") return new Blob([bmp24(width, height, data)], { type: "image/bmp" });
  if (format === "emf") return emf(width, height, data);
  if (format === "tiff") return tiff(width, height, data, printPixels ? printTiffDpi : 96);
  return gif(width, height, data);
}
