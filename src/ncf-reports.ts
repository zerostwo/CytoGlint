import type { Acquisition, Snapshot } from "./ncf-data";
import type { ComputeSource } from "./compute";
import type { Sample, Workspace } from "./types";
import { singleReportName } from "./report-batch.ts";

export type WellMerge = "sample" | "group" | "file";
export type WellOutput = { filename: string; wells: Acquisition[] };
const caption = (t: Acquisition) => t.well + " · SD " + t.id;
export const wellName = (t: Acquisition) => caption(t) + " · " + t.name;

export function reportWells(s?: Snapshot) {
  if (!s?.library?.compute || !/^[a-f0-9]{64}$/.test(s.library.key) || !/^[a-f0-9]{64}$/.test(s.sha))
    return [];
  const wells = s.samples;
  if (wells.length < 2 || new Set(wells.map(t => t.id)).size !== wells.length ||
      wells.some(t => !/^[0-9]{1,19}$/.test(t.id) || !t.well || !t.spec?.plate)) return [];
  return wells.filter(t => t.plots.length && t.events > 0);
}

// NCF SD (acquisition), not the transient s1 in a single-well session, is
// the report identity. Group *names* are the only grouping in this snapshot.
export function wellPlan(s: Snapshot, chosen: ReadonlySet<string>, merge: WellMerge,
  prefix: boolean, date: Date): WellOutput[] {
  const buckets = new Map<string, Acquisition[]>(), names = new Set<string>();
  for (const t of reportWells(s)) {
    if (!chosen.has(t.id)) continue;
    const key = merge === "file" ? "file" : merge === "group" && t.group ? "group:" + t.group : "sd:" + t.id;
    const list = buckets.get(key) ?? [];
    list.push(t);
    buckets.set(key, list);
  }
  return Array.from(buckets.values(), wells => {
    const t = wells[0];
    const label = merge === "file" ? s.name.replace(/\.ncf$/i, "") :
      merge === "group" && t.group ? t.group :
      [t.well, "SD"+t.id, prefix && t.group, t.name].filter(Boolean).join("_");
    const base = singleReportName(label, date);
    let filename = base, i = 1;
    while (names.has(filename.toLowerCase())) filename = base.slice(0, -4) + "_" + (++i) + ".pdf";
    names.add(filename.toLowerCase());
    return {filename,wells};
  });
}

// Check the engine's re-derived original against the selected SD before
// accepting any drawings, fields or counts. Saved gate counts are not used.
export function verifiedReportSample(w: Workspace, t: Acquisition, zh: boolean): Sample {
  const fail = () => Error(zh ? "原始孔与报告数据不一致" : "Original well and report data differ");
  const s = w.samples[0];
  if (w.samples.length !== 1 || !s?.id || w.active_id !== s.id ||
      s.name !== t.name+" · "+t.well+" · SD "+t.id || s.location?.well !== t.well ||
      s.location?.plate !== t.spec.plate || s.events !== t.events ||
      [s.source_original_channels ?? s.original_channels, s.channels].some(channels =>
        channels.length !== t.channels.length || channels.some((c,i) => c.name !== t.channels[i])) ||
      s.plots.length !== t.plots.length || s.gates.length !== t.gates.length) throw fail();
  const owner = (id:number) => "ncf-"+t.id+"-p"+id;
  const gate = (id:number) => "ncf-"+t.id+"-g"+id;
  const plots = new Map(s.plots.map(p=>[p.id,p]));
  const gates = new Map(s.gates.map(g=>[g.id,g]));
  if (plots.size !== s.plots.length || gates.size !== s.gates.length) throw fail();
  for (const p of t.plots) {
    const found = plots.get(owner(p.plotId));
    if (!found || found.name !== p.name || found.population_gate_id !== (p.gateId ? gate(p.gateId) : null) ||
        t.channels[found.settings.x] !== p.x.name || t.channels[found.settings.y] !== p.y.name) throw fail();
  }
  for (const g of t.gates) {
    const found = gates.get(gate(g.id));
    if (!found || found.name !== g.name || found.owner_plot_id !== owner(g.plotId) ||
        found.parent_id !== (g.parentId ? gate(g.parentId) : null)) throw fail();
  }
  const views = new Set<string>();
  for (const v of w.plot_views) {
    if (v.sample_id !== s.id || !plots.has(v.id) || views.has(v.id) ||
        (v.data.sample_id != null && v.data.sample_id !== s.id) ||
        (v.data.plot_id != null && v.data.plot_id !== v.id) ||
        v.gates.some(g=>!gates.has(g.id))) throw fail();
    views.add(v.id);
  }
  return s;
}

type TemporaryWell = {session: string; open: (source: ComputeSource) => Promise<Workspace>};
export async function readWell<T>(s: Snapshot, t: Acquisition, engine: TemporaryWell, signal: AbortSignal,
  zh: boolean, render: (w: Workspace, sample: Sample) => Promise<T>, release: (id:string)=>Promise<void>) {
  if (engine.session || !reportWells(s).includes(t)) throw Error("Invalid well");
  signal.throwIfAborted();
  try {
    // Do not abort fetch(open) before its session header arrives. The owner
    // must receive and release the new ID even after the dialog closes.
    const w = await engine.open({key:s.library!.key,sha:s.sha,sd:t.id});
    signal.throwIfAborted();
    const sample = verifiedReportSample(w,t,zh);
    const pages = await render(w,sample);
    signal.throwIfAborted();
    return pages;
  } finally {
    if (/^[a-f0-9]{32}$/.test(engine.session)) await release(engine.session);
  }
}
