// A browser archive around the existing engine project. Reconstruct the exact
// signed UTF-8 document, including float spellings, without parsing it as JS.
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { deflateSync, inflateSync } from "fflate";
import { splitPresentation } from "./project-presentation.ts";

const encode = new TextEncoder();
const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const header = "FFPACK01";
const marker = "FFEND001";
const footerBytes = 4 + 32 + marker.length;
const words = 65536;
const blockLimit = words * 4;
const maxManifest = 8 * 1024 * 1024;
const maxText = 384 * 1024 * 1024; // leave room below the browser string limit
const maxFile = 2 ** 31;
const digest = (b: Uint8Array) => bytesToHex(sha256(b));
const hex = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const between = (n: number, lo: number, hi: number) => Number.isSafeInteger(n) && n >= lo && n <= hi;
function check(ok: unknown, reason = "Invalid or damaged CytoGlint package"): asserts ok {
  if (!ok) throw Error(reason);
}

export type Original = {
  kind: "FCS" | "library" | "JSON";
  sha256: string;
  bytes?: number;
  sample?: string;
  owner?: string;
};
export function validOriginal(s: Original) {
  return s && Object.keys(s).every(k=>["kind","sha256","bytes","sample","owner"].includes(k)) && ["FCS","library","JSON"].includes(s.kind) && hex(s.sha256) &&
    (s.owner === undefined || (s.kind === "library" && typeof s.owner === "string" && s.owner.length <= 256)) &&
    (s.bytes === undefined || between(s.bytes, 0, Number.MAX_SAFE_INTEGER)) &&
    (s.sample === undefined || (typeof s.sample === "string" && s.sample.length <= 256));
}
// Only references to surviving samples belong in a new history-free export.
// Older library versions may have only a project-level source fingerprint.
export function originalReferences(live: Set<string>, refs: Original[]) {
  const keep = new Map<string, Original>();
  for (const ref of refs) {
    if (!validOriginal(ref)) continue;
    if (ref.kind === "FCS" && (!ref.sample || !live.has(ref.sample))) continue;
    if (ref.owner !== undefined && !live.has(ref.owner)) continue;
    keep.set(JSON.stringify([ref.kind,ref.owner,ref.sample,ref.sha256]),ref);
  }
  return [...keep.values()];
}

// No pathname resolution, upload, file handle retention or automatic relink.
export async function fileDigest(file: Blob) {
  const hash = sha256.create();
  for (let i = 0; i < file.size; i += 4 * 1024 * 1024)
    hash.update(new Uint8Array(await file.slice(i, i + 4 * 1024 * 1024).arrayBuffer()));
  return bytesToHex(hash.digest());
}

type Block = {
  id: string; stored?: string; offset: number; size: number; raw: number; codec: "plain" | "deflate";
};
type Piece = { text: string } | { dataset: number; column: number; count: number; chunks: string[] };
// Opaque, opt-in FCS bytes. Never used as the analyzed event matrix. Kept
// contiguous for zero-conversion extraction and independent source hashing.
type Attachment = {sha256:string; offset:number; bytes:number};
type Manifest = {
  attachments?: Attachment[];
  version: 1 | 2; sequence: number; time: number; previous: number; parent: string;
  sha256: string; bytes: number; originals: Original[]; pieces: Piece[]; blocks: Block[];
};
export type RevisionIndex = { end: number; hash: string; index: Manifest };
const slice = async (file: Blob, start: number, end: number) =>
  new Uint8Array(await file.slice(start, end).arrayBuffer());

