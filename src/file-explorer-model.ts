import type {Entry, Library, Revision, Source, Tube} from "./library";
import {acquisitionPageSize} from "./acquisition-selection.ts";

const sourceId = /^[a-f0-9]{64}$/;
const versionId = /^[a-f0-9]{32}$/;
const acquisition = /^\d{1,19}$/;
const isNcf = (file: Entry) => /\.ncf$/i.test(file.path);
const isFcs = (file: Entry) => /\.fcs$/i.test(file.path);

export type Folder = {
  kind: "folder"; key: string; label: string; path: string;
  parent?: Folder; folders: Folder[]; items: Item[];
};
type FileItem = {
  kind: "file"; key: string; label: string; file: Entry;
  tubes: {tube: Tube; label: string; search: string}[];
};
export type Item = (FileItem | {kind: "revision"; key: string; label: string; revision: Revision}) &
  {parent: Folder; search: string; current: boolean};
export type Row = {
  key: string; depth: number; node: Item | Folder; tube?: Tube;
  label: string; expanded?: boolean; matches?: Tube[];
};

export function usable(file: Entry, tube: Tube) {
  return file.cached && file.job?.state!=="error" && file.job?.state!=="loading" &&
    sourceId.test(file.id) && sourceId.test(file.digest) && !tube.error &&
    (isNcf(file) ? acquisition.test(tube.id) : isFcs(file) && tube.id === "fcs");
}

// A file path can be reused across source versions. Identity is always the
// authorized id and digest, never a path, display name, or a tree index.
export function directory(lib: Library, origins: Source[], revisionId: string | undefined, zh: boolean) {
  const folders = new Map<string, Folder>();
  function add(key: string, label: string, parent?: Folder) {
    const existing = folders.get(key);
    if (existing) return existing;
    const path = parent?.parent ? parent.path + " / " + label : label;
    const folder: Folder = {kind:"folder", key, label, path, parent, folders:[], items:[]};
    folders.set(key, folder);
    parent?.folders.push(folder);
    return folder;
  }
  const root = add("", zh ? "实验库" : "Library");
  const edits = new Map<string, Map<string, Library["edits"][number]>>();
  for(const edit of lib.edits) {
    if(!edits.has(edit.id)) edits.set(edit.id, new Map());
    edits.get(edit.id)!.set(edit.sample, edit);
  }
  const visible = new Set<string>();
  function insert(item: Item) {
    item.parent.items.push(item);
    if(item.current) for(let p: Folder | undefined = item.parent; p; p=p.parent) visible.add(p.key);
  }
  for(const file of lib.files) {
    const metadata = edits.get(file.id);
    const archived = !file.online || metadata?.get("file")?.data.status === "已归档";
    let folder = archived ? add("archive",zh?"归档与旧版":"Archive",root) : root;
    const segments = file.path.split("/").filter(Boolean);
    const name = segments.pop() || file.path;
    for(const segment of segments) folder = add(folder.key+"/"+segment, segment, folder);
    const terms = (tube: Tube) => {
      const edit = metadata?.get(tube.id);
      return ["SD "+tube.id, tube.name, edit?.displayName, ...(tube.channels??[]),
        ...(tube.labels??[]), ...Object.values(edit?.data??{})].join(" ").toLowerCase();
    };
    const tubes = isNcf(file) && file.cached ? file.samples.map(tube => ({
      tube, label: ["SD "+tube.id, metadata?.get(tube.id)?.displayName || tube.name].filter(Boolean).join(" · "),
      search: terms(tube),
    })) : [];
    const fileEdit = metadata?.get("file");
    const search = [file.path, fileEdit?.displayName, ...Object.values(fileEdit?.data??{}),
      tubes.length ? "" : file.samples.map(terms).join(" ")].join(" ").toLowerCase();
    insert({kind:"file", key:"f:"+file.id, file, label:name, parent:folder, tubes, search,
      current: origins.some(o => o.id === file.id && !!o.sha && o.sha === file.digest)});
  }
  const collator = new Intl.Collator(zh?"zh-CN":"en-US",{numeric:true});
  for(const folder of folders.values()) {
    folder.folders.sort((a,b)=>collator.compare(a.label,b.label));
    folder.items.sort((a,b)=>collator.compare(a.label,b.label));
  }
  for(const revision of lib.saved) {
    const parent = add("saved",zh?"已保存版本":"Saved versions",root);
    const search = [revision.name, ...revision.sources.flatMap(s=>[s.name,s.path])].join(" ").toLowerCase();
    insert({kind:"revision", key:"r:"+revision.id, label:revision.name, parent, revision, search,
      current:revision.id===revisionId});
  }
  const paths: Folder[] = [];
  function collect(folder: Folder) {
    paths.push(folder);
    folder.folders.forEach(collect);
  }
  collect(root);
  return {root, folders, paths, visible};
}

