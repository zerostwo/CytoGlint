import type { mergeDestinations } from "./merge-target";
import type { PlannedWell } from "./plate-plans";
import { ownerKey } from "./work-list.ts";

// Resolve the same displayed specimen number/path for both preview dialogs.
// A planned tube may belong to a future specimen with no node ID yet.
export function plateTemplateOwner(
  { specimens, groups }: ReturnType<typeof mergeDestinations>,
  numbers: ReadonlyMap<string, string>,
) {
  const bySample = new Map(specimens.flatMap(s => s.node.sample_ids.map(id => [id, s.node.id] as const)));
  const byId = new Map([...specimens, ...groups].map(s => [s.node.id, s.path]));
  return (sampleId: string, planned?: PlannedWell) => {
    const id = planned ? planned.specimen_id : bySample.get(sampleId);
    const path = id ? byId.get(id) :
      [planned?.parent_id && byId.get(planned.parent_id), planned?.specimen_name].filter(Boolean).join(" / ");
    const owner = id ? { specimen_id: id } : planned;
    const number = owner && numbers.get(ownerKey(owner));
    return [number && "#" + number, path].filter(Boolean).join(" · ");
  };
}
