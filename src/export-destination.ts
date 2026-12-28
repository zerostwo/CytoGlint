import { filePickers } from "./gate-file-output.ts";

export type ExportRecord = { path: string; bytes: number; digest: string; type: string };
export type WriteOutput = (blob: Blob) => Promise<void>;
export type GenerateOutput = (write: WriteOutput) => Promise<void>;
export type FolderIssue = "permission" | "invalid" | "save" | "collision" | "verify" | "cancelled";
export class FolderError extends Error {
  code: FolderIssue;
  constructor(code: FolderIssue) {
    super(code);
    this.code = code;
  }
}

export function folderIssue(error: unknown): FolderIssue {
  if (error instanceof FolderError) return error.code;
  if (error instanceof DOMException && ["NotAllowedError", "SecurityError"].includes(error.name)) return "permission";
  return "save";
}

export function chooseOutputFolder(target: "plots" | "reports") {
  const picker = filePickers().showDirectoryPicker;
  if (!picker) throw new FolderError("permission");
  return picker.call(window, { id: "flowforge-" + target, mode: "readwrite" });
}

const key = (name: string) => name.normalize("NFKC").toUpperCase();
const device = /^(?:AUX|CON|PRN|NUL|COM\d|LPT\d|CONIN\$|CONOUT\$|CLOCK\$) *(?:\.|$)/;
const bytes = new TextEncoder();
function check(path: string) {
  if (!/\.(png|jpe?g|tiff?|gif|bmp|svg|emf|pdf|pptx)$/i.test(path) ||
      path.split("/").some(part => !part || bytes.encode(part).length > 255 ||
      /^[. ]|[. ]$|[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(key(part)) ||
      device.test(key(part))))
    throw new FolderError("invalid");
}

async function fingerprint(blob: Blob) {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
}

// Only resolve recorded paths. A chosen folder may contain unrelated files.
export async function readOutput(folder: FileSystemDirectoryHandle, record: ExportRecord) {
  try {
    check(record.path);
    const parts = record.path.split("/");
    const leaf = parts.pop()!;
    for (const part of parts) folder = await folder.getDirectoryHandle(part);
    const file = await (await folder.getFileHandle(leaf)).getFile();
    if (file.size !== record.bytes) return { status: "changed" } as const;
    const snapshot = new Blob([await file.arrayBuffer()], { type: record.type });
    if (await fingerprint(snapshot) !== record.digest) return { status: "changed" } as const;
    return { status: "ok", blob: snapshot } as const;
  } catch (error) {
    return { status: error instanceof DOMException && error.name === "NotFoundError" ? "missing" : "unavailable" } as const;
  }
}

async function reserve(folder: FileSystemDirectoryHandle, path: string, planned: Set<string>, signal: AbortSignal) {
  const parts = path.split("/");
  const leaf = parts.pop()!;
  for (const dir of parts) {
    signal.throwIfAborted();
    folder = await folder.getDirectoryHandle(dir, { create: true });
  }
  const dot = leaf.lastIndexOf(".");
  const prefix = path.slice(0, -leaf.length);
  for (let n = 1; n <= 10000; n++) {
    signal.throwIfAborted();
    const name = n === 1 ? leaf : leaf.slice(0, dot) + "_" + n + leaf.slice(dot);
    if (bytes.encode(name).length > 255) break;
    if (n > 1 && planned.has(key(prefix + name))) continue;
    try {
      await folder.getFileHandle(name);
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      if (error.name === "TypeMismatchError") continue;
      if (error.name !== "NotFoundError") throw error;
      signal.throwIfAborted();
      const file = await folder.getFileHandle(name, { create: true });
      if (!(await file.getFile()).size) return { file, path: prefix + file.name };
    }
  }
  throw new FolderError("collision");
}

// Serialize one output at a time, avoiding a complete ZIP in memory. On a
// cancelled or failed batch the caller retains only verified, closed files.
export async function saveOutputs(
  folder: FileSystemDirectoryHandle, names: string[], signal: AbortSignal,
  generate: GenerateOutput, saved: ExportRecord[], pending?: (path?: string) => void,
) {
  signal.throwIfAborted();
  const paths = names.slice();
  const planned = new Set(paths.map(key));
  if (!paths.length || paths.length !== planned.size || saved.length) throw new FolderError("invalid");
  for (const path of paths) {
    check(path);
    const parts = path.split("/");
    while (parts.length > 1) {
      parts.pop();
      if (planned.has(key(parts.join("/")))) throw new FolderError("invalid");
    }
  }
  await generate(async blob => {
    signal.throwIfAborted();
    if (!blob.size || saved.length >= paths.length) throw new FolderError("invalid");
    const digest = await fingerprint(blob);
    const {file, path} = await reserve(folder, paths[saved.length], planned, signal);
    pending?.(path);
    const record = { path, bytes: blob.size, type: blob.type, digest };
    signal.throwIfAborted();
    const stream = await file.createWritable({mode:"exclusive"} as FileSystemCreateWritableOptions);
    try {
      // A competing writer may have won between creation and the lock.
      if ((await file.getFile()).size) throw new FolderError("collision");
      signal.throwIfAborted();
      await stream.write(blob);
      signal.throwIfAborted();
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
    if ((await readOutput(folder, record)).status !== "ok") throw new FolderError("verify");
    saved.push(record);
    pending?.();
  });
  signal.throwIfAborted();
  if (saved.length !== paths.length) throw new FolderError("invalid");
}
