import { Zip, ZipPassThrough } from "fflate";
import { safePart } from "./event-export.ts";
import { filePickers } from "./gate-file-output.ts";

export type LisFile = { path: string; blob: Blob };
type Code = "cancelled" | "invalid" | "limit" | "permission" | "collision" | "write" | "zip";

export class LisSaveError extends Error {
  code: Code;
  written: string[];
  path?: string;
  constructor(code: Code, written: string[] = [], path?: string, cause?: unknown) {
    super(code, { cause });
    this.name = "LisSaveError";
    this.code = code;
    this.written = [...written];
    this.path = path;
  }
}

const results = "LIS Results";
const plots = "LIS Plots";
const picture = /\.(png|jpe?g|bmp|gif|tiff?)$/i;
const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s).length;
const key = (s: string) => s.normalize("NFKC").toUpperCase();
const device = /^(?:AUX|CON|PRN|NUL|COM\d|LPT\d|CONIN\$|CONOUT\$|CLOCK\$) *(?:\.|$)/;

function segment(text: string) {
  const name = safePart(text.replace(/[\uFF0F\uFF3C\ud800-\udfff]/gu, "_"), 180);
  return device.test(key(name)) ? "_" + name : name;
}
function numbered(name: string, n: number) {
  const i = name.lastIndexOf(".");
  return n === 1 ? name : name.slice(0, i) + "_" + n + name.slice(i);
}

// Validate the complete selection before the first directory is created.
// Take a private snapshot so a later UI change cannot redirect a pending write.
function checked(files: LisFile[]) {
  const used = new Set<string>(),
    dirs = new Set<string>();
  if (!files.length) throw new LisSaveError("invalid");
  const copy = files.map(({ path, blob }, i) => {
    const parts = path.split("/");
    const leaf = parts.at(-1)!;
    const valid =
      i === 0
        ? parts.length === 2 && parts[0] === results && leaf.endsWith(".csv")
        : parts.length >= 2 && parts[0] === plots && picture.test(leaf);
    if (
      !valid ||
      bytes(path) > 255 ||
      !(blob instanceof Blob) ||
      !blob.size ||
      parts.some(
        (p) =>
          !p ||
          /^[. ]|[. ]$|[\x00-\x1f\x7f<>:"\\|?*\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(p) ||
          device.test(key(p)) ||
          /[\\/]/.test(key(p)),
      )
    ) {
      throw new LisSaveError("invalid", [], path);
    }
    if (used.has(key(path))) throw new LisSaveError("collision", [], path);
    used.add(key(path));
    let prefix = "";
    for (const dir of parts.slice(0, -1)) {
      prefix = prefix ? prefix + "/" + dir : dir;
      dirs.add(key(prefix));
    }
    return { path, blob };
  });
  for (const dir of dirs) if (used.has(dir)) throw new LisSaveError("collision", [], dir);
  return copy;
}

export function lisFilename(experiment: string): string {
  const stem = typeof experiment === "string" ? experiment.trim().replace(/\.csv$/i, "") : "";
  return segment(stem || "CytoGlint") + ".csv";
}

export function lisFiles(experiment: string, csv: string, images: { name: string; blob: Blob }[]): LisFile[] {
  if (!csv.trim()) throw new LisSaveError("invalid");
  const files = [
    {
      path: results + "/" + lisFilename(experiment),
      blob: new Blob(["\uFEFF", csv.replace(/^\uFEFF+/, "")], { type: "text/csv;charset=utf-8" }),
    },
  ];
  const used = new Set<string>(),
    next = new Map<string, number>();
  for (const { name, blob } of images) {
    const parts = name.split("/");
    if (
      !picture.test(name) ||
      /[\\\0]|^[a-z]:/i.test(name) ||
      parts.some((s) => !s.trim() || /^\.\.?$/.test(s.trim()))
    )
      throw new LisSaveError("invalid");
    const leaf = parts.pop()!;
    const dot = leaf.lastIndexOf(".");
    const file = segment(leaf.slice(0, dot)) + leaf.slice(dot);
    // Keep the innermost sample folder when a deep hierarchy exceeds the
    // portable path budget. Reserve space for collision suffixes on disk.
    let tail = "/" + file;
    for (const dir of parts.reverse()) {
      const candidate = "/" + segment(dir) + tail;
      if (bytes(plots + candidate) > 236) break;
      tail = candidate;
    }
    const stem = plots + tail;
    let n = next.get(key(stem)) ?? 1;
    while (used.has(key(numbered(stem, n)))) n++;
    const path = numbered(stem, n);
    used.add(key(path));
    next.set(key(stem), n + 1);
    files.push({ path, blob });
  }
  return checked(files);
}

function active(signal: AbortSignal) {
  if (signal.aborted) throw new LisSaveError("cancelled");
}

export async function lisZip(files: LisFile[], signal: AbortSignal): Promise<Blob> {
  active(signal);
  if (files.length >= 65535) throw new LisSaveError("limit");
  const list = checked(files);
  // Stored ZIP32 entries have a local header, descriptor and central header.
  const size = list.reduce((sum, f) => sum + f.blob.size + 92 + bytes(f.path) * 2, 22);
  if (size >= 0xffffffff) throw new LisSaveError("limit");
  const parts: Blob[] = [];
  let complete = false;
  const archive = new Zip((error, chunk, final) => {
    if (error) throw error;
    const data =
      chunk.buffer instanceof ArrayBuffer && chunk.byteLength === chunk.buffer.byteLength
        ? chunk.buffer
        : chunk.slice().buffer;
    parts.push(new Blob([data]));
    complete = final;
  });
  let path: string | undefined;
  try {
    let last = performance.now();
    const step = 1024 * 1024;
    for (const file of list) {
      path = file.path;
      const entry = new ZipPassThrough(path);
      archive.add(entry);
      for (let offset = 0; offset < file.blob.size; offset += step) {
        if (performance.now() - last > 24) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          last = performance.now();
        }
        active(signal);
        const data = await file.blob.slice(offset, offset + step).arrayBuffer();
        active(signal);
        entry.push(new Uint8Array(data), offset + step >= file.blob.size);
      }
    }
    archive.end();
    const result = new Blob(parts, { type: "application/zip" });
    if (!complete || result.size !== size) throw new LisSaveError("zip");
    return result;
  } catch (error) {
    archive.terminate();
    throw new LisSaveError(signal.aborted ? "cancelled" : "zip", [], path, error);
  }
}

