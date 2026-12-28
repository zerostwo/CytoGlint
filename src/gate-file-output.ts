import type { GateFile } from "./gate-archive.ts";

// The native dialogs remember their last location per origin and picker id.
// Other browsers retain the standard download path and ZIP option.
type Pickers = {
  showSaveFilePicker?: (options: {
    id: string;
    startIn?: FileSystemDirectoryHandle;
    suggestedName: string;
    types: { description: string; accept: Record<string,string[]> }[];
    excludeAcceptAllOption: boolean;
  }) => Promise<FileSystemFileHandle>;
  showDirectoryPicker?: (options: { id: string; mode: "readwrite"; startIn?: FileSystemDirectoryHandle }) => Promise<FileSystemDirectoryHandle>;
};
export function filePickers(): Pickers {
  return window as Window & Pickers;
}

export function downloadGatingFile(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  try { link.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(link.href), 60000); }
}

async function writeGatingFile(file: FileSystemFileHandle, xml: string) {
  const sink = await file.createWritable();
  try {
    await sink.write(xml);
    await sink.close();
  } catch (error) {
    await sink.abort().catch(() => {});
    throw error;
  }
}

// Used only to seed the next native picker in this tab. The export dialog
// must explicitly obtain a directory again before writing to it.
let lastGatingFolder: FileSystemDirectoryHandle | undefined;

export async function pickGatingFolder() {
  const directory = await filePickers().showDirectoryPicker!({
    id: "flowforge-gating-batch",
    mode: "readwrite",
    startIn: lastGatingFolder,
  });
  lastGatingFolder = directory;
  return directory;
}

export async function pickGatingFile(name: string, xml: string) {
  const file = await filePickers().showSaveFilePicker!({
    id: "flowforge-gating",
    startIn: lastGatingFolder,
    suggestedName: name,
    types: [{ description: "Gating-ML 2.0", accept: { "application/xml": [name.endsWith(".GatingML") ? ".GatingML" : ".xml"] } }],
    excludeAcceptAllOption: true,
  });
  await writeGatingFile(file, xml);
}

// Do not request a writable stream for a pre-existing file. Skip occupied
// names, including directories, while retaining the same extension.
async function unusedFile(folder: FileSystemDirectoryHandle, name: string, reserved: Set<string>) {
  const suffix = name.endsWith(".GatingML") ? ".GatingML" : ".gating.xml";
  const stem = name.slice(0,-suffix.length);
  for (let n=1; n<=10000; n++) {
    const candidate = n === 1 ? name : stem + "_" + n + suffix;
    if (n > 1 && reserved.has(candidate.toLowerCase())) continue;
    try {
      await folder.getFileHandle(candidate);
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      if (error.name === "TypeMismatchError") continue;
      if (error.name !== "NotFoundError") throw error;
      const fresh = await folder.getFileHandle(candidate, {create:true});
      if ((await fresh.getFile()).size === 0) return fresh;
    }
  }
  throw Error("Name collision");
}

type OutputFile = Pick<GateFile, "id" | "name" | "xml" | "error">;
export type SavedGateFile = { id: string; name: string; xml: string; source?: string };

export async function writeGatingFolder<T extends OutputFile>(
  folder: FileSystemDirectoryHandle,
  files: T[],
  record: (file: T, savedAs: string) => void,
) {
  if (!files.length || files.some(f=>!f.xml || f.error || !f.name || /[\\/]/.test(f.name)))
    throw Error("Invalid Gating-ML export selection");
  const reserved = new Set(files.map(f => f.name.toLowerCase()));
  for (const item of files) {
    const file = await unusedFile(folder, item.name, reserved);
    reserved.add(file.name.toLowerCase());
    await writeGatingFile(file,item.xml!);
    record(item, file.name);
  }
}

// Resolve just the recorded name again. A folder may also contain unrelated
// data, or the original file may have been moved or replaced after export.
export async function readGatingFile(folder: FileSystemDirectoryHandle, saved: SavedGateFile) {
  try {
    const handle = await folder.getFileHandle(saved.name);
    const file = await handle.getFile();
    const expected = new TextEncoder().encode(saved.xml);
    if (file.size !== expected.length) return { status: "changed" } as const;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length !== expected.length || bytes.some((v,i) => v !== expected[i]))
      return { status: "changed" } as const;
    // Download the verified snapshot, not a file handle that could change again.
    return {
      status: "ok",
      size: file.size,
      modified: file.lastModified,
      blob: new Blob([bytes], {type:"application/xml"}),
    } as const;
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError")
      return { status: "missing" } as const;
    return { status: "unavailable" } as const;
  }
}