function validate(m: Manifest, start: number) {
  check(m?.version === 1 || m?.version === 2, "Unsupported CytoGlint package version");
  check(between(m.sequence, 1, 10000) && between(m.time, 0, 8640000000000000));
  check(m.sequence === 1 ? m.previous === 0 && m.parent === "" :
    between(m.previous, header.length + footerBytes, start) && hex(m.parent));
  check(between(m.bytes, 1, maxText) && hex(m.sha256));
  check(Array.isArray(m.originals) && m.originals.every(validOriginal));
  check(Array.isArray(m.blocks) && Array.isArray(m.pieces));
  const sizes = new Map<string, number>();
  let last = header.length;
  for (const b of m.blocks) {
    check(b && hex(b.id) && !sizes.has(b.id) && between(b.offset, last, start) &&
      between(b.raw, 1, blockLimit) && between(b.size, 1, b.raw) && b.offset + b.size <= start &&
      (b.codec === "plain" ? b.raw === b.size : b.codec === "deflate" && hex(b.stored)));
    sizes.set(b.id, b.raw);
    last = b.offset + b.size;
  }
  if (m.attachments !== undefined) {
    check(Array.isArray(m.attachments));
    const refs = new Set(m.originals.filter(o=>o.kind==="FCS").map(o=>o.sha256));
    const spans = m.blocks.map(b=>[b.offset,b.size]);
    for(const a of m.attachments) {
      check(a && refs.delete(a.sha256) && between(a.offset,header.length,start) &&
        between(a.bytes,58,start-a.offset) && m.originals.every(r=>r.sha256!==a.sha256 || r.bytes===undefined || r.bytes===a.bytes));
      spans.push([a.offset,a.bytes]);
    }
    spans.sort((a,b)=>a[0]-b[0]);
    for(let i=1;i<spans.length;i++)check(spans[i-1][0]+spans[i-1][1]<=spans[i][0]);
  }
  let min = 0, dataset = -1, column = -1;
  for (const p of m.pieces) {
    check(p && typeof p === "object");
    if ("text" in p) {
      check(sizes.has(p.text));
      min += sizes.get(p.text)!;
    } else {
      if (p.dataset === dataset + 1) { dataset++; column = -1; }
      check(dataset >= 0 && p.dataset === dataset && p.column === ++column &&
        between(p.count, 0, 100_000_000) && Array.isArray(p.chunks) &&
        p.chunks.length === Math.ceil(p.count / words));
      p.chunks.forEach((key, i) => check(sizes.get(key) === 4 * Math.min(words, p.count - i * words)));
      min += Math.max(0, p.count * 2 - 1);
    }
    check(min <= m.bytes);
  }
}

// A commit ends at the marker. A partially downloaded subsequent revision
// doesn't change the prefix containing its parent.
export async function inspectPack(file: Blob, end = file.size): Promise<RevisionIndex> {
  check(file.size <= maxFile && between(end, header.length + footerBytes, file.size));
  check(decode.decode(await slice(file, 0, header.length)) === header, "Unsupported CytoGlint package header");
  const footer = await slice(file, end - footerBytes, end);
  check(decode.decode(footer.subarray(36)) === marker);
  const size = new DataView(footer.buffer).getUint32(0, true);
  const start = end - footerBytes - size;
  check(start >= header.length && between(size, 1, maxManifest));
  const raw = await slice(file, start, end - footerBytes);
  const hash = digest(raw);
  check(bytesToHex(footer.subarray(4, 36)) === hash, "Project index checksum mismatch");
  const index: Manifest = JSON.parse(decode.decode(raw));
  validate(index, start);
  return { end, hash, index };
}

export async function previousRevision(file: Blob, current: RevisionIndex) {
  const m = current.index;
  if (!m.previous) return;
  const prior = await inspectPack(file, m.previous);
  check(prior.hash === m.parent && prior.index.sequence + 1 === m.sequence);
  return prior;
}

// Recovery is explicit. Never silently open an older revision or overwrite
// the original. Search backwards in bounded windows, including split markers.
export async function recoverIndex(file: Blob) {
  check(file.size <= maxFile && decode.decode(await slice(file, 0, header.length)) === header);
  let attempts = 0;
  for (let end = file.size - 1; end > header.length + footerBytes;) {
    const start = Math.max(0, end - 1024 * 1024);
    const data = await slice(file, start, end);
    for (let i = data.length - marker.length; i >= 0; i--) {
      if (data[i] !== 70 || !data.subarray(i, i + marker.length).every((v, k) => v === marker.charCodeAt(k))) continue;
      check(++attempts <= 32);
      try { return await inspectPack(file, start + i + marker.length); } catch { /* invalid footer */ }
    }
    end = start + marker.length - 1;
  }
  throw Error("No earlier CytoGlint revision found");
}

async function readBlock(file: Blob, b: Block) {
  const data = await slice(file, b.offset, b.offset + b.size);
  if (b.codec === "deflate") check(digest(data) === b.stored, "Project block checksum mismatch");
  let raw: Uint8Array;
  try {
    raw = b.codec === "plain" ? data : inflateSync(data, { out: new Uint8Array(b.raw + 1) });
  } catch (cause) {
    throw Error("Project block decompression failed at " + b.offset + " · " + String(cause));
  }
  check(raw.length === b.raw && digest(raw) === b.id, "Project block checksum mismatch");
  return raw;
}