// Filter within the selected subtree and reveal matching branches without
// modifying the user's disclosure state.
export function rowsFor(folder: Folder, expanded: Set<string>, query: string): Row[] {
  const q = query.trim().toLowerCase();
  const rows: Row[] = [];
  function append(parent: Folder, depth: number) {
    for(const node of parent.folders) {
      const open = !!q || expanded.has(node.key);
      const length = rows.push({node, depth, label:node.label, key:node.key, expanded:open});
      if(open) append(node, depth+1);
      if(q && length === rows.length) rows.pop();
    }
    for(const node of parent.items) {
      let matches: Tube[] | undefined;
      let tubes = node.kind==="file" ? node.tubes : [];
      if(q && !node.search.includes(q)) {
        // Keep nearby records in short lists. In a paged file, narrow the
        // children and the parent action to the actual search results.
        if(tubes.length > acquisitionPageSize || q.startsWith("sd ")) {
          tubes = tubes.filter(t=>t.search.includes(q));
          if(!tubes.length) continue;
          matches = tubes.map(t=>t.tube);
        } else if(!tubes.some(t=>t.search.includes(q))) continue;
      }
      const open = node.kind==="file" && node.tubes.length ? expanded.has(node.key) : undefined;
      rows.push({node, depth, label:node.label, key:node.key, expanded:open, matches});
      if(open) for(const {tube,label} of tubes)
        rows.push({node, depth:depth+1, label, tube, key:node.key+":"+tube.id});
    }
  }
  append(folder,0);
  return rows;
}

export type Target = {file: Entry; tube: Tube} | {revision: Revision};
export function targetFor(row: Row, origins: Source[]): Target | undefined {
  const node = row.node;
  if(node.kind==="folder") return;
  if(node.kind==="revision") {
    if(versionId.test(node.revision.id) && sourceId.test(node.revision.sha)) return {revision:node.revision};
    return;
  }
  const file = node.file;
  const current = origins.find(o=>o.id===file.id && o.sha===file.digest);
  const choices = row.matches ?? file.samples;
  const tube = row.tube ?? choices.find(t=>t.id===current?.sample && usable(file,t)) ??
    choices.find(t=>usable(file,t));
  if(tube && usable(file,tube)) return {file,tube};
}

export function targetUrl(target: Target, lib: Library) {
  if("revision" in target) {
    const {id,sha,sources} = target.revision;
    const s = sources[0];
    if(lib.server_compute && sources.length===1 && s.server_well && s.sha &&
        lib.files.some(f=>f.id===s.id && f.digest===s.sha && isNcf(f) &&
          f.samples.some(t=>t.id===s.sample && usable(f,t)))) {
      return "/?"+new URLSearchParams({ncf:s.id,sd:s.sample,sha:s.sha,revision:id});
    }
    return "/?"+new URLSearchParams({explorer:"revision", id, sha});
  }
  const {file,tube} = target;
  if(isNcf(file)) {
    const route = new URLSearchParams({ncf:file.id,sd:tube.id,sha:file.digest});
    if(lib.server_compute && file.samples.length===1) route.set("engine","server");
    return "/?"+route;
  }
  return "/?"+new URLSearchParams({explorer:"fcs",id:file.id,sha:file.digest});
}

// Resolve an isolated window's target from its own authorized listing. Strictly
// reject ambiguous URLs, changed files, and unrelated application entry points.
export function resolveLaunch(params: URLSearchParams, lib: Library): Target | undefined {
  const id = params.get("id") ?? "";
  const sha = params.get("sha") ?? "";
  if(params.size !== 3 || !sourceId.test(sha)) return;
  if(params.get("explorer")==="revision" && versionId.test(id)) {
    const revision = lib.saved.find(r=>r.id===id && r.sha===sha);
    if(revision) return {revision};
  }
  if(params.get("explorer")==="fcs" && sourceId.test(id)) {
    const file = lib.files.find(f=>f.id===id && f.digest===sha && isFcs(f));
    if(!file) return;
    const tube = file.samples.find(t=>usable(file,t));
    if(tube) return {file,tube};
  }
}

// A preparation job belongs to the server and may be shared across tabs.
// Only an explicit request in this panel can append an FCS to this workspace.
export class FilePreparations {
  private readonly jobs = new Map<string, {file:Entry; controller:AbortController; posted:boolean}>();
  readonly stopped = new Set<string>();

  start(file: Entry) {
    if (this.jobs.has(file.id)) return;
    const item = {file, controller:new AbortController(), posted:false};
    this.jobs.set(file.id, item);
    this.stopped.delete(file.id);
    return item;
  }
  get count() { return this.jobs.size; }
  waiting(id: string) { return this.jobs.has(id); }
  cancel(id: string) {
    this.jobs.get(id)?.controller.abort();
    this.jobs.delete(id);
    this.stopped.add(id);
  }
  clear() {
    for (const {controller} of this.jobs.values()) controller.abort();
    this.jobs.clear();
  }
  // Called only with a fresh listing after the POST. Consume at most one FCS
  // per idle render so the workspace can serialize its existing import path.
  take(files: Entry[]) {
    for (const [id, request] of this.jobs) {
      if (!request.posted) return;
      const file = files.find(f => f.id === id);
      if (file?.job?.state === "loading") return;
      this.jobs.delete(id);
      const previous = request.file;
      if (file?.job?.state === "error") continue;
      if (!file?.online || file.version !== previous.version || file.size !== previous.size ||
          (previous.digest && file.digest !== previous.digest)) return "changed";
      if (!isFcs(previous)) continue;
      const [tube] = file.samples;
      if (!isFcs(file) || file.samples.length !== 1 || !usable(file,tube)) return "changed";
      return {file,tube};
    }
  }
}
