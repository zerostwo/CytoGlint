import type { Entry, Library, Progress } from "./library";

// A draft can span several files. Resuming through any of them must use
// the original first source and must never associate a replacement by name.
export function progressListing(lib?: Pick<Library, "progress" | "files">) {
  const all = [...(lib?.progress ?? [])].sort((a,b) => b.stamp - a.stamp);
  const files = new Map(lib?.files.map(file => [file.id, file]));
  const byFile = new Map<Entry, Progress>();
  const source = (ref?: Progress["sources"][number]) => {
    if (!ref?.sha) return undefined;
    const file = files.get(ref.id);
    return file?.digest === ref.sha ? file : undefined;
  };
  for (const item of all) {
    for (const ref of item.sources) {
      const file = source(ref);
      if (file && !byFile.has(file)) byFile.set(file, item);
    }
  }
  return { all, byFile, first: (item: Progress) => source(item.sources[0]) };
}