// Coordinates refer to serialized Dataset order (original and working are
// distinct). Returns the original u32 bits, never cast through JS floats.
export async function readWords(file: Blob, rev: RevisionIndex, dataset: number, column: number,
  first: number, count: number) {
  const p = rev.index.pieces.find(p => "dataset" in p && p.dataset === dataset && p.column === column);
  check(p && "chunks" in p && between(first, 0, p.count) && between(count, 0, p.count - first));
  const blocks = new Map(rev.index.blocks.map(b => [b.id, b]));
  const out = new Uint32Array(count);
  for (let pos = first; pos < first + count;) {
    const raw = await readBlock(file, blocks.get(p.chunks[Math.floor(pos / words)])!);
    const data = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const take = Math.min(first + count - pos, raw.length / 4 - pos % words);
    for (let j = 0; j < take; j++) out[pos - first + j] = data.getUint32((pos % words + j) * 4, true);
    pos += take;
  }
  return out;
}

export function sourceSlices(file: Blob, rev: RevisionIndex) {
  return new Map((rev.index.attachments ?? []).map(a => [a.sha256, file.slice(a.offset, a.offset + a.bytes)]));
}
export async function verifyOriginal(file: Blob, sha: string) {
  check((await file.slice(0,3).text()) === "FCS" && await fileDigest(file) === sha,
    "Original FCS checksum mismatch");
  return file;
}
async function decodeRevision(file: Blob, rev: RevisionIndex, accept: (s: string) => void) {
  for (const [sha, source] of sourceSlices(file, rev)) await verifyOriginal(source, sha);
  const m = rev.index, blocks = new Map(m.blocks.map(b => [b.id, b]));
  const hash = sha256.create();
  let size = 0;
  const add = (s: string) => {
    const utf8 = encode.encode(s);
    size += utf8.length;
    check(size <= m.bytes);
    hash.update(utf8);
    accept(s);
  };
  for (const p of m.pieces) {
    if ("text" in p) add(decode.decode(await readBlock(file, blocks.get(p.text)!)));
    else for (const [i, key] of p.chunks.entries()) {
      const raw = await readBlock(file, blocks.get(key)!);
      const data = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      const chunk = new Uint32Array(raw.length / 4);
      for (let j = 0; j < chunk.length; j++) chunk[j] = data.getUint32(j * 4, true);
      add((i ? "," : "") + chunk.join(","));
    }
  }
  check(size === m.bytes && bytesToHex(hash.digest()) === m.sha256, "Project document checksum mismatch");
}

// Library-origin references may exist only in the manifest. When a project
// also carries acquisition receipts, the two independent records must agree.
function checkReceipts(text:string, originals:Original[]) {
  const bySample=new Map<string,Original>();
  for(const ref of originals) if(ref.kind==="FCS") {
    check(ref.sample && !bySample.has(ref.sample),"Ambiguous FCS source reference");
    bySample.set(ref.sample,ref);
  }
  const data=splitPresentation(text).presentation as {sourceFiles?:Original[]} | undefined;
  if(data?.sourceFiles===undefined)return;
  check(Array.isArray(data.sourceFiles),"Invalid FCS source references");
  for(const receipt of data.sourceFiles) {
    const ref=receipt?.sample && bySample.get(receipt.sample);
    check(validOriginal(receipt) && receipt.kind==="FCS" && ref && ref.sha256===receipt.sha256 &&
      (ref.bytes===undefined || receipt.bytes===undefined || ref.bytes===receipt.bytes),
      "Project and package FCS source references disagree");
  }
}

export async function restorePack(file: Blob, rev: RevisionIndex) {
  const parts: string[] = [];
  await decodeRevision(file, rev, s => parts.push(s));
  const text=parts.join("");
  checkReceipts(text,rev.index.originals);
  return text;
}

