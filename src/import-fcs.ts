import type { ExperimentNode, Workspace } from './types';

export type ImportFcsTarget = {
  kind: 'root' | 'group' | 'specimen';
  id: string | null;
  folder?: boolean;
  ordinary?: boolean;
  allowProject?: boolean;
  initialFile?: File;
};
export interface ImportFcsRequest {
  files: File[];
  paths: string[][];
  parent_id: string | null;
  specimen_id?: string;
  specimen_name?: string;
}
export type FileIssue = 'depth' | 'path' | 'read' | 'version' | 'header' | 'offset';
export interface FcsEntry {
  file: File;
  folders: string[];
  path: string;
  version?: string;
  events?: number;
  issue?: FileIssue;
}
export type FcsSelection = {
  entries: FcsEntry[];
  root: string;
  skipped: number;
};
export type Destination = {
  parent: string | null;
  specimen: string | null;
  name: string;
  organize: boolean;
};
export const MAX_FOLDER_DEPTH = 10;
export const DEFAULT_SPECIMEN = 'Imported samples';
const PREVIEW_BYTES = 4096;

const unsafePart = (name: string) =>
  !name.trim() ||
  name.trim() === '.' ||
  name.trim() === '..' ||
  /[\/\\\u0000-\u001f\u007f-\u009f]/.test(name);

/** A display hint only. Read complete, escaped TEXT fields from the bounded
 * prefix. Never estimate counts from file size or read the event stream. */
function declaredCount(bytes: Uint8Array, complete: boolean) {
  const delimiter = bytes[0];
  if (!delimiter || delimiter > 127) return;
  let key: string | undefined,
    value = '';
  for (let i = 1; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte !== delimiter) {
      value += String.fromCharCode(byte);
      continue;
    }
    if (!complete && i === bytes.length - 1) return; // The next byte could be an escaped delimiter.
    if (bytes[i + 1] === delimiter) {
      value += String.fromCharCode(delimiter);
      i++;
      continue;
    }
    if (key === undefined) key = value.toUpperCase();
    else {
      if (key === '$TOT') {
        const n = Number(value);
        return /^\d+$/.test(value.trim()) && Number.isSafeInteger(n) ? n : undefined;
      }
      key = undefined;
    }
    value = '';
  }
}

async function preview(entry: FcsEntry): Promise<FcsEntry> {
  if (entry.issue) return entry;
  if (entry.file.size < 58) return { ...entry, issue: 'header' };
  try {
    const bytes = new Uint8Array(await entry.file.slice(0, 58).arrayBuffer());
    if (bytes.length < 58) return { ...entry, issue: 'header' };
    const header = String.fromCharCode(...bytes.subarray(0, 58));
    if (!/^FCS(?:2\.0|3\.[01])/.test(header)) return { ...entry, issue: 'version' };
    const offset = (at: number) => {
      const value = header.slice(at, at + 8).trim();
      return /^\+?\d+$/.test(value) ? Number(value) : NaN;
    };
    const first = offset(10),
      last = offset(18);
    if (!(first >= 58 && last >= first && last < entry.file.size && last - first <= 16 * 1024 * 1024))
      return { ...entry, issue: 'offset' };
    const end = Math.min(last + 1, first + PREVIEW_BYTES);
    const text = new Uint8Array(await entry.file.slice(first, end).arrayBuffer());
    return { ...entry, version: header.slice(3, 6), events: declaredCount(text, end === last + 1) };
  } catch {
    return { ...entry, issue: 'read' };
  }
}

export async function inspectFcs(
  files: File[],
  folder: boolean,
  signal?: AbortSignal,
  progress?: (done: number, total: number) => void,
  droppedPaths?: ReadonlyMap<File, string>,
): Promise<FcsSelection> {
  const entries: FcsEntry[] = [];
  let root = '',
    skipped = 0;
  for (const file of files) {
    if (!/\.fcs$/i.test(file.name)) {
      skipped++;
      continue;
    }
    const relative = folder ? (droppedPaths?.get(file) ?? file.webkitRelativePath) : file.name;
    const parts = relative?.split('/') ?? [];
    const leaf = parts.pop();
    const top = folder ? parts.shift() : '';
    if (!root && top) root = top;
    const invalid =
      leaf !== file.name ||
      unsafePart(file.name) ||
      parts.some(unsafePart) ||
      (folder && (!top || unsafePart(top) || top !== root));
    const issue = invalid ? 'path' : parts.length > MAX_FOLDER_DEPTH ? 'depth' : undefined;
    entries.push({
      file,
      folders: parts,
      path: invalid ? file.name : [...parts, file.name].join('/'),
      issue,
    });
  }
  if (folder) entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  let next = 0,
    done = 0;
  progress?.(0, entries.length);
  async function worker() {
    while (next < entries.length) {
      signal?.throwIfAborted();
      const index = next++;
      entries[index] = await preview(entries[index]);
      signal?.throwIfAborted();
      done++;
      if (done % 32 === 0 || done === entries.length) progress?.(done, entries.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, entries.length) }, worker));
  return { entries, root, skipped };
}

