import { sampleIsSpectral } from './experiment-hierarchy.ts';
import type { AutoCompensationControl, AutoCompensationInput } from './auto-compensation-types';
import type { Sample, Workspace } from './types';

export type Pulse = 'area' | 'height';
export type Statistic = AutoCompensationControl['statistic'];
export type ImportAction = (action: () => Promise<Workspace | void>) => Promise<boolean>;
export type ImportRow = {
  name: string;
  state: 'queued' | 'reading' | 'loaded' | 'failed' | 'skipped';
  sampleId?: string;
  events?: number;
  error?: string;
};
type MatchSample = Pick<Sample, 'id' | 'name' | 'sourceName' | 'original_channels' | 'fcs_only_unmixed'>;
const pulsePattern = /[-_\s](a|area|h|height)$/i;
export function pulseOf(parameter: string): Pulse | undefined {
  const suffix = pulsePattern.exec(parameter.trim())?.[1].toLowerCase();
  return !suffix ? undefined : suffix[0] === 'a' ? 'area' : 'height';
}
export function emptyControl(
  parameter: string,
  statistic: Statistic = 'median',
): AutoCompensationControl {
  return { parameter, sample_id: '', positive_gate_id: '', negative_gate_id: null, statistic };
}
export function selectParameters(
  parameters: string[],
  drafts: ReadonlyMap<string, AutoCompensationControl>,
  statistic: Statistic,
) {
  // Never reuse a gate drawn on the opposite pulse, even for the same detector.
  return parameters.map((parameter) => drafts.get(parameter) ?? emptyControl(parameter, statistic));
}
export function missingChannels(sample: MatchSample, parameters: string[]) {
  const counts = new Map<string, number>();
  for (const { name } of sample.original_channels ?? []) counts.set(name, (counts.get(name) ?? 0) + 1);
  return parameters.filter((name) => counts.get(name) !== 1);
}
const words = (s: string) =>
  s
    .normalize('NFKC')
    .toUpperCase()
    .match(/[A-Z0-9]+/g) ?? [];
/** Detector keywords match entire tokens. A bare detector can match both
 * pulses, which makes it a manual choice when both are selected. */
