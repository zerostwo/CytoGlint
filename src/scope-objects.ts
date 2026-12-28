import type { Sample } from "./types";
import type { ReportSelection } from "./report-objects";
import type { ReportItem } from "./report-layout";
import type { LinkSlot, LinkTarget } from "./report-link";
import { exportReportObjects, importReportObjects, reportObjectSlots } from "./report-transfer.ts";

// Each tube uses the same checked portable references as a sample report.
// A separate sequence preserves mixed owners, page breaks and stacking order.
const format = "flowforge-report-objects-v3";
const fileFormat = "flowforge-report-objects-v4";
const free = (item: ReportItem) => ["box", "line", "vertical", "picture"].includes(item.kind);
const limit = 16_000_000;
type Part = { id: string; name: string; index: number; raw: string; slots: LinkSlot[] };
export type ObjectPlan = { fileOnly?:boolean; parts: Part[]; order: number[][] };
type WirePart = { name: string; index: number; objects: { pages: ReportItem[][] } };

function check(ok: unknown, zh: boolean): asserts ok {
  if (!ok) throw Error(zh ? "请检查对象模板、来源和大小（最多 16 MB）。"
    : "Check the object template, sources and size (16 MB maximum).");
}
function validatePages(pages: ReportItem[][] | number[][], zh: boolean) {
  check(Array.isArray(pages) && pages.length && pages.length <= 200 &&
    pages.every(p => Array.isArray(p) && p.length <= 120) && pages[0].length && pages.at(-1)?.length, zh);
}
export function isScopeObjects(raw: string) {
  const value=JSON.parse(raw)?.format;
  return value === format || value === fileFormat;
}

export function objectPlan(raw: string, zh: boolean): ObjectPlan {
  check(raw.length <= limit && new TextEncoder().encode(raw).length <= limit, zh);
  const file = JSON.parse(raw);
  const fileOnly=file?.format===fileFormat;
  if (!fileOnly && file?.format !== format) {
    const slots = reportObjectSlots(raw, zh);
    validatePages(file.pages, zh);
    return { parts: [{ id:"0", name:"", index:0, raw, slots }], order: file.pages.map((p: ReportItem[])=>p.map(()=>0)) };
  }
  const order: number[][] = file.order;
  validatePages(order,zh);
  const groups: WirePart[] = file.groups;
  check(Object.keys(file).length === 3 && Array.isArray(groups) && groups.length && groups.length <= 24000, zh);
  const sizes = groups.map(()=>0);
  for (const i of order.flat()) {
    check(Number.isInteger(i) && i >= 0 && i < sizes.length, zh);
    sizes[i]++;
  }
  const parts = groups.map((g,i) => {
    check(g && Object.keys(g).length === 3 && Number.isSafeInteger(g.index) && g.index >= 0 &&
      (!i || g.index > groups[i-1].index) && typeof g.name === "string" &&
      g.name.trim() && g.name.length <= 5000 && g.objects, zh);
    validatePages(g.objects.pages,zh);
    const items = g.objects.pages.flat();
    check(items.length === sizes[i] && items.every(item => item && item.ownerId === undefined &&
      !item.matrixRef && item.kind !== "audit") && items.some(item => !free(item)), zh);
    const part = JSON.stringify(g.objects);
    return { id: String(i), name: g.name, index:g.index, raw:part, slots:reportObjectSlots(part,zh,fileOnly) };
  });
  check(fileOnly===parts.some(p=>p.slots.some(s=>s.description.kind==="matrix")),zh);
  return { parts, order, fileOnly };
}

export function exportScopeObjects(
  pick: ReportSelection, landscape: boolean, members: Sample[], zh: boolean,
  links: (s: Sample) => LinkTarget[], file=false,
) {
  validatePages(pick.rows, zh);
  const all = pick.rows.flat();
  if (all.some(i => i.kind === "audit"))
    throw Error(zh ? "请取消选择审计表。审计记录仅属于原文件。" : "Deselect the audit tables. Audit records belong to their file.");
  const fileOnly = all.some(i=>i.matrixRef);
  check(!fileOnly || file, zh);
  const owners = new Set(all.filter(i => !free(i)).map(i => i.ownerId));
  check(members.length && new Set(members.map(s=>s.id)).size === members.length,zh);
  if (!owners.size) return exportReportObjects(pick,landscape,members[0],zh);
  const sources = members.map((s,index)=>({s,index})).filter(({s})=>owners.has(s.id));
  if (sources.length !== owners.size)
    throw Error(zh ? "报告中有找不到的来源样本。" : "A report source is missing.");
  const ids = new Map(sources.map(({s},i)=>[s.id,i]));
  const chunks: ReportItem[][] = sources.map(()=>[]);
  const order = pick.rows.map(page => page.map(item => {
    const { ownerId, ...rest } = item;
    const i = free(item) ? 0 : ids.get(ownerId!);
    check(i !== undefined && (free(item) ? !ownerId : !!ownerId),zh);
    chunks[i].push(rest);
    return i;
  }));
  const groups = sources.map(({s,index},i) => {
    const items = chunks[i];
    const rows: ReportItem[][] = [];
    for (let n=0;n<items.length;n+=120) rows.push(items.slice(n,n+120));
    const targets = items.some(t=>t.matrixRef || t.kind==="table" || t.kind==="fit") ? links(s) : [];
    const data = exportReportObjects({ rows, page:0, first:items[0].id },landscape,s,zh,targets,fileOnly);
    return { name:s.display_name || s.name || (zh ? "样本 " : "Sample ") + (index+1), index, objects: JSON.parse(data) };
  });
  const raw = JSON.stringify({format:fileOnly ? fileFormat : format,groups,order});
  objectPlan(raw,zh);
  return raw;
}

export function resolveScopeObjects(
  plan: ObjectPlan, members: Sample[], picks: {id:string; links:LinkTarget[]}[], scoped: boolean, zh:boolean, file=false,
): ReportSelection {
  if (plan.fileOnly && (!file || !scoped))
    throw Error(zh ? "请在文件报告中插入自动补偿矩阵。" : "Insert auto compensation in a file report.");
  check(plan.parts.length === picks.length && (scoped || picks.length === 1), zh);
  const byId = new Map(members.map(s=>[s.id,s]));
  check(byId.size === members.length && members.length, zh);
  const used = new Set<string>();
  const groups = plan.parts.map((part,i) => {
    const target = byId.get(picks[i].id);
    if (!target || target.id.startsWith("@unavailable:"))
      throw Error(zh ? "请为每个来源选择目标样本。" : "Choose a target sample for each source.");
    if (used.has(target.id)) throw Error(zh ? "目标管重复，请分别选择。" : "Target used twice. Choose different samples.");
    used.add(target.id);
    try {
      const data = importReportObjects(part.raw,target,zh,picks[i].links,!!plan.fileOnly);
      return data.rows.flat().map(item => scoped && !free(item) ? { ...item, ownerId:target.id } : item);
    } catch (e) {
      throw Error("#" + (part.index+1) + " · " + part.name + " · " + (e as Error).message);
    }
  });
  const cursor = groups.map(()=>0);
  const rows = plan.order.map(page => page.map(i => {
    const item = groups[i]?.[cursor[i]++];
    check(item,zh);
    return item;
  }));
  check(groups.every((g,i)=>g.length===cursor[i]),zh);
  return {rows, first:rows[0][0].id, page:0};
}
