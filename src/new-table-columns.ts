import type { BatchSource, Column, Mode } from "./batch-data";

// Initial worksheet layout only. Preserve the schema, saved table IDs and
// the separate, uneditable NCF layout. Do not conflate project numbering
// with the optional specimen number in an acquisition's original metadata.
export function newTableColumns(columns: Column[], source: BatchSource, mode: Mode): Column[] {
  if (source.saved || mode === "channels" || mode === "gates") return columns;
  const specimen = mode === "specimens";
  const fit = mode === "cycle" || mode === "proliferation";
  const project = specimen || source.samples.some(s => !!s.projectSpecimenNo);
  const lead = [
    project ? "projectSpecimenNo" : "specimenNo",
    "group",
    ...(specimen ? [] : ["sample"]),
    specimen ? "specimenTime" : "time",
    ...(fit ? ["fitPlot", "gate", "parameter"] : mode === "rows" ? ["gate"] : []),
  ];
  const byId = new Map(columns.map(c => [c.id, c]));
  const first = lead.flatMap(id => {
    const column = byId.get(id);
    return column ? [{ ...column, hidden:false }] : [];
  });
  const optional = new Set(["projectSpecimenNo", "specimenNo", "sample", "id", "specimenId",
    "well", "plate", "members", "fitId"]);
  // Ungrouped imports may have no specimen information. Leave the event
  // total in view so those tables still have a numeric statistic.
  if (mode !== "samples" || source.samples.some(s => s.group)) optional.add("events");
  const rest = columns.filter(c => !lead.includes(c.id)).map(c =>
    optional.has(c.id) || (specimen && c.id.startsWith("gate:")) ? { ...c, hidden:true } : c);
  return [...first, ...rest];
}