/** A dropped directory is not a FileList. Keep the browser's File objects
 * unchanged, and pass relative paths through the same checks as the picker.
 * A partial directory must never become an importable selection. */
export async function inspectDroppedFolder(
  root: FileSystemDirectoryEntry,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
): Promise<FcsSelection> {
  const paths = new Map<File, string>();
  let skipped = 0;
  const visit = async (dir: FileSystemDirectoryEntry, prefix: string) => {
    const reader = dir.createReader();
    for (;;) {
      signal.throwIfAborted();
      const entries = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject));
      signal.throwIfAborted();
      if (!entries.length) break;
      for (const entry of entries) {
        signal.throwIfAborted();
        if (unsafePart(entry.name)) throw new Error('path');
        const relative = prefix + '/' + entry.name;
        if (entry.isDirectory) {
          await visit(entry as FileSystemDirectoryEntry, relative);
        } else if (!entry.isFile) {
          throw new Error('entry');
        } else if (/\.fcs$/i.test(entry.name)) {
          const file = await new Promise<File>((resolve, reject) =>
            (entry as FileSystemFileEntry).file(resolve, reject));
          signal.throwIfAborted();
          if (file.name !== entry.name || paths.has(file)) throw new Error('file');
          paths.set(file, relative);
        } else skipped++;
      }
      progress(paths.size, 0);
    }
  };
  if (unsafePart(root.name)) throw new Error('root');
  await visit(root, root.name);
  signal.throwIfAborted();
  const result = await inspectFcs([...paths.keys()], true, signal, progress, paths);
  return { ...result, skipped, root: root.name };
}

export function importLocations(workspace: Workspace | null | undefined) {
  const nodes = workspace?.experiment_hierarchy?.nodes ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const path = (node: ExperimentNode) => {
    const names = [node.name],
      seen = new Set([node.id]);
    let current = node;
    while (current.parent_id !== null) {
      const parent = byId.get(current.parent_id);
      if (!parent || seen.has(parent.id) || parent.kind !== 'group') return null;
      names.unshift(parent.name);
      seen.add(parent.id);
      current = parent;
    }
    return names;
  };
  return { nodes, byId, path };
}
export function initialDestination(
  workspace: Workspace | null | undefined,
  target: ImportFcsTarget,
): Destination {
  const node = workspace?.experiment_hierarchy?.nodes.find((n) => n.id === target.id);
  return {
    parent:
      target.kind === 'group'
        ? target.id
        : target.kind === 'specimen'
          ? (node?.parent_id ?? null)
          : null,
    specimen: target.kind === 'specimen' ? target.id : null,
    name: DEFAULT_SPECIMEN,
    organize: true,
  };
}

/** Mirrors hierarchy sibling naming. Groups and specimens have separate
 * namespaces. A new folder must never be merged into an existing group. */
function uniqueName(used: Set<string>, requested: string) {
  const characters = Array.from(requested.trim());
  for (let n = 0; ; n++) {
    const suffix = n ? ' ' + n : '';
    const name =
      characters
        .slice(0, 32 - suffix.length)
        .join('')
        .trimEnd() + suffix;
    if (!used.has(name.toUpperCase())) {
      used.add(name.toUpperCase());
      return name;
    }
  }
}
export type DestinationIssue = 'target' | 'control' | 'depth' | 'name';
export type FcsPreview = {
  destination: string[];
  renamed: boolean;
  duplicate: boolean;
  issue?: DestinationIssue;
};
// Folder filters use the source directory, independently of the proposed
// specimen names. "/" means direct children of the picked folder only.
export function sourceFolders(entries: FcsEntry[], selected: ReadonlySet<number>) {
  const folders = new Map<string, { total: number; selected: number }>();
  entries.forEach((entry, index) => {
    if (entry.issue === 'path') return;
    const depth = Math.min(entry.folders.length, MAX_FOLDER_DEPTH);
    for (let i = depth ? 1 : 0; i <= depth; i++) {
      const path = i ? entry.folders.slice(0, i).join('/') : '/';
      const row = folders.get(path) ?? { total: 0, selected: 0 };
      row.total++;
      if (selected.has(index)) row.selected++;
      folders.set(path, row);
    }
  });
  return folders;
}

