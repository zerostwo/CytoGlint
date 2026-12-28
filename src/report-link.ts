import type { MatrixRef, ReportItem } from "./report-layout";
import type { TableBinding } from "./report-tables";

// Identifiers and table settings are always local. A template carries the
// description of a slot and any explicitly selected column names, never values.
export type Descriptor =
  | { kind: "matrix"; name: string; type: MatrixRef["type"]; parameters: string[] }
  | { kind: "fit"; name: string; model: string; parameter: string; marker: string; path: string[] }
  | { kind: "table"; name: string; saved: boolean; mode: string; metric: string };
export type LinkTarget = {
  description: Descriptor;
  label: string;
  fields: { id: string; title: string }[];
} & ({ kind: "matrix"; ownerId: string; id: string }
   | { kind: "fit"; key: string } | { kind: "table"; binding: TableBinding; independent?: TableBinding; temporary?: boolean });
export type LinkSlot = { description: Descriptor; columns: string[] };
export const linkFormat = "flowforge-report-objects-v2";

// File-only objects are rejected by older readers instead of falling
// through to the ordinary sample matrix.
export const fileLinkFormat = "flowforge-report-file-results-v1";
export function matrixDetail(d: Extract<Descriptor,{kind:"matrix"}>, zh:boolean) {
  const kind = d.type === "sample" ? (zh ? "样本" : "Sample") : (zh ? "标本" : "Specimen");
  return [zh ? "自动补偿" : "Auto compensation",kind,d.parameters.join(", ")].join(" · ");
}
export function brokenLink(zh: boolean): never {
  throw Error(zh ? "请核对目标结果、通道和所选列。" :
    "Check the target results, channels and selected columns.");
}

const field = (s: unknown): s is string => typeof s === "string" && !!s.trim() && s.length <= 1024;
function descriptor(x: Descriptor) {
  if (!x || !field(x.name)) return false;
  if (x.kind === "matrix")
    return Object.keys(x).length === 4 && (x.type === "sample" || x.type === "specimen") &&
      Array.isArray(x.parameters) && x.parameters.length > 0 && x.parameters.length <= 1000 &&
      x.parameters.every(field) && new Set(x.parameters).size === x.parameters.length;
  if (x.kind === "table")
    return Object.keys(x).length === 5 && typeof x.saved === "boolean" && field(x.mode) && field(x.metric);
  return x.kind === "fit" && Object.keys(x).length === 6 &&
    ["djf", "djf-sync", "watson", "standard", "floating"].includes(x.model) &&
    field(x.parameter) && typeof x.marker === "string" && x.marker.length <= 1024 &&
    Array.isArray(x.path) && x.path.length <= 1000 && x.path.every(field);
}
export function sameTable(a:TableBinding,b?:TableBinding) {
  if (!b || a.saved!==b.saved || a.scope!==b.scope) return false;
  return a.uid!==undefined ? a.uid===b.uid :
    b.settings!==undefined && JSON.stringify(a.settings)===JSON.stringify(b.settings);
}
export function sameTarget(a: LinkTarget, b: LinkTarget) {
  if (a.kind === "matrix") return b.kind === "matrix" && a.ownerId === b.ownerId && a.id === b.id;
  if (a.kind === "fit") return b.kind === "fit" && a.key === b.key;
  return b.kind === "table" && sameTable(a.binding,b.binding);
}
function sameAxes(a: string[], b: string[]) {
  return a.length === b.length && a.every((p,i)=>p===b[i]);
}
function compatible(a: Descriptor, b: Descriptor) {
  if (a.kind === "matrix") return b.kind === "matrix" && a.type === b.type && sameAxes(a.parameters,b.parameters);
  if (a.kind === "fit") return b.kind === "fit" &&
    a.model === b.model && a.parameter === b.parameter && a.marker === b.marker &&
    a.path.length === b.path.length && a.path.every((name,i) => b.path[i] === name);
  return b.kind === "table" && a.saved === b.saved && a.mode === b.mode && a.metric === b.metric;
}
export function acceptsLink(slot: LinkSlot, target: LinkTarget) {
  if (!target || target.kind !== slot.description.kind || !compatible(slot.description, target.description)) return false;
  if (target.kind==="matrix" && (!field(target.id) || !field(target.ownerId) ||
      (slot.description.kind==="matrix" && slot.description.type==="sample" && target.id!==target.ownerId))) return false;
  const index = new Map<string, number>();
  for (const f of target.fields) index.set(f.title, (index.get(f.title) ?? 0) + 1);
  return slot.columns.every(c => index.get(c) === 1);
}
export function choicesFor(slots: LinkSlot[], targets: LinkTarget[]) {
  return slots.map(slot => targets.filter(t => acceptsLink(slot,t)));
}

