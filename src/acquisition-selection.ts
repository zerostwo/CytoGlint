import type { Entry, Library, Tube } from "./library";

export type AcquisitionChoice = { needle: string; selected: string };
export const emptyChoice: AcquisitionChoice = { needle: "", selected: "" };
export const tubeId = (tube: Tube) => tube.id === "fcs" ? "FCS" : "SD " + tube.id;

// A filter can temporarily hide the explicit choice. Never launch a hidden
// record, but retain the user's choice when the filter is cleared.
export function acquisitionList(file: Entry, lib: Pick<Library, "edits">, choice: AcquisitionChoice) {
  const query = choice.needle.trim().toLowerCase();
  let tubes = file.samples;
  if (query) {
    const edits = new Map<string, Library["edits"][number]>();
    for (const edit of lib.edits) {
      if (edit.id === file.id && !edits.has(edit.sample)) edits.set(edit.sample, edit);
    }
    const group = edits.get("file")?.data.group;
    tubes = file.samples.filter(s => {
      const edit = edits.get(s.id);
      return [
        s.name, edit?.displayName, tubeId(s), ...(s.channels ?? []), ...(s.labels ?? []),
        edit?.data.group || group, ...Object.values(edit?.data ?? {}),
      ].join(" ").toLowerCase().includes(query);
    });
  }
  const start = tubes.find(s => s.id === choice.selected && !s.error) ?? tubes.find(s => !s.error);
  return { tubes, start };
}

export function openAnalysis(file: Entry, tube: Tube, compute?: boolean) {
  if (tube.error || !file.samples.includes(tube)) return;
  const route = new URLSearchParams({ ncf: file.id, sd: tube.id, sha: file.digest });
  if (compute && file.samples.length===1) route.set("engine", "server");
  window.open("/?" + route.toString(), "_blank", "noopener");
}
