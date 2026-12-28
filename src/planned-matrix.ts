import type { Channel, CompensationState, Sample } from "./types";
import type { SampleDetail } from "./sample-details";
import { parameterGain } from "./ordinary-gain-check.ts";

type Parameter = Channel & ReturnType<ReturnType<typeof parameterGain>>;
// No sample ids, raw keywords, display aliases, controls or calculated columns.
export type PlannedMatrix = { parameters: Parameter[]; matrix: number[][] };
export type MatrixBinding = {
  unavailable?: "source" | "channel" | "gain" | "protected" | "already" | "file";
  parameter?: string;
  indices?: number[];
  replace?: boolean;
  unknown?: boolean;
};
const gainFields = ["gain","amplifier","voltage","linear","detector"] as const;
const short = (x: unknown) => typeof x === "string" && x.length <= 256 && !/[\u0000-\u001f\u007f]/.test(x);
const canonical = (s:string) => s.trim().normalize('NFC').toUpperCase();

export function validPlannedMatrix(raw: unknown): raw is PlannedMatrix {
  const m = raw as PlannedMatrix;
  if (!m || typeof m !== 'object' || Object.keys(m).length !== 2 || !Array.isArray(m.parameters) ||
      !Array.isArray(m.matrix) || m.parameters.length !== m.matrix.length ||
      m.parameters.length < 2 || m.parameters.length > 128) return false;
  const names = new Set<string>();
  for (const c of m.parameters) {
    if (!c || !short(c.name) || !canonical(c.name) || names.has(canonical(c.name)) ||
        !short(c.label) || !(c.range > 0 && Number.isFinite(c.range)) ||
        Object.keys(c).some(k => !["name","label","range",...gainFields].includes(k)) ||
        (c.detector !== undefined && (!short(c.detector) || !c.detector)) ||
        (c.linear !== undefined && typeof c.linear !== 'boolean') ||
        (c.voltage !== undefined && !Number.isFinite(c.voltage)) ||
        [c.gain,c.amplifier].some(v => v !== undefined && !(Number.isFinite(v) && v > 0))) return false;
    names.add(canonical(c.name));
  }
  return m.matrix.every((row,i) => Array.isArray(row) && row.length === m.parameters.length &&
    row.every((v,j) => Number.isFinite(v) && (i === j ? v === 1 : v >= 0 && v <= 8)));
}

function independent(sample: Sample) {
  return !sample.compensation_source_id && !sample.effective_compensation_source_id &&
    !sample.ordinary_source && !sample.ordinary_control && !sample.compensation_control &&
    !sample.auto_compensation && !sample.reference_spectra && !sample.spectral_control &&
    !sample.control_gate_groups?.length && !sample.fcs_only_unmixed && !sample.fcs_detector_spectral &&
    !sample.compensation_palette && !sample.plots.some(p => p.kind === "spectrum");
}
function index(sample: Sample, name: string) {
  const key = canonical(name);
  const matches = sample.original_channels.map((c,i) => canonical(c.name) === key ? i : -1).filter(i => i >= 0);
  const i = matches[0];
  return matches.length === 1 && sample.original_channels[i].name === name &&
    !Object.hasOwn(sample.unavailable_channels ?? {}, i) ? i : -1;
}
export function copyPlannedMatrix(sample: Sample, detail: SampleDetail): PlannedMatrix {
  const m = sample.compensation_state;
  if (!m || m.method !== 'compensation' || !independent(sample) || detail.sample_id !== sample.id ||
      sample.compensation_copy?.can_copy === false || detail.merge_sources?.length ||
      m.weights || m.event_weight_models || m.source_channels || m.residual_matrix || m.residual_full_matrix ||
      m.spectral_background || m.spectral_bases)
    throw Error("Unsupported matrix");
  const gain = parameterGain(sample, detail);
  const parameters = m.channels.map(i => {
    const c = sample.original_channels[i];
    if (!c || !Number.isInteger(i) || index(sample,c.name) !== i) throw Error("Ambiguous parameter");
    return { name:c.name, label:c.label, range:c.range, ...gain(c.name) };
  });
  const result = { parameters, matrix:m.matrix.map(row => row.slice()) };
  if (!validPlannedMatrix(result)) throw Error("Invalid matrix");
  return result;
}
export function bindPlannedMatrix(m:PlannedMatrix, target:Sample, detail:SampleDetail): MatrixBinding {
  if (!validPlannedMatrix(m) || detail.sample_id !== target.id) return { unavailable:"source" };
  const previous = target.compensation_state;
  if (!independent(target) || target.compensation_copy?.can_receive === false || detail.merge_sources?.length ||
      (previous && previous.method !== "compensation") || target.editable_fcs_restored)
    return { unavailable:"protected" };
  if (target.fcs_compensation_import && (target.fcs_compensation_import.status !== "applied" || !previous))
    return { unavailable:"file" };
  const gain = parameterGain(target,detail), indices:number[] = [];
  let unknown = false;
  for (const from of m.parameters) {
    const parameter = from.name, i = index(target,parameter);
    const c = target.original_channels[i];
    if (!c || c.label !== from.label || c.range !== from.range) return { unavailable:"channel", parameter };
    const to = gain(parameter);
    if (gainFields.some(k => from[k] !== undefined && to[k] !== undefined && from[k] !== to[k]))
      return { unavailable:"gain", parameter };
    if (from.gain === undefined || to.gain === undefined || from.linear === undefined || to.linear === undefined ||
        from.amplifier === undefined || to.amplifier === undefined || from.voltage === undefined || to.voltage === undefined)
      unknown = true;
    indices.push(i);
  }
  if (previous) {
    const order = indices.map(i => previous.channels.indexOf(i));
    if (previous.channels.length === order.length && order.every(i => i !== -1) &&
        order.every((i,r) => order.every((j,c) => previous.matrix[i][j] === m.matrix[r][c])))
      return { unavailable:"already", indices };
  }
  return {indices, replace: !!previous, unknown};
}
export function plannedModel(m:PlannedMatrix, binding:MatrixBinding): CompensationState {
  if (!binding.indices || binding.unavailable) throw Error("Cannot reuse matrix");
  return { channels:binding.indices, method:"compensation", matrix:m.matrix, weights:null };
}
