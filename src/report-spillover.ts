import { formatNumber } from "./display-number.ts";
import { reportItem, sheetSize, type ReportItem, type MatrixRef } from "./report-layout.ts";
import type { LinkTarget } from "./report-link";
import type { ReportTable } from "./report-assets";
import type { NamedOrdinaryMatrix } from "./ordinary-specimen-types";
import type { Sample, Workspace } from "./types";

// Coefficients in both engines are fractions indexed by receiver, then source.
// Reports and the compensation editor show sources down the left, in percent.
type Source = {
  type: MatrixRef["type"];
  id: string;
  ownerId: string;
  name: string;
  edited: boolean;
  current: NamedOrdinaryMatrix;
  calculated: NamedOrdinaryMatrix;
};
const named = (s: Sample, state: Sample["compensation_state"]) =>
  state?.method === "compensation" ? {
    parameters: state.channels.map(i => s.original_channels?.[i]?.name),
    matrix: state.matrix,
  } : null;
function valid(model: NamedOrdinaryMatrix | null): model is NamedOrdinaryMatrix {
  if (!model) return false;
  const {parameters, matrix} = model;
  const n = parameters.length;
  return n > 0 && n <= 1000 && new Set(parameters).size === n &&
    parameters.every(p => typeof p === "string" && !!p.trim() && p.length <= 1024) &&
    matrix.length === n && matrix.every(row =>
      row.length === n && row.every(v => Number.isFinite(v) && Number.isFinite(v * 100)));
}
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

// A registered control group contributes one aggregate, not a row per
// linked sample, nor a partial matrix from an individual donor.
export function spilloverSources(w: Workspace, samples = w.samples) {
  const sources: Source[] = [];
  const eligible = new Map(samples.map(s => [s.id, s]));
  const groups = w.ordinary_specimens ?? [];
  let missing = 0;
  function add(type: MatrixRef["type"], id: string, ownerId: string, name: string,
               current: NamedOrdinaryMatrix | null, calculated: NamedOrdinaryMatrix | null, edited: boolean) {
    if (!valid(current) || !valid(calculated) || !same(calculated.parameters, current.parameters)) {
      missing++;
      return;
    }
    const changed = current.matrix.some((row,i) =>
      row.some((value,j) => value !== calculated.matrix[i][j]));
    sources.push({type,id,ownerId,name,current,calculated,edited: edited || changed});
  }
  for (const group of groups) {
    const nodes = w.experiment_hierarchy?.nodes.filter(n => n.id === group.config.node_id);
    const controls = group.config.controls;
    const node = nodes?.[0];
    if (nodes?.length !== 1 || node?.kind !== "specimen" ||
        groups.filter(g => g.id === group.id || g.config.node_id === node.id).length !== 1 ||
        !controls.length || group.donors.length !== controls.length ||
        new Set(controls.map(c => c.sample_id)).size !== controls.length ||
        controls.some(c => !node.sample_ids.includes(c.sample_id) ||
          eligible.get(c.sample_id)?.ordinary_control?.specimen_id !== group.id ||
          !group.donors.some(d => d.sample_id === c.sample_id && d.specimen_id === group.id &&
            d.parameter === c.parameter && d.status === "valid"))) {
      missing++;
      continue;
    }
    add("specimen", group.id, controls[0].sample_id, node.name, group.aggregate,
      group.automatic_aggregate, group.donors.some(d => d.manual));
  }
  for (const s of samples) {
    const auto = s.auto_compensation;
    if (!auto || s.ordinary_control) continue;
    if (auto.status !== "valid" || auto.input.target_sample_id !== s.id ||
        samples.filter(t => t.id === s.id).length !== 1) {
      missing++;
      continue;
    }
    add("sample", s.id, s.id, s.name, named(s, s.compensation_state), named(s, auto.automatic_model),
      auto.manual_parameters.length > 0);
  }
  return {sources, missing: missing || (sources.length ? 0 : 1)};
}