export async function buildPack(text: string, originals: Original[] = [], base?: Blob,
  files?: Map<string,Blob>) {
  check(text.length <= maxText, "Package exceeds the 384 MiB project limit. Use JSON instead.");
  checkReceipts(text,originals);
  const prior = base ? await inspectPack(base) : undefined;
  const available = new Map(prior?.index.blocks.map(b => [b.id, b]));
  const used = new Map<string, Block>(), pieces: Piece[] = [];
  const parts: BlobPart[] = [base ?? header];
  let offset = base?.size ?? header.length;
  function put(raw: Uint8Array<ArrayBuffer>) {
    const id = digest(raw);
    if (!used.has(id)) {
      const existing = available.get(id);
      if (existing) used.set(id, existing);
      else {
        const deflated = deflateSync(raw, {level: 1});
        const data = deflated.length < raw.length ? deflated : raw;
        used.set(id, { id, offset, size: data.length, raw: raw.length,
          ...(data === raw ? {codec:"plain"} : {codec:"deflate",stored:digest(data)}) });
        parts.push(data.slice());
        offset += data.length;
      }
    }
    return id;
  }
  const hash = sha256.create();
  let bytes = 0;
  function record(start: number, end: number, literal: boolean) {
    while (start < end) {
      let next = Math.min(end, start + words);
      if (next < end && /[\ud800-\udbff]/.test(text[next - 1])) next--;
      const raw = encode.encode(text.slice(start, next));
      hash.update(raw);
      bytes += raw.length;
      if (literal) pieces.push({text: put(raw)});
      start = next;
    }
  }
  // Only the compact Serde spelling is split. Every other field, including
  // unknown future metadata and the signature header, is opaque UTF-8.
  const pattern = /"column_bits":\[\[/g;
  let cursor = 0, dataset = 0;
  while (pattern.exec(text)) {
    let i = pattern.lastIndex, column = 0;
    while (true) {
      record(cursor, i, true);
      const numericStart = i;
      let count = 0;
      const chunks: string[] = [];
      while (text[i] !== "]") {
        const block = new DataView(new ArrayBuffer(blockLimit));
        let n = 0;
        while (n < words && text[i] !== "]") {
          if (count) check(text[i++] === ",");
          const start = i;
          let v = 0;
          while (text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57) {
            v = v * 10 + text.charCodeAt(i++) - 48;
          }
          check(i > start && v <= 0xffffffff && (i === start + 1 || text[start] !== "0"));
          block.setUint32(n++ * 4, v, true);
          count++;
        }
        chunks.push(put(new Uint8Array(block.buffer, 0, n * 4)));
      }
      record(numericStart, i, false);
      pieces.push({dataset, column: column++, count, chunks});
      cursor = i;
      if (text[i + 1] === "]") break;
      check(text.slice(i, i + 3) === "],[");
      i += 3;
    }
    dataset++;
    pattern.lastIndex = i + 2;
  }
  record(cursor, text.length, true);
  const attachments: Attachment[] = [];
  for (const [sha, file] of files ?? []) {
    check(originals.some(o=>o.kind==="FCS" && o.sha256===sha), "Unbound FCS source");
    const priorFile=prior?.index.attachments?.find(a=>a.sha256===sha);
    if (priorFile) attachments.push(priorFile);
    else {
      attachments.push({sha256:sha,offset,bytes:file.size});
      parts.push(file);
      offset+=file.size;
    }
  }
  const index: Manifest = {
    ...(attachments.length ? {attachments} : {}),
    // Preserve the earlier prefix verbatim, including any v1 revisions.
    // V8 must reject the new revision before decoding the project body.
    version: 2, sequence: (prior?.index.sequence ?? 0) + 1, time: Date.now(),
    previous: prior?.end ?? 0, parent: prior?.hash ?? "",
    sha256: bytesToHex(hash.digest()), bytes, originals, pieces,
    blocks: [...used.values()].sort((a, b) => a.offset - b.offset),
  };
  validate(index, offset);
  const raw = encode.encode(JSON.stringify(index));
  check(raw.length <= maxManifest && offset + raw.length + footerBytes <= maxFile,
    "Package too large. Start a new package or save JSON.");
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, raw.length, true);
  const file = new Blob([...parts, raw, size.buffer, sha256(raw).slice(), marker],
    {type: "application/octet-stream"});
  // This also verifies every reused block against the selected parent.
  const verified = await inspectPack(file);
  let at = 0;
  await decodeRevision(file, verified, part => {
    check(text.startsWith(part, at), "Failed to verify project before download");
    at += part.length;
  });
  check(at === text.length);
  return {file, sequence: index.sequence, added: file.size - (base?.size ?? 0)};
}