// Repeated sections of one fit or view share a single mapping prompt.
export function encodeLink(item: Omit<ReportItem,"id">, targets: LinkTarget[], used: LinkTarget[], zh: boolean) {
  const ref = item.matrixRef;
  const matches = targets.filter(t => t.kind === "matrix"
    ? item.kind === "matrix" && ref && ref.id === t.id && t.description.kind === "matrix" &&
      ref.type === t.description.type && sameAxes(ref.parameters,t.description.parameters)
    : t.kind === "fit"
    ? item.kind === "fit" && item.text === t.key
    : item.kind === "table" && sameTable(t.binding,item.table));
  if (matches.length !== 1) brokenLink(zh);
  const target = matches[0];
  let link = used.indexOf(target);
  if (link === -1) link = used.push(target)-1;
  const columns = item.columns?.map(id => {
    const hits = target.fields.filter(f => f.id === id);
    if (hits.length !== 1) brokenLink(zh);
    return hits[0].title;
  });
  const {table: _, matrixRef, ...rest} = item;
  if (matrixRef) {
    const { calculated, first, count, parameters } = matrixRef;
    // The report editor allows a last page with fewer rows than requested.
    // Carry only the interval that is actually displayed.
    const limit = Math.min(item.limit, parameters.length - item.start);
    if (limit < 1) brokenLink(zh);
    return { ...rest, kind:"autoMatrix", limit, text:"", link, slice:{calculated,first,count} };
  }
  return { ...rest, text:"", link, columns };
}

// A missing link must never turn an automatic matrix into a sample matrix.
type WireItem = Omit<ReportItem,"kind"> & { kind:ReportItem["kind"] | "autoMatrix"; link?: number; slice?: Pick<MatrixRef,"calculated"|"first"|"count"> };
type DocumentLinks = { format: string; links: Descriptor[]; pages: WireItem[][] };
export function inspectLinks(doc: DocumentLinks, zh: boolean): LinkSlot[] {
  const file = doc.format === fileLinkFormat;
  if ((!file && doc.format !== linkFormat) || !Array.isArray(doc.links) || !doc.links.length ||
      doc.links.length > 24000 || !doc.links.every(descriptor) ||
      file !== doc.links.some(d=>d.kind === "matrix") ||
      !Array.isArray(doc.pages) || !doc.pages.length || doc.pages.length>200) brokenLink(zh);
  const used = new Map<number, Set<string>>();
  for (const page of doc.pages) {
    if (!Array.isArray(page) || page.length > 120) brokenLink(zh);
    for (const item of page) {
      if (!item || typeof item !== "object" || item.matrixRef !== undefined || item.ownerId !== undefined) brokenLink(zh);
      const matrix = item.kind === "autoMatrix";
      if (!matrix && item.slice !== undefined) brokenLink(zh);
      if (!matrix && item.kind !== "table" && item.kind !== "fit") {
        if (item.link !== undefined) brokenLink(zh);
        continue;
      }
      const n = item.link;
      if (n === undefined || !Number.isSafeInteger(n) || n < 0 || doc.links[n]?.kind !== (matrix ? "matrix" : item.kind) ||
          item.text !== "" || item.table !== undefined) brokenLink(zh);
      if (matrix) {
        if (Object.keys(item).some(k=>!["kind","text","x","y","w","h","start","limit","size","color","bold",
          "font","italic","underline","textAlign","link","slice"].includes(k))) brokenLink(zh);
        const d=doc.links[n], slice=item.slice;
        if (d.kind!=="matrix" || !slice || Object.keys(slice).length!==3 || typeof slice.calculated!=="boolean" ||
            item.columns!==undefined || !Number.isSafeInteger(slice.first) || slice.first<0 ||
            !Number.isSafeInteger(slice.count) || slice.count<1 || slice.first+slice.count>d.parameters.length ||
            !Number.isSafeInteger(item.start) || item.start<0 || !Number.isSafeInteger(item.limit) ||
            item.limit<1 || item.start+item.limit>d.parameters.length) brokenLink(zh);
      }
      const fields = used.get(n) ?? new Set<string>();
      if (item.columns !== undefined) {
        if (!Array.isArray(item.columns) || !item.columns.length || item.columns.length > 1000 ||
            !item.columns.every(field) || new Set(item.columns).size !== item.columns.length) brokenLink(zh);
        for (const name of item.columns) fields.add(name);
      }
      used.set(n,fields);
    }
  }
  if (used.size !== doc.links.length) brokenLink(zh);
  return doc.links.map((description,i) => ({description, columns:[...used.get(i)!]}));
}

export function bindLinks(doc: DocumentLinks, targets: LinkTarget[], zh: boolean) {
  const slots = inspectLinks(doc,zh);
  if (targets.length !== slots.length || slots.some((s,i) => !acceptsLink(s,targets[i]) ||
      targets.slice(0,i).some(t => sameTarget(t,targets[i])))) brokenLink(zh);
  return doc.pages.map(page => page.map(({link,slice,...item}) => {
    if (link === undefined) return item;
    const target = targets[link];
    if (target.kind==="matrix") {
      if (!slice || target.description.kind!=="matrix") brokenLink(zh);
      const { type, parameters } = target.description;
      return {...item, kind:"matrix", matrixRef:{type,id:target.id,parameters:[...parameters],...slice}};
    }
    const columns = item.columns?.map(name => target.fields.find(f => f.title === name)!.id);
    return target.kind === "fit" ? {...item,columns,text:target.key} : {...item,columns,table:target.binding};
  }));
}
