import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

// Planes1 = one gzip stream: 2048 pairs of little-endian F32 preview values,
// followed by transposed FCS byte blocks, including the original FCS header.
export interface Progress {
  received: number;
  size: number;
  preview?: Float32Array;
  parsing?: boolean;
}

export function restoreBlock(
  block: Uint8Array,
  stride: number,
  dest: Uint8Array,
) {
  if (
    !Number.isInteger(stride) ||
    stride < 8 ||
    stride > 512 ||
    stride % 4 ||
    dest.length !== block.length
  )
    throw Error("Invalid FCS block");
  let at = 0;
  for (let plane = 0; plane < stride; plane++) {
    for (let i = plane; i < dest.length; i += stride) dest[i] = block[at++];
  }
}

export async function receiveSample(
  res: Response,
  size: number,
  stride: number,
  progress: (value: Progress) => void,
  fcsDigest?: string,
) {
  const wire = res.headers.get("X-Flow-Wire");
  const packed = wire === "planes1";
  if (
    !res.body ||
    (wire && !packed) ||
    (fcsDigest !== undefined && (packed || !/^[a-f0-9]{64}$/.test(fcsDigest))) ||
    (packed && Number(res.headers.get("X-Flow-Stride")) !== stride) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 524288000 ||
    (packed &&
      (!Number.isInteger(stride) || stride < 8 || stride > 512 || stride % 4))
  )
    throw Error("Invalid sample header");
  // Only a standalone FCS response is the original source. NCF sample
  // responses are derived streams and cannot be checked against the NCF SHA.
  const hash = fcsDigest === undefined ? undefined : sha256.create();
  const bytes = new Uint8Array(size);
  const stream = packed
    ? res.body.pipeThrough(new DecompressionStream("gzip"))
    : res.body;
  const reader = stream.getReader();
  const block = new Uint8Array(packed ? stride * 16384 : 0);
  let overview: Uint8Array | undefined = packed
    ? new Uint8Array(2048 * 8)
    : undefined;
  let preview: Float32Array | undefined;
  let filled = 0,
    received = 0,
    last = -Infinity;
  const notify = () => {
    last = performance.now();
    progress({ received, size, preview });
  };
  notify();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!packed) {
        if (value.length > size - received) throw Error("Unexpected extra sample bytes");
        bytes.set(value, received);
        hash?.update(value);
        received += value.length;
      } else {
        let pos = 0;
        while (pos < value.length) {
          const dest = overview ?? block;
          const length = overview
            ? overview.length
            : Math.min(size - received, block.length);
          const count = Math.min(length - filled, value.length - pos);
          if (count <= 0) throw Error("Unexpected extra sample bytes");
          dest.set(value.subarray(pos, pos + count), filled);
          pos += count;
          filled += count;
          if (filled === length) {
            if (overview) {
              const view = new DataView(overview.buffer);
              preview = Float32Array.from({ length: 4096 }, (_, i) =>
                view.getFloat32(4 * i, true),
              );
              overview = undefined;
              notify();
            } else {
              restoreBlock(
                block.subarray(0, length),
                stride,
                bytes.subarray(received, received + length),
              );
              received += length;
            }
            filled = 0;
          }
        }
      }
      if (performance.now() - last > 150) notify();
    }
    if (overview || filled || received !== size)
      throw Error("Incomplete sample transfer");
    if (hash && bytesToHex(hash.digest()) !== fcsDigest)
      throw Error("FCS checksum mismatch");
    progress({ received, size, preview, parsing: true });
    return bytes.buffer;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
}
