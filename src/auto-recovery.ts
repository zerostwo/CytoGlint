import type { ExperimentNode, Sample, Workspace } from "./types";
import { controlScope, type CompensationAction } from "./compensation-tree.ts";
import { sampleIsSpectral } from "./experiment-hierarchy.ts";

export type AutoRecovery = {
  mode: "resume" | "refresh";
  owner: "sample" | "donor" | "aggregate";
  id: string;
  name: string;
  specimen?: string;
  rows: { id: string; parameters: string[] }[];
  disabled: boolean;
  reason?:string | null;
};

export function manualRows(s: Sample) {
  const donor = s.ordinary_control;
  return donor ? (donor.manual ? donor.owned_parameters : []) : (s.auto_compensation?.manual_parameters ?? []);
}
export function tubeName(s:Sample) {
  return [s.location?.well, s.display_name || s.name, s.id].filter(Boolean).join(" · ");
}

export function autoRecovery(w: Workspace, sample?: Sample, node?: ExperimentNode): AutoRecovery | undefined {
  const control=node?.control;
  if (node && control?.kind === "ordinary_specimen") {
    const group=w.ordinary_specimens?.find(g=>g.id===control.specimen_id && g.config.node_id===node.id);
    if (!group?.donors.length) return;
    const unavailable = group.donors.find(d=>d.status !== "valid" || !d.automatic_model);
    const manual = group.donors.filter(d=>d.manual);
    const refresh = !!unavailable || !group.automatic_aggregate;
    return {
      mode:refresh?"refresh":"resume",owner:"aggregate",id:group.id,specimen:group.id,name:node.name,
      disabled:!refresh&&!manual.length, reason:unavailable?.error,
      rows:group.donors.map(d=>({id:d.sample_id,parameters:d.manual?d.owned_parameters:[]})),
    };
  }
  const s = control?.kind==="ordinary" ? w.samples.find(t=>t.id===control.source_id) : sample;
  if (!s || sampleIsSpectral(s) || s.fcs_detector_spectral) return;
  const donor = s.ordinary_control;
  const plan = donor ?? s.auto_compensation;
  if (!plan || (!donor && s.auto_compensation?.input.target_sample_id!==s.id)) return;
  const parameters=manualRows(s);
  const refresh=plan.status!=="valid" || !plan.automatic_model;
  const group=donor&&w.ordinary_specimens?.find(g=>g.id===donor.specimen_id);
  // Refresh for one invalid donor is specimen-wide. Confirm that exact scope.
  if (donor && !group?.donors.some(d=>d.sample_id===s.id)) return;
  return {
    mode:refresh?"refresh":"resume",owner:donor?"donor":"sample",id:s.id,specimen:donor?.specimen_id,
    name:tubeName(s),reason:plan.error,
    disabled:!!s.compensation_source_id || !!s.ordinary_source || (!refresh&&!parameters.length),
    rows:refresh && group ? group.donors.map(d=>({id:d.sample_id,parameters:d.manual?d.owned_parameters:[]})) : [{id:s.id,parameters}],
  };
}

// These existing links and saved control recipes can follow the current
// edit even if no NEW group links are requested. Include transitive users.
export function autoDependents(w: Workspace, ids: string[]) {
  const sources = new Set(ids);
  const dependents=new Set<string>();
  let changed=true;
  while (changed) {
    changed=false;
    const specimens=new Set(w.samples.flatMap(s=>sources.has(s.id)&&s.ordinary_control?[s.ordinary_control.specimen_id]:[]));
    for (const s of w.samples) {
      if (sources.has(s.id)) continue;
      const plan=s.auto_compensation?.input;
      if ((s.compensation_source_id&&sources.has(s.compensation_source_id))
        || (s.ordinary_source&&specimens.has(s.ordinary_source.specimen_id))
        || plan?.controls.some(c=>sources.has(c.sample_id))
        || (plan?.universal_negative&&sources.has(plan.universal_negative.sample_id))) {
        dependents.add(s.id);
        sources.add(s.id);
        changed=true;
      }
    }
  }
  return w.samples.filter(s=>dependents.has(s.id));
}

// Only existing compensation controls can offer a new group link. Publication
// is scoped by the engine, link-only mode explicitly lists unlinked recipients.
export function afterAutoLink(w: Workspace, id: string): CompensationAction | undefined {
  const source=w.samples.find(s=>s.id===id);
  if (!source?.compensation_control || source.compensation_source_id || source.ordinary_source || source.ordinary_control || sampleIsSpectral(source) || source.fcs_detector_spectral) return;
  const control=w.experiment_hierarchy?.nodes.find(n=>n.control?.kind==="ordinary" && n.control.source_id===id);
  if (w.explicit_experiment_hierarchy && !control) return;
  const scope=controlScope(w,id);
  const publish=w.explicit_experiment_hierarchy&&!control?.scope_enabled;
  const linked=new Set(w.samples.filter(s=>s.compensation_source_id===id).map(s=>s.id));
  const ids=publish?scope:scope.filter(t=>!linked.has(t));
  if (!publish&&!ids.length) return;
  return {kind:publish?"publish":"link",source:id,ids,sourceSaved:true};
}

// Validate the membership before showing gain evidence or enabling Apply.
// Only the engine decides eligibility. Submitting the original preview token
// binds the membership and all control definitions to this workspace.
export function groupPreviewIds(w: Workspace, target: Sample, group: import("./auto-compensation-types").AutoGroupPreview) {
  if(!group.base || group.source_id!==target.id || w.active_id!==target.id ||
     group.registered!==!!target.compensation_control) return;
  const seen = new Set([target.id]);
  const known = new Set(w.samples.map(s=>s.id));
  for(const id of [...group.excluded,...group.following,...group.rows.map(r=>r.sample_id)]){
    if(seen.has(id)||!known.has(id))return;
    seen.add(id);
  }
  if(group.rows.some(r=>r.blocked===null&&r.link_after!==target.id))return;
  return [...group.following,...group.rows.map(r=>r.sample_id)];
}