// Only the local catalog has identifiers. The template carries the ordered
// detector names and requires a fresh choice from the destination file.
export function spilloverLinks(sources: Source[], ownerId: string, zh: boolean): LinkTarget[] {
  return sources.filter(s => s.ownerId===ownerId).map(s => ({
    kind:"matrix", ownerId, id:s.id, fields:[],
    label:[s.type==="sample" ? (zh ? "样本" : "Sample") : (zh ? "标本" : "Specimen"),s.name].join(" · "),
    description:{kind:"matrix",type:s.type,name:s.name,parameters:[...s.current.parameters]},
  }));
}

export function spilloverLabel(source: Source, calculated: boolean, zh: boolean) {
  const state = calculated ? (zh ? "计算值" : "Calculated")
    : source.edited ? (zh ? "已调整" : "Adjusted") : (zh ? "当前" : "Current");
  const kind = source.type === "specimen" ? (zh ? "标本" : "Specimen") : (zh ? "样本" : "Sample");
  return (zh ? "自动补偿 (%)" : "Auto compensation (%)") + " · " + kind + " " + source.name + " · " + state;
}

export function spilloverTable(source: Source, calculated: boolean, zh: boolean,
                               first = 0, count = source.current.parameters.length): ReportTable {
  return percentageTable(calculated ? source.calculated : source.current,
    spilloverLabel(source,calculated,zh),zh,first,count);
}

// Check menu eligibility without formatting every cell of every matrix.
export function hasSampleMatrix(s: Sample) {
  return valid(named(s, s.compensation_state));
}

export function sampleMatrixTable(s: Sample, zh: boolean): ReportTable | undefined {
  const model = named(s,s.compensation_state);
  if (!valid(model)) return;
  return percentageTable(model,zh ? "样本补偿 (%)" : "Sample compensation (%)",zh,0,model.parameters.length);
}

function percentageTable({parameters,matrix}: NamedOrdinaryMatrix, name: string, zh: boolean,
                         first: number, count: number): ReportTable {
  const columns = parameters.slice(first, first + count);
  const rows = parameters.map((label, i) => [
    label, ...columns.map((_, j) => matrix[first + j][i] * 100),
  ]);
  return {
    name,
    columns: [zh ? "来源 → 接收" : "Source → Target", ...columns],
    rows: rows.map(row => row.map(v => typeof v === "number" ? formatNumber(v,2) : v)),
    raw: rows.map(row => row.map(String)),
  };
}

// Store only stable source and channel identities. Re-read all numerical
// values on every render, including after editing a saved compensation.
export function spilloverSource(sources: Source[], item: ReportItem) {
  const ref = item.matrixRef;
  if (!ref || item.start>=ref.parameters.length) return;
  const source = sources.find(s => s.type === ref.type && s.id === ref.id && s.ownerId === item.ownerId);
  if (source && same(source.current.parameters,ref.parameters)) return source;
}
export function boundSpillover(sources: Source[], item: ReportItem, zh: boolean) {
  const ref = item.matrixRef;
  const source = spilloverSource(sources,item);
  if (ref && source) return spilloverTable(source,ref.calculated,zh,ref.first,ref.count);
}

export function spilloverItems(source: Source, calculated: boolean, landscape: boolean) {
  const sheet = sheetSize(landscape);
  const width = sheet.w - 48;
  const cols = Math.floor((width - 126) / 86);
  const rows = Math.floor((sheet.h - 148) / 20);
  const n = source.current.parameters.length;
  const items: ReportItem[] = [];
  for (let first = 0; first < n; first += cols) {
    const count = Math.min(n - first, cols);
    for (let start = 0; start < n; start += rows) {
      const limit = Math.min(rows,n-start);
      items.push(reportItem("matrix",{
        x:24, y:50, w:width, h:52+20*limit, size:11, start,limit,ownerId:source.ownerId,
        matrixRef:{type:source.type,id:source.id,parameters:source.current.parameters,calculated,first,count},
      }));
    }
  }
  return items;
}