// Keep the picker in this document's memory only. The caller must supply a
// destination explicitly on every write, including reuse of a previous choice.
let previous: FileSystemDirectoryHandle | undefined;

export function lisFolderSupported() {
  return typeof window !== "undefined" && typeof filePickers().showDirectoryPicker === "function";
}

export function lisRememberedFolder() {
  return previous;
}

export async function pickLisFolder(): Promise<FileSystemDirectoryHandle> {
  if (!lisFolderSupported()) throw new LisSaveError("permission");
  try {
    previous = await filePickers().showDirectoryPicker!({
      id: "flowforge-lis",
      mode: "readwrite",
      startIn: previous,
    });
    return previous;
  } catch (error) {
    if (problem(error) === "permission") throw new LisSaveError("permission", [], undefined, error);
    throw error;
  }
}

function problem(error: unknown): Code {
  if (error instanceof LisSaveError) return error.code;
  if (error instanceof DOMException) {
    if (error.name === "AbortError") return "cancelled";
    if (["NotAllowedError", "SecurityError"].includes(error.name)) return "permission";
    if (["TypeMismatchError", "NoModificationAllowedError"].includes(error.name)) return "collision";
  }
  return "write";
}

async function reserve(
  folder: FileSystemDirectoryHandle,
  path: string,
  planned: Set<string>,
  signal: AbortSignal,
) {
  const parts = path.split("/");
  const leaf = parts.pop()!;
  for (const part of parts) {
    active(signal);
    folder = await folder.getDirectoryHandle(part, { create: true });
  }
  const prefix = parts.join("/") + "/";
  for (let n = 1; n <= 10000; n++) {
    active(signal);
    const candidate = numbered(leaf, n);
    if (n > 1 && planned.has(key(prefix + candidate))) continue;
    if (bytes(prefix + candidate) > 255) break;
    try {
      await folder.getFileHandle(candidate);
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      if (error.name === "TypeMismatchError") continue;
      if (error.name !== "NotFoundError") throw error;
      active(signal);
      const file = await folder.getFileHandle(candidate, { create: true });
      if ((await file.getFile()).size === 0) return { file, path: prefix + file.name };
    }
  }
  throw new LisSaveError("collision");
}

export async function saveLisFolder(
  folder: FileSystemDirectoryHandle,
  files: LisFile[],
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
): Promise<string[]> {
  active(signal);
  const list = checked(files);
  const planned = new Set(list.map((f) => key(f.path)));
  const written: string[] = [];
  let path: string | undefined;
  try {
    // A watcher may consume the CSV immediately. Publish it only after all
    // requested report images have closed successfully.
    for (const item of [...list.slice(1), list[0]]) {
      path = item.path;
      const dest = await reserve(folder, path, planned, signal);
      path = dest.path;
      active(signal);
      const stream = await dest.file.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions);
      try {
        // A second writer can win between the existence check and creation.
        if ((await dest.file.getFile()).size) throw new LisSaveError("collision");
        active(signal);
        await stream.write(item.blob);
        active(signal);
        await stream.close();
      } catch (error) {
        await stream.abort().catch(() => {});
        throw error;
      }
      written.push(path);
      progress(written.length, list.length);
    }
    return written;
  } catch (error) {
    throw new LisSaveError(signal.aborted ? "cancelled" : problem(error), written, path, error);
  }
}