export function fileMatches(filename: string, parameters: string[]): string[] {
  const stem = filename
    .split(/[/\\]/)
    .pop()!
    .replace(/\.fcs$/i, '');
  const tokens = words(stem);
  if (
    /(?:未染|空白|阴性)/.test(stem) ||
    tokens.some((t) => /^(?:UNSTAINED|UNSTAIN|NEG|NEGATIVE|BLANK|FMO)$/.test(t))
  )
    return [];
  const hits: { parameter: string; start: number; size: number }[] = [];
  for (const parameter of parameters) {
    const detector = words(parameter.trim().replace(pulsePattern, ''));
    if (!detector.length || detector.join('').length < 2) continue;
    for (let i = 0; i <= tokens.length - detector.length; i++) {
      if (!detector.every((token, j) => token === tokens[i + j])) continue;
      const next = tokens[i + detector.length];
      const explicit = next ? pulseOf('x-' + next) : undefined;
      if (explicit && explicit !== pulseOf(parameter)) continue;
      if (next && /^(?:CY[357]|CF594|TEXASRED|EF780|H7)$/.test(next)) continue;
      hits.push({ parameter, start: i, size: detector.length });
    }
  }
  return [
    ...new Set(
      hits
        .filter(
          (hit) =>
            !hits.some(
              (other) =>
                other.size > hit.size &&
                other.start <= hit.start &&
                other.start + other.size >= hit.start + hit.size,
            ),
        )
        .map((hit) => hit.parameter),
    ),
  ];
}
function markerFor(sample: MatchSample | undefined, parameter: string) {
  const label = sample?.original_channels?.find((c) => c.name === parameter)?.label?.trim();
  return label && label !== parameter ? label : '';
}
export function reviewCandidates(
  samples: MatchSample[],
  controls: AutoCompensationControl[],
  targetId: string | null,
  negativeId?: string,
  target?: MatchSample,
  includeOthers = false,
) {
  const parameters = controls.map((c) => c.parameter);
  const assigned = new Set(controls.map((c) => c.sample_id));
  const candidates = samples
    .filter(
      (s) =>
        s.id !== targetId &&
        s.id !== negativeId &&
        !s.fcs_only_unmixed &&
        !missingChannels(s, parameters).length,
    )
    .map((sample) => ({ sample, hits: fileMatches(sample.sourceName || sample.name, parameters) }));
  return controls
    .filter((c) => !c.sample_id)
    .map(({ parameter }) => {
      const marker = markerFor(target, parameter);
      const candidatesForRow = candidates
        .filter((item) => includeOthers || item.hits.includes(parameter))
        .map((item) => {
          const label = markerFor(item.sample, parameter);
          return { ...item, label, markerMismatch: !!label && !!marker && label !== marker };
        });
      const options = candidatesForRow.filter(item => item.hits.includes(parameter));
      const unique =
        options.length === 1 &&
        options[0].hits.length === 1 &&
        !assigned.has(options[0].sample.id) &&
        !options[0].markerMismatch;
      return { parameter, marker, options: candidatesForRow, initial: unique ? options[0].sample.id : '' };
    });
}
export function acceptCandidates(
  controls: AutoCompensationControl[],
  rows: ReturnType<typeof reviewCandidates>,
  choices: Record<string, string>,
) {
  return controls.map((control) => {
    if (control.sample_id || control.positive_gate_id || control.negative_gate_id) return control;
    const row = rows.find((r) => r.parameter === control.parameter);
    const id = choices[control.parameter];
    if (!id || !row?.options.some((o) => o.sample.id === id)) return control;
    return { ...emptyControl(control.parameter, control.statistic), sample_id: id };
  });
}

/** Each append is a single-file atomic import. A bad file cannot roll back
 * other files. Keep the application locked until the original target is back. */
