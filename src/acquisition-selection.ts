import type { Entry, Library, Tube } from "./library";

export type AcquisitionChoice = { needle: string; selected: string; page?: number };
export const acquisitionPageSize = 128;
export const emptyChoice: AcquisitionChoice = { needle: "", selected: "" };
export const tubeId = (tube: Tube) => tube.id === "fcs" ? "FCS" : "SD " + tube.id;

export function acquisitionPage<T>(rows: T[], requested?: number, selected = -1) {
  const pages = Math.max(1, Math.ceil(rows.length / acquisitionPageSize));
  const page = Math.max(0, Math.min(pages - 1, requested ?? Math.floor(selected / acquisitionPageSize)));
  const offset = page * acquisitionPageSize;
  const visible = pages === 1 ? rows : rows.slice(offset, offset + acquisitionPageSize);
  return { visible, page, pages, offset };
}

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
  const selected = tubes.findIndex(s => s.id === choice.selected && !s.error);
  const { visible, page, pages, offset } = acquisitionPage(tubes, choice.page, selected);
  const start = visible.find(s => s.id === choice.selected && !s.error) ?? visible.find(s => !s.error);
  return { tubes, start, visible, page, pages, offset };
}

export function openAnalysis(file: Entry, tube: Tube, compute?: boolean) {
  if (tube.error || !file.samples.includes(tube)) return;
  const route = new URLSearchParams({ ncf: file.id, sd: tube.id, sha: file.digest });
  if (compute && file.samples.length===1) route.set("engine", "server");
  window.open("/?" + route.toString(), "_blank", "noopener");
}
