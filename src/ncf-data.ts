// Bounded reads of a pre-indexed, immutable NCF. No entire-file ArrayBuffer.
export interface Snapshot {
  library?: {key: string; sd: string; compute: boolean; revision?:string; onDemand?:boolean; canCombine?:boolean; allowBrowser?:boolean};
  size: number;
  sha: string;
  name: string;
  samples: Acquisition[];
}
interface SourceAxis {
  name: string;
  range: number[];
  transform: { type: string };
}
export interface Acquisition {
  displayName?: string;
  nameRevision?: number;
  version: string;
  id: string;
  name: string;
  well: string;
  group: string;
  groupId?: string;
  sc: string;
  events: number;
  filtered: number;
  time: string;
  channels: string[];
  detectorGains?: (number | null)[];
  labels: (string | null)[];
  compensation: { channels: number[]; matrix: number[][] };
  gates: {
    id: number;
    name: string;
    plotId: number;
    parentId: number | null;
    stat: { inGate: number; expired: boolean; calculating?: boolean; total?: number; filteredInGate: number };
    ink?: string;
  }[];
  plots: {
    name: string;
    plotId: number;
    gateName: string;
    gateId?: number;
    inGate: number;
    plotType: number;
    x: SourceAxis;
    y: SourceAxis;
    savedStats: Record<string, number | null>;
  }[];
  blocks: [number, number, number, number[]][];
  digest: string;
  corrected: number[];
  header: string;
  spec: { plate?: string; gates: { id: string; polygon_rule?: "ncf_grid_v1" }[] };
}
declare global {
  interface Window {
    __ncf?: Snapshot;
  }
}
function base64(s: string) {
  const impl = Uint8Array as unknown as {
    fromBase64?: (s: string) => Uint8Array<ArrayBuffer>;
  };
  if (impl.fromBase64) return impl.fromBase64(s);
  const raw = atob(s),
    bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
async function embedded(
  s: string,
  data: Uint8Array,
  n: number,
  channels: number,
) {
  const packed = base64(s);
  const planes = new Uint8Array(
    await new Response(
      new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip")),
    ).arrayBuffer(),
  );
  if (planes.length !== data.length)
    throw Error("Invalid embedded event payload");
  const size = n * channels;
  for (let c = 0; c < channels; c++) {
    for (let k = 0; k < n; k++) {
      const from = c * n + k,
        to = (k * channels + c) * 4;
      data[to] = planes[from];
      data[to + 1] = planes[from + size];
      data[to + 2] = planes[from + 2 * size];
      data[to + 3] = planes[from + 3 * size];
    }
  }
}
async function fromLocal(file: File, t: Acquisition, data: Uint8Array) {
  const pieces: { start: number; to: number; length: number }[] = [];
  let offset = 0;
  for (const [start, local, size, pages] of t.blocks) {
    pieces.push({ start, to: offset, length: local });
    let used = local;
    for (const page of pages) {
      const length = Math.min(16380, size - used);
      pieces.push({ start: (page - 1) * 16384 + 4, to: offset + used, length });
      used += length;
    }
    if (used !== size) throw Error("Incomplete NCF page chain");
    offset += size;
  }
  if (offset !== data.length) throw Error("NCF event count mismatch");
  pieces.sort((a, b) => a.start - b.start);
  const columns = new Uint8Array(offset);
  // Coalesce adjacent pages. This remains bounded even for fragmented SQLite files.
  for (let i = 0; i < pieces.length;) {
    const first = pieces[i];
    let end = first.start + first.length,
      j = i + 1;
    while (
      j < pieces.length &&
      pieces[j].start - end < 98304 &&
      pieces[j].start - first.start < 8 * 1024 * 1024
    ) {
      end = pieces[j].start + pieces[j].length;
      j++;
    }
    const region = new Uint8Array(
      await file.slice(first.start, end).arrayBuffer(),
    );
    for (; i < j; i++) {
      const p = pieces[i],
        pos = p.start - first.start;
      columns.set(region.subarray(pos, pos + p.length), p.to);
    }
  }
  const floats = new Float32Array(columns.buffer);
  let base = 0;
  const channels = t.channels.length;
  const rows = new Float32Array(t.events * channels);
  for (const [, , size] of t.blocks) {
    const n = size / 4 / channels;
    for (let c = 0; c < channels; c++) {
      const time = t.channels[c].toLowerCase() === "time",
        flag = t.corrected.includes(c);
      for (let i = 0; i < n; i++) {
        const x = floats[base + c * n + i];
        rows[base + i * channels + c] = time
          ? x * 5
          : flag && x > 20000000
            ? x - 20000000
            : x;
      }
    }
    base += size / 4;
  }
  data.set(new Uint8Array(rows.buffer));
}
export async function reviewBytes(
  t: Acquisition,
  file?: File,
  packed?: string,
) {
  const header = base64(t.header);
  const bytes = new Uint8Array(
    header.length + t.events * t.channels.length * 4,
  );
  bytes.set(header);
  const body = bytes.subarray(header.length);
  if (packed && t.id === "1")
    await embedded(packed, body, t.events, t.channels.length);
  else if (file) await fromLocal(file, t, body);
  else throw Error("Select the original NCF to open this well");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
  if (hex !== t.digest)
    throw Error(
      "The selected acquisition differs from the indexed NCF. No sample was changed.",
    );
  return bytes;
}
