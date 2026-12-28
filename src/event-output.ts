const pathKey = (path: string) => path.normalize("NFKC").toUpperCase();

// Only the first owner of a planned path can use it. A null entry marks
// a directory or a name already assigned by this batch.
export function reserveEventPaths(paths: Iterable<string>) {
  const reserved = new Map<string, string | null>();
  for (const path of paths) {
    const key = pathKey(path);
    if (!reserved.has(key)) reserved.set(key, path);
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1))
      reserved.set(pathKey(path.slice(0, i)), null);
  }
  return reserved;
}

// File System Access API paths are relative to the user-selected directory.
export async function eventDestination(
  folder: FileSystemDirectoryHandle,
  path: string,
  reserved = reserveEventPaths([path]),
) {
  const encode = new TextEncoder();
  const parts = path.split("/");
  const leaf = parts.at(-1)!;
  if (
    !/\.(?:fcs|csv)$/.test(leaf) ||
    parts.some((part) => !part || /[. ]$|[\\:\0]/.test(part)) ||
    encode.encode(path).length > 255
  )
    throw Error("Invalid event output path");
  const dirs = parts.slice(0, -1);
  for (const dir of dirs) {
    folder = await folder.getDirectoryHandle(dir, { create: true });
  }
  const prefix = path.slice(0, -leaf.length);
  const ext = leaf.slice(-4);
  const stem = Array.from(leaf.slice(0, -4));
  for (let n = 1; n <= 10000; n++) {
    const suffix = (n === 1 ? "" : "_" + n) + ext;
    while (
      stem.length &&
      encode.encode(prefix + stem.join("") + suffix).length > 255
    )
      stem.pop();
    if (!stem.length) break;
    const name = stem.join("") + suffix;
    const key = pathKey(prefix + name);
    if (reserved.has(key) && (n > 1 || reserved.get(key) !== path)) continue;
    try {
      await folder.getFileHandle(name);
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      if (error.name === "TypeMismatchError") continue;
      if (error.name !== "NotFoundError") throw error;
      const file = await folder.getFileHandle(name, { create: true });
      if ((await file.getFile()).size === 0) {
        const actual = prefix + file.name;
        reserved.set(pathKey(actual), null);
        return { file, path: actual };
      }
    }
  }
  throw Error("Name collision");
}

export async function writeEventFile(
  file: FileSystemFileHandle,
  data: Blob,
  cancelled: () => boolean,
  mode: "folder" | "saveAs",
) {
  const stream = await file.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions);
  try {
    // Another writer may have filled the new file before we acquired the
    // lock. Only an explicit Save As can replace a non-empty destination.
    if (mode === "folder" && (await file.getFile()).size)
      throw Error("Name collision");
    if (!cancelled()) await stream.write(data);
    if (cancelled()) {
      await stream.abort();
      return false;
    }
    await stream.close();
    return true;
  } catch (error) {
    await stream.abort().catch(() => {});
    throw error;
  }
}
