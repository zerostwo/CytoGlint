import type { Entry, Revision, Tube } from "./library";

// Owned by one App instance. Keep browser File handles, never project text,
// acquired events, paths in web storage, or callbacks capturing old workspaces.
export type RecentDocument =
  | { kind: "json" | "fcs"; file: File }
  | { kind: "revision"; version: Revision }
  | { kind: "library"; entry: Entry; tube: Tube };

export function documentName(item: RecentDocument) {
  switch (item.kind) {
    case "revision": return item.version.name;
    case "library": return item.entry.path.split(/[\\/]/).pop() || item.tube.name || "FCS";
    default: return item.file.name;
  }
}

function matches(a: RecentDocument, b: RecentDocument) {
  if (a.kind === "revision") return b.kind === a.kind &&
    a.version.id === b.version.id && a.version.sha === b.version.sha;
  if (a.kind === "library") return b.kind === a.kind &&
    a.entry.id === b.entry.id && a.tube.id === b.tube.id;
  // Different selections can match on name, size and timestamp. Keep their
  // handles distinct. Reopening the exact handle moves it to the front.
  return (b.kind === "json" || b.kind === "fcs") && a.file === b.file;
}

export function prependDocuments(previous: readonly RecentDocument[], opened: readonly RecentDocument[]) {
  const result: RecentDocument[] = [];
  // A multi-file import follows its preview order.
  for (const group of [opened, previous]) {
    for (const item of group) {
      if (!result.some(other => matches(item, other))) result.push(item);
      if (result.length === 10) return result;
    }
  }
  return result;
}

export function recentName(item: RecentDocument, ordinal: number) {
  const name = documentName(item);
  const chars = Array.from(name);
  const short = chars.length > 29 ? chars.slice(0, 11).join("") + "…" + chars.slice(-15).join("") : name;
  return ordinal > 0 ? "#" + ordinal + " · " + short : short;
}
