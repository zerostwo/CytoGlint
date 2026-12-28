import type { BatchSource, Label } from "./batch-data";
import { loadSettings, saveSettings, type BatchSettings } from "./batch-settings.ts";
import type { View } from "./batch-views";
import type { Workspace } from "./types";

// Session storage only. A project neither scans nor changes named views from a
// library or a saved acquisition. All definitions are keyed by the exact roster.
export const sessionViews = new WeakMap<object, Map<string, string>>();
const reportIds = new WeakMap<object, string>();
export function projectReportId(session: object) {
  let id = reportIds.get(session);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
    reportIds.set(session, id);
  }
  return id;
}

export function sourceLayout(source: BatchSource) {
  return source.samples.map(s => [
    s.id, s.name, s.plate, s.well,
    source.saved ? null : s.populations[0]?.measurements.map(m => m.parameter),
  ]);
}
export const viewNamespace = (layout: unknown, type: BatchSettings["type"], saved: boolean, scope?: string) =>
  JSON.stringify([1, scope, type, saved, layout]);

export function validName(name: string, views: View[], ignore?: number) {
  const n = name.trim().normalize("NFC");
  return (
    n.length > 0 &&
    n.length <= 64 &&
    !/[\x00-\x1f]/.test(n) &&
    !views.some((v, i) => i !== ignore && v.name.normalize("NFC").toLowerCase() === n.toLowerCase())
  );
}

export function checkViews(views: unknown, type: BatchSettings["type"], l: Label): View[] {
  const invalid = l("Unreadable views. Existing data was left intact.", "视图无法读取，已保留原数据。");
  const names = new Set<string>(), ids = new Set<string>();
  if (!Array.isArray(views)) throw Error(invalid);
  for (const v of views) {
    if (!v || typeof v.name !== "string" || v.settings?.type !== type || !validName(v.name, []))
      throw Error(invalid);
    if (v.uid !== undefined) {
      if (typeof v.uid !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v.uid) || ids.has(v.uid))
        throw Error(invalid);
      ids.add(v.uid);
    }
    const k = v.name.trim().normalize("NFC").toLowerCase();
    if (names.has(k)) throw Error(invalid);
    names.add(k);
  }
  return views;
}

// Project JSON and browser storage share an explicit field list. A similarly
// named field on a result, sample or nested input is not a layout property.
function fields<T extends object>(obj: T, keys: (keyof T)[]) {
  const value: Partial<T> = {};
  for (const key of keys)
    if (Object.hasOwn(obj, key)) value[key] = obj[key];
  return value;
}
const inputKeys = ["copy","gate","parameter","otherGate","metric","sampleName"] as const;
const formulaKeys = ["id","name","expression","format","decimals","grouping"] as const;
function settings(s: BatchSettings) {
  if (s.type === "table") return {
    ...fields(s, ["type","mode","autoAdd","knownSpecimens","removed","ranks","parameter","metric","query",
      "plate","gate","shown","columnOrder","excluded","only","summary","validOnly","series"]),
    copies: s.copies?.map(c => fields(c, ["id","of"])),
    aliases: s.aliases?.map(a => fields(a, ["id","name"])),
    formulas: s.formulas?.map(f => fields(f, [...formulaKeys])),
    fields: s.fields?.map(f => fields(f, [...inputKeys])),
    sort: s.sort && fields(s.sort, ["id","dir"]),
  };
  return {
    ...fields(s, ["type","plate","layout","splitWells","tubes","index","labels","values","actual"]),
    stats: s.stats.map(stat => ({
      ...fields(stat, ["hidden","metric","gate","parameter","palette","mode","low","high","threshold"]),
      fit: stat.fit && fields(stat.fit, ["mode","key","series"]),
      formula: stat.formula && fields(stat.formula, [...formulaKeys]),
      fields: stat.fields?.map(f => fields(f, [...inputKeys])),
    })),
  };
}
export function serializeViews(views: View[]) {
  return JSON.stringify(views.map(view => ({ uid:view.uid, name:view.name, settings:settings(view.settings) })));
}