export function matchesSourceFolder(entry: FcsEntry, folder: string) {
  if (!folder) return true;
  if (entry.issue === 'path') return false;
  if (folder === '/') return entry.folders.length === 0;
  const parts = folder.split('/');
  return parts.every((part, i) => entry.folders[i] === part);
}

/** Keep same-named files distinguishable after shortening a deep path.
 * Use the entire batch so the visible names do not change during filtering. */
export function compactSourcePaths(entries: FcsEntry[]) {
  const seen = new Map<string, number>();
  const collisions = new Set<number>();
  const labels = entries.map((entry, i) => {
    const prefix = entry.path.slice(0, -entry.file.name.length);
    const abbreviated = entry.folders.length > 2 && entry.issue !== 'path'
      ? '…/' + entry.folders.at(-1) + '/'
      : prefix;
    const key = (abbreviated + entry.file.name).toUpperCase();
    const earlier = seen.get(key);
    if (earlier !== undefined) {
      collisions.add(earlier);
      collisions.add(i);
    } else seen.set(key, i);
    return { prefix, abbreviated };
  });
  return labels.map(({ prefix, abbreviated }, i) => ({
    prefix: collisions.has(i) ? prefix : abbreviated,
    full: collisions.has(i),
  }));
}

export function fcsSearch(text: string) {
  const query = text.trim().toLocaleLowerCase();
  const breadcrumb = query.replace(/\s*›\s*/g, '/');
  return (entry: FcsEntry, destination?: string[]) =>
    !query ||
    entry.path.toLocaleLowerCase().includes(query) ||
    !!destination?.join('/').toLocaleLowerCase().includes(breadcrumb);
}

type Plan = {
  input: ImportFcsRequest;
  preview: Map<number, FcsPreview>;
  overDepth: number[];
  bytes: number;
  groups: number;
  specimens: number;
  renamed: number;
  duplicates: number;
  issue?: DestinationIssue;
  needsName: boolean;
};

