import { controlGateMatch, controlReadiness } from './auto-control-import.ts';
import type { AutoCompensationControl, AutoCompensationInput, AutoGatePreview } from './auto-compensation-types';
import type { Sample } from './types';

type Shared = AutoCompensationInput['universal_negative'];

/** Never guess gate roles or infer an unstained tube from a name. A mixed
 * selection may contain manual populations, reusable pairs and empty tubes. */
export function autoGatePlan(
  controls: AutoCompensationControl[], samples: Sample[], parameters: string[], shared?: Shared,
) {
  if (controls.length < 2 || new Set(controls.map(c => c.parameter)).size !== controls.length) return;
  const { compatible, hasGate } = controlReadiness(controls, samples, parameters, shared);
  const byId = new Map(compatible.map(s => [s.id, s]));
  const rows: AutoCompensationControl[] = [];
  const used = new Set<string>();
  let missing = 0;
  for (const c of controls) {
    const s = byId.get(c.sample_id);
    if (!s || used.has(s.id) || !parameters.includes(c.parameter)) return;
    used.add(s.id);
    const row = { ...c, negative_gate_id: shared ? null : c.negative_gate_id || null };
    const pos = row.positive_gate_id;
    const neg = row.negative_gate_id;
    if ((pos && !hasGate(s.id, pos)) || (neg && (!hasGate(s.id, neg) || neg === pos))) return;
    if (!pos || (!shared && !neg)) {
      if (s.fcs_detector_spectral || s.spectral_control) return;
      const match = controlGateMatch(s, c.parameter, samples, shared);
      if ('pair' in match) {
        if ((pos && pos !== match.pair.positive_gate_id) || (neg && neg !== match.pair.negative_gate_id)) return;
        Object.assign(row, match.pair);
      } else {
        // Leave unrelated or ambiguous existing gate sets for manual review.
        // A user-selected side is retained even when a new pair must be added.
        if (s.ordinary_control) return;
        if (match.kind === 'review' && ((!pos && !neg) ||
            s.control_gate_groups?.some(group => group.input.source_parameter === c.parameter))) return;
        missing++;
      }
    }
    rows.push(row);
  }
  if (shared) {
    const s = byId.get(shared.sample_id);
    if (!s || used.has(s.id)) return;
    if (shared.gate_id) {
      if (!hasGate(s.id, shared.gate_id)) return;
    } else {
      if (s.gates.length || s.control_gate_groups?.length || s.fcs_detector_spectral ||
          s.spectral_control || s.ordinary_control) return;
      missing++;
    }
  }
  return { rows, missing };
}

// Validate identities and retained roles before showing a proposal as actionable.
// The engine independently verifies the snapshot and repeats the fit at commit.
export function matchesAutoGates(request: AutoCompensationInput, result: AutoGatePreview) {
  const { input, report, rows } = result;
  const shared = request.universal_negative, resolved = input.universal_negative;
  const size = request.controls.length;
  if (!result.base || input.target_sample_id !== request.target_sample_id ||
      input.controls.length !== size || rows.length !== size + Number(!!shared) ||
      report.populations.length !== size || report.channels.length !== size ||
      report.matrix.length !== size || report.matrix.some(row => row.length !== size || !row.every(Number.isFinite)) ||
      !!shared !== !!resolved || (request.empty_population_policy ?? 'require_events') !==
      (input.empty_population_policy ?? 'require_events')) return false;
  if (shared) {
    const main = rows[size];
    if (resolved?.sample_id !== shared.sample_id || !resolved.gate_id ||
        (shared.gate_id && resolved.gate_id !== shared.gate_id) ||
        main.sample_id !== shared.sample_id || main.parameter !== null ||
        !!main.proposal === !!shared.gate_id || (main.proposal &&
          (main.proposal.input.sample_id !== shared.sample_id || !main.proposal.main.raw_vertices))) return false;
  }
  return request.controls.every((before, i) => {
    const after = input.controls[i], row = rows[i];
    const population = report.populations.find(p => p.parameter === before.parameter);
    const generate = !before.positive_gate_id || (!shared && !before.negative_gate_id);
    return before.parameter === after.parameter && before.sample_id === after.sample_id &&
      before.statistic === after.statistic && !!after.positive_gate_id &&
      (!before.positive_gate_id || before.positive_gate_id === after.positive_gate_id) &&
      (shared ? !after.negative_gate_id : !!after.negative_gate_id &&
        after.positive_gate_id !== after.negative_gate_id &&
        (!before.negative_gate_id || before.negative_gate_id === after.negative_gate_id)) &&
      row.parameter === before.parameter && row.sample_id === before.sample_id &&
      !!row.proposal === generate && (!row.proposal ||
        (row.proposal.input.sample_id === before.sample_id &&
         row.proposal.input.source_parameter === before.parameter)) &&
      report.channels.includes(before.parameter) && population?.sample_id === before.sample_id &&
      population.positive_gate_id === after.positive_gate_id &&
      population.negative_sample_id === (resolved?.sample_id ?? before.sample_id) &&
      population.negative_gate_id === (resolved?.gate_id ?? after.negative_gate_id);
  });
}