// Standalone tables in sample reports use the same project identity as named
// tables. Opening a report alone must not add a view to an otherwise empty file.
const independentLayouts = new WeakMap<object, string>();
export function retainReportIdentity(session: object, source: BatchSource, id: string) {
  if (source.saved || source.id !== "workspace" || !source.samples.length || reportIds.get(session) !== id) return;
  const previous = independentLayouts.get(session);
  independentLayouts.set(session, viewNamespace(sourceLayout(source), "table", false));
  // The editor validates the complete project size during the same transaction.
  return () => {
    if (previous) independentLayouts.set(session, previous);
    else independentLayouts.delete(session);
  };
}

export function projectViews(session: object, workspace: Workspace) {
  const store = sessionViews.get(session);
  if (!store?.size && !independentLayouts.has(session)) return;
  const layout = workspace.samples.map(s => [
    s.id, s.name, s.location?.plate ?? "", s.location?.well ?? "", s.channels.map(c => c.name),
  ]);
  const key = viewNamespace(layout, "table", false);
  const independent = independentLayouts.get(session) === key;
  const table = store?.get(key);
  const heat = store?.get(viewNamespace(layout, "heat", false));
  if (!table && !heat && !independent) return;
  return {
    version: 1,
    roster: layout.map(row => row.slice(0,4)),
    ...(table && { table: JSON.parse(table) }),
    ...((table || independent) && { reportId: projectReportId(session) }),
    ...(independent && { independent: true }),
    ...(heat && { heat: JSON.parse(heat) }),
  };
}

type Archive = { version?: unknown; roster?: unknown; table?: unknown; heat?: unknown; reportId?: unknown; independent?: unknown };

// Restore an unopened project only. A deletion undo uses the original session,
// which already owns its layouts. Never overwrite a concurrent open editor.
export function restoreProjectViews(
  session: object, source: BatchSource, value: unknown, l: Label,
) {
  if (value === undefined) return 0;
  if (!value || typeof value !== "object" || source.saved || source.id !== "workspace") return 1;
  const data = value as Archive;
  const layout = sourceLayout(source);
  if (data.version !== 1 || !layout.length || JSON.stringify(data.roster) !== JSON.stringify(layout.map(r=>r.slice(0,4))))
    return 1;
  const independent = data.independent === true;
  if (!independent && data.table === undefined && data.heat === undefined) return 1;
  if (independent && (reportIds.has(session) || sessionViews.has(session))) return 1;
  const id = typeof data.reportId === "string" && /^[a-f0-9]{64}$/.test(data.reportId) ? data.reportId : undefined;
  const store = sessionViews.get(session) ?? new Map<string,string>();
  let skipped = 0;
  for (const type of ["table","heat"] as const) {
    if (data[type] === undefined) continue;
    try {
      const key = viewNamespace(layout,type,false);
      if (store.has(key)) throw Error();
      // Ambiguous identities invalidate the list. A deleted population or a
      // missing fit, however, should not prevent unrelated views from opening.
      const views = checkViews(data[type],type,l);
      if (!views.length || (type === "table" && !id)) throw Error();
      const accepted: View[] = [];
      for (const v of views) {
        try {
          const validated = loadSettings(saveSettings(source, v.settings), source, type, l);
          accepted.push({ uid: v.uid, name: v.name, settings: validated });
        } catch {
          skipped++;
        }
      }
      if (!accepted.length) continue;
      if (type === "table" && id) reportIds.set(session, id);
      store.set(key,serializeViews(accepted));
    } catch {
      skipped++;
    }
  }
  // Without named views, restore only the opaque project identity. The report
  // still checks its own gate and channel schema before resolving any rows.
  if (independent && data.table === undefined) {
    if (id) reportIds.set(session, id);
    else skipped++;
  }
  if (independent && id) retainReportIdentity(session, source, id);
  if (store.size) sessionViews.set(session,store);
  return skipped;
}