export function planFcs(
  workspace: Workspace | null | undefined,
  entries: FcsEntry[],
  selected: ReadonlySet<number>,
  where: Destination,
): Plan {
  const { nodes, byId, path } = importLocations(workspace);
  const group = where.parent === null ? null : byId.get(where.parent);
  const specimen = where.specimen === null ? null : byId.get(where.specimen);
  const parents = group ? path(group) : [];
  const input: ImportFcsRequest = {
    files: [],
    paths: [],
    parent_id: where.specimen === null ? where.parent : null,
  };
  const plan: Plan = {
    input,
    preview: new Map(),
    overDepth: [],
    bytes: 0,
    groups: 0,
    specimens: 0,
    renamed: 0,
    duplicates: 0,
    needsName: false,
  };
  if (
    !parents ||
    group === undefined ||
    (group && group.kind !== 'group') ||
    specimen === undefined ||
    (specimen && (specimen.kind !== 'specimen' || specimen.parent_id !== where.parent))
  ) {
    plan.issue = 'target';
    return plan;
  }
  if (specimen?.control) {
    plan.issue = 'control';
    return plan;
  }
  if (specimen) input.specimen_id = specimen.id;
  const branches = new Set<string>();
  const items = entries.flatMap((entry, index) => {
    if (!selected.has(index) || entry.issue) return [];
    const parts = where.organize && !specimen ? entry.folders : [];
    for (let i = 1; i < parts.length; i++) branches.add(JSON.stringify(parts.slice(0, i)));
    return [{ entry, index, parts }];
  });
  plan.needsName = !specimen && (!items.length || items.some((item) => !item.parts.length));
  if (plan.needsName) {
    if (unsafePart(where.name)) plan.issue = 'name';
    else input.specimen_name = where.name.trim();
  }
  // Track siblings per source path, not by display name, so that case and
  // truncation collisions cannot combine distinct directories.
  const siblings = new Map<string, Set<string>>();
  function names(key: string, kind: 'group' | 'specimen') {
    const id = kind + key;
    let set = siblings.get(id);
    if (!set) {
      set = new Set(
        key === '[]'
          ? nodes
              .filter((n) => n.kind === kind && n.parent_id === where.parent)
              .map((n) => n.name.toUpperCase())
          : [],
      );
      siblings.set(id, set);
    }
    return set;
  }
  const groups = new Map<string, { path: string[]; renamed: boolean }>();
  const specimens = new Map<string, { path: string[]; renamed: boolean }>();
  const earlier = new Map<string, FcsPreview>();
  if (specimen) {
    const roster = new Set(specimen.sample_ids);
    for (const sample of workspace?.samples ?? []) {
      if (roster.has(sample.id))
        earlier.set(JSON.stringify([[], sample.name.toUpperCase()]), {
          destination: [],
          duplicate: true,
          renamed: false,
        });
    }
  }
  for (const { entry, index, parts } of items) {
    const key = JSON.stringify(parts);
    const folderCount = branches.has(key) ? parts.length : Math.max(0, parts.length - 1);
    let location = specimens.get(key);
    if (!location) {
      let parentKey = '[]';
      let current = { path: parents, renamed: false };
      for (let i = 0; i < folderCount; i++) {
        const prefix = JSON.stringify(parts.slice(0, i + 1));
        let next = groups.get(prefix);
        if (!next) {
          const name = uniqueName(names(parentKey, 'group'), parts[i]);
          const renamed = name !== parts[i];
          if (renamed) plan.renamed++;
          next = { path: [...current.path, name], renamed: current.renamed || renamed };
          groups.set(prefix, next);
        }
        parentKey = prefix;
        current = next;
      }
      const requested = parts.at(-1) ?? where.name;
      const name = specimen?.name ?? uniqueName(names(parentKey, 'specimen'), requested);
      const renamed = !specimen && requested !== name;
      if (renamed) plan.renamed++;
      location = { path: [...current.path, name], renamed: current.renamed || renamed };
      specimens.set(key, location);
    }
    const row: FcsPreview = { destination: location.path, renamed: location.renamed, duplicate: false };
    if (location.path.length > MAX_FOLDER_DEPTH) {
      row.issue = 'depth';
      // A folder containing files and subfolders needs a child specimen.
      // After all overly deep descendants are deselected this folder can
      // itself become the specimen. Keep its files when they fit on their own.
      if (parents.length + Math.max(1, parts.length) > MAX_FOLDER_DEPTH)
        plan.overDepth.push(index);
    }
    if (!parts.length && plan.issue === 'name') row.issue = 'name';
    if (row.issue) plan.issue = row.issue;
    const fileKey = JSON.stringify([parts, entry.file.name.toUpperCase()]);
    const previous = earlier.get(fileKey);
    if (previous) {
      if (!previous.duplicate) plan.duplicates++;
      previous.duplicate = true;
      row.duplicate = true;
      plan.duplicates++;
    }
    earlier.set(fileKey, row);
    plan.preview.set(index, row);
    plan.bytes += entry.file.size;
    input.files.push(entry.file);
    input.paths.push(parts);
  }
  plan.groups = groups.size;
  plan.specimens = specimen ? 0 : specimens.size;
  return plan;
}

// Mirrors prepare_hierarchy_import and place_import_in_hierarchy. Without
// an explicit hierarchy the worker appends samples to the current experiment.
export function ordinaryFcsPlan(
  workspace: Workspace | null | undefined,
  entries: FcsEntry[],
  selected: ReadonlySet<number>,
  experiment: string,
) {
  const { nodes } = importLocations(workspace);
  const specimens = nodes.filter((n) => n.kind === 'specimen' && !n.control);
  const active = workspace?.active_id;
  const target =
    (active ? specimens.find((n) => n.sample_ids.includes(active)) : undefined) ??
    specimens.find((n) => n.parent_id === null && n.name === DEFAULT_SPECIMEN);
  const plan = planFcs(workspace, entries, selected, {
    parent: target?.parent_id ?? null,
    specimen: target?.id ?? null,
    organize: false,
    name: DEFAULT_SPECIMEN,
  });
  if (!workspace?.experiment_hierarchy) {
    for (const item of plan.preview.values()) item.destination = [experiment];
    plan.specimens = 0;
  }
  return plan;
}
