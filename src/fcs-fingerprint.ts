import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

// Web Crypto takes a snapshot of the input. Bound that extra copy and keep
// the incremental path for large downloads and insecure browser contexts.
export function canDigestFcs(size: number) {
  return size <= 64 * 1024 * 1024 && !!globalThis.crypto?.subtle;
}

export async function fcsSha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (canDigestFcs(bytes.length)) {
    try {
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      return bytesToHex(new Uint8Array(hash));
    } catch {
      // A browser may expose SubtleCrypto but reject the operation.
    }
  }
  return bytesToHex(sha256(bytes));
}