export async function importControls(
  files: File[],
  initial: Workspace,
  targetId: string,
  append: (file: File) => Promise<Workspace>,
  select: (id: string) => Promise<Workspace>,
  progress: (rows: ImportRow[]) => void,
  stopped: () => boolean,
) {
  const rows: ImportRow[] = files.map((file) => ({ name: file.name, state: 'queued' }));
  let view = initial;
  const change = (i: number, data: Partial<ImportRow>) => {
    rows[i] = { ...rows[i], ...data };
    progress(rows.slice());
  };
  for (const [i, file] of files.entries()) {
    if (stopped()) {
      for (let j = i; j < rows.length; j++) rows[j] = { ...rows[j], state: 'skipped' };
      progress(rows.slice());
      break;
    }
    change(i, { state: 'reading' });
    if (!/\.fcs$/i.test(file.name)) {
      change(i, { state: 'failed', error: 'autoComp.notFcs' });
      continue;
    }
    const known = new Set(view.samples.map((s) => s.id));
    try {
      view = await append(file);
      const added = view.samples.filter((s) => !known.has(s.id));
      if (added.length !== 1) {
        change(i, { state: 'failed', error: 'autoComp.unresolvedImport' });
        continue;
      }
      change(i, { state: 'loaded', sampleId: added[0].id, events: added[0].events });
    } catch (error) {
      change(i, { state: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  }
  let restoreError = '';
  if (view.active_id !== targetId) {
    try {
      view = await select(targetId);
    } catch (error) {
      restoreError = error instanceof Error ? error.message : String(error);
    }
  }
  return { view, rows, restoreError };
}

type SharedNegative = AutoCompensationInput['universal_negative'];
export type GateStep = { parameter: string; sampleId: string };
type GatePair = { positive_gate_id: string; negative_gate_id: string | null };
type GateMatch =
  | { kind: 'generated' | 'setup'; pair: GatePair }
  | { kind: 'review' | 'missing' };

// Gate names, numeric order and display coordinates are not role assignments.
// Only reuse a single explicit role binding for this exact donor and parameter.
// A shared negative must be selected separately, never inferred from a file.
export function controlGateMatch(
  donor: Sample, parameter: string, samples: Sample[], shared?: SharedNegative,
): GateMatch {
  const check: GateMatch = { kind: 'review' };
  if (donor.spectral_control || donor.fcs_detector_spectral || donor.fcs_only_unmixed ||
      missingChannels(donor, [parameter]).length || !donor.gates) return check;
  const pairs = new Map<string, GatePair>();
  let generated = false;
  const add = (positive: string | null, negative: string | null) => {
    if (!positive || (!shared && !negative) || positive === negative) return false;
    const pair = { positive_gate_id: positive, negative_gate_id: shared ? null : negative };
    pairs.set(JSON.stringify(pair), pair);
    return true;
  };
  for (const group of donor.control_gate_groups ?? []) {
    const input = group.input;
    if (input.source_parameter !== parameter || (input.purpose ?? 'ordinary') !== 'ordinary') continue;
    if (!group.id || input.sample_id !== donor.id || (input.spectral_profile?.kind ?? 'generic') !== 'generic' ||
        (pulseOf(parameter) && input.mode !== pulseOf(parameter)) || input.shared_negative !== !!shared ||
        !add(group.positive_gate_id, group.negative_gate_id)) return check;
    generated = true;
  }
  for (const owner of samples) {
    const setup = owner.auto_compensation;
    if (!setup || setup.status !== 'valid' || setup.input.target_sample_id !== owner.id) continue;
    const prior = setup.input.universal_negative;
    if (prior?.sample_id !== shared?.sample_id || prior?.gate_id !== shared?.gate_id) continue;
    for (const row of setup.input.controls) {
      if (row.sample_id !== donor.id || row.parameter !== parameter) continue;
      if (!add(row.positive_gate_id, shared ? null : row.negative_gate_id)) return check;
    }
  }
  const control = donor.ordinary_control;
  const report = control?.report;
  if (control?.status === 'valid' && control.parameter === parameter && report &&
      report.sample_id === donor.id && report.parameter === parameter && !report.reset_reason &&
      report.negative_sample_id === (shared?.sample_id ?? donor.id) &&
      (!shared || shared.gate_id === report.negative_gate_id)) {
    if (!add(report.positive_gate_id, shared ? null : report.negative_gate_id)) return check;
  }
  if (!pairs.size && !donor.gates.length && !donor.control_gate_groups?.length && !control)
    return { kind: 'missing' };
  if (pairs.size !== 1) return check;
  const [pair] = pairs.values();
  for (const id of [pair.positive_gate_id, pair.negative_gate_id]) {
    if (id === null) continue;
    const matches = donor.gates.filter(g => g.id === id);
    if (matches.length !== 1 || matches[0].available === false || !(Number(matches[0].count) > 0)) return check;
  }
  return { kind: generated ? 'generated' : 'setup', pair };
}

// One readiness check for the editable table and the proposed match review.
// Calculations still validate population membership on the original events.
export function controlReadiness(
  controls: AutoCompensationControl[], samples: Sample[], parameters: string[], shared?: SharedNegative,
) {
  const selected = controls.map(row => row.parameter);
  const compatible = samples.filter(s => !s.fcs_only_unmixed && !missingChannels(s, selected).length);
  const hasGate = (sampleId: string, gateId: string | null) => !!gateId && !!compatible
    .find(s => s.id === sampleId)?.gates?.some(g => g.id === gateId && g.available !== false);
  const ready = controls.filter(c => hasGate(c.sample_id, c.positive_gate_id) &&
    (shared ? hasGate(shared.sample_id, shared.gate_id) &&
        (shared.sample_id !== c.sample_id || shared.gate_id !== c.positive_gate_id)
      : hasGate(c.sample_id, c.negative_gate_id) && c.negative_gate_id !== c.positive_gate_id)).length;
  return {
    compatible,
    hasGate,
    ready,
    valid: ready >= 2 && ready === controls.length && new Set(selected).size === controls.length &&
      selected.every(p => parameters.includes(p)),
  };
}

export function controlMatchPlan(
  controls: AutoCompensationControl[], rows: ReturnType<typeof reviewCandidates>, choices: Record<string, string>,
  samples: Sample[], parameters: string[], shared?: SharedNegative,
) {
  const matches = new Map<string, GateMatch>();
  const generate: GateStep[] = [];
  const chosen: string[] = [];
  const next = acceptCandidates(controls, rows, choices).map((row, i) => {
    if (controls[i].sample_id || !row.sample_id) return row;
    const donor = samples.find(s => s.id === row.sample_id);
    if (!donor) return controls[i];
    chosen.push(donor.id);
    const match = controlGateMatch(donor, row.parameter, samples, shared);
    matches.set(row.parameter, match);
    if (match.kind === 'missing') generate.push({ parameter: row.parameter, sampleId: donor.id });
    return 'pair' in match ? { ...row, ...match.pair } : row;
  });
  const repeated = new Set(chosen).size !== chosen.length || controls.some(c => chosen.includes(c.sample_id));
  const count = chosen.length;
  const { ready, valid } = controlReadiness(next, samples, parameters, shared);
  return { next, matches, count, ready, repeated,
    canConfirm: !!count && !repeated,
    canPreview: !!count && !repeated && valid,
    generate: repeated ? [] : generate,
  };
}

// The match command requires explicit roles. The main shortcut can also
// preview proposed gates for completely ungated controls, never persist them.
export function matchedPreview(
  target: Sample, samples: Sample[], parameters: string[], proposeMissing = false,
) {
  const selected = new Set(parameters);
  const usable = (s: Sample) => s.events > 0 && !s.fcs_detector_spectral && !sampleIsSpectral(s) &&
    !s.original_channels.some((c, i) => selected.has(c.name) && s.unavailable_channels?.[i] !== undefined);
  if (parameters.length < 2 || selected.size !== parameters.length || !usable(target) ||
      missingChannels(target, parameters).length || target.auto_compensation || target.compensation_source_id ||
      target.ordinary_source || target.ordinary_control || target.compensation_control ||
      !samples.some(s => s.id === target.id) || new Set(samples.map(s => s.id)).size !== samples.length) return;
  const controls = parameters.map(p => emptyControl(p));
  const rows = reviewCandidates(samples, controls, target.id, undefined, target);
  const donors = new Set(rows.map(row => row.initial));
  if (donors.has('') || samples.some(s => donors.has(s.id) && !usable(s))) return;
  const choices = Object.fromEntries(rows.map(row => [row.parameter, row.initial]));
  const plan = controlMatchPlan(controls, rows, choices, samples, parameters);
  if (!plan.canConfirm || plan.count !== parameters.length) return;
  if (plan.canPreview) return plan.next;
  if (!proposeMissing || plan.ready + plan.generate.length !== parameters.length) return;

  // An old setup may still refer to a donor even after its gates were removed.
  // Leave its role, shared controls and linked samples for explicit review.
  const missing = new Set(plan.generate.map(step => step.sampleId));
  for (const sample of samples) {
    if (missing.has(sample.id) && (sample.ordinary_source || sample.auto_compensation ||
        sample.compensation_control || sample.compensation_source_id)) return;
    const input = sample.auto_compensation?.input;
    if (input && ((input.universal_negative && missing.has(input.universal_negative.sample_id)) ||
        input.controls.some(row => missing.has(row.sample_id)))) return;
  }
  return plan.next;
}
