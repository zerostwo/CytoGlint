import type { Sample, Workspace } from './types';
import type { SampleDetail } from './sample-details';

type Scope = { sources: string[]; targets: string[]; parameters: string[]; incomplete: boolean };
type Gain = { detector?: string; gain?: number; linear?: boolean; amplifier?: number; voltage?: number };
export type GainRow = {
  source: string;
  target: string;
  parameter: string;
  from: Gain;
  to: Gain;
  different: boolean;
  unknown: boolean;
};

// Scope is the selected ordinary matrix, including its actual contributing
// controls. A specimen is never represented by an arbitrary first donor.
export function gainScope(
  workspace: Workspace,
  source: Sample | undefined,
  specimenId: string | undefined,
  targets: string[],
): Scope {
  const sources = new Set<string>();
  const byId = new Map(workspace.samples.map((s) => [s.id, s]));
  let incomplete = false;
  const parameters = new Set<string>();
  function parameter(name?: string) {
    if (name) parameters.add(name);
    else incomplete = true;
  }
  function member(id: string) {
    if (!byId.has(id)) incomplete = true;
    else sources.add(id);
  }
  function specimen(id: string) {
    const owner = workspace.ordinary_specimens?.find((o) => o.id === id);
    if (!owner?.donors.length) {
      incomplete = true;
      return;
    }
    owner.aggregate.parameters.forEach(parameter);
    for (const d of owner.donors) member(d.sample_id);
    if (owner.config.universal_negative) member(owner.config.universal_negative.sample_id);
  }
  // A copyable ordinary specimen ID identifies a hierarchy node. Its
  // registered source is authoritative; the first child may be unrelated.
  if (specimenId !== undefined) {
    const control = workspace.experiment_hierarchy?.nodes.find((n) => n.id === specimenId)?.control;
    if (control?.kind === 'ordinary') source = byId.get(control.source_id);
    else if (control?.kind === 'ordinary_specimen') specimen(control.specimen_id);
    else incomplete = true;
  }
  if (source) {
    source.compensation_state?.channels.forEach((i) => parameter(source.original_channels[i]?.name));
    member(source.id);
    if (source.compensation_source_id) member(source.compensation_source_id);
    const owner = source.compensation_source_id ? byId.get(source.compensation_source_id) : source;
    if (owner?.ordinary_source) specimen(owner.ordinary_source.specimen_id);
    const input = owner?.auto_compensation?.input;
    input?.controls.forEach((c) => member(c.sample_id));
    if (input?.universal_negative) member(input.universal_negative.sample_id);
  }
  if (!parameters.size || !sources.size || targets.some((id) => !byId.has(id))) incomplete = true;
  return { sources: [...sources], parameters: [...parameters], targets, incomplete };
}

const number = (v: string | undefined, positive: boolean) => {
  if (!v || !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(v.trim())) return;
  const result = Number(v);
  return Number.isFinite(result) && (!positive || result > 0) ? result : undefined;
};
function indexedNames(channels: Sample['channels']) {
  const names = new Map<string, number>();
  channels.forEach((c, i) => names.set(c.name, names.has(c.name) ? -1 : i));
  return names;
}
// The engine can expose effective gain maps that include saved-instrument
// defaults. Only display values backed by explicit acquired-channel settings.
function gainEvidence(value: unknown) {
  const saved = new Set<string>();
  const p = value as {
    kind?: string;
    recipe?: string;
    instrument_path?: string;
    diagnostics?: string[];
    acquisition?: { gain_records?: { stored_setting?: number; affected_detectors?: string[] }[] };
    layout?: {
      gain_channels?: {
        status: string;
        value?: { name: string; pmt_gain?: { status: string; value?: number } }[];
      };
    };
  } | null;
  let mode = false;
  if (p?.kind === 'fcs_native_acquisition_v1') {
    const records = p.acquisition?.gain_records;
    if (Array.isArray(records))
      for (const row of records) {
        if (!Array.isArray(row?.affected_detectors)) continue;
        for (const detector of row.affected_detectors) {
          if (Number.isFinite(row.stored_setting) && (row.stored_setting ?? 0) > 0) saved.add(detector);
          else saved.delete(detector);
        }
      }
    mode = p.instrument_path === 'decoded_native_snapshot';
  } else if (p?.recipe === 'ncf-native-acquisition-v1') {
    const channels = p.layout?.gain_channels;
    if (channels?.status === 'decoded' && Array.isArray(channels.value))
      for (const row of channels.value) {
        const v = row?.pmt_gain;
        if (v?.status === 'decoded' && Number.isFinite(v.value) && (v.value ?? 0) > 0)
          saved.add(row.name);
      }
    mode =
      Array.isArray(p.diagnostics) &&
      !p.diagnostics.some((v) => typeof v !== 'string' || v.startsWith('linear gain mode:'));
  }
  return { saved, mode };
}
// Match exact acquisition parameter identities, never aliases, displayed
// markers or a guessed detector from a stripped pulse suffix.
export function parameterGain(sample: Sample | undefined, detail: SampleDetail | undefined) {
  const basis = indexedNames(sample?.original_channels ?? []);
  const file = indexedNames(sample?.source_original_channels ?? sample?.original_channels ?? []);
  const evidence = gainEvidence(sample?.native_acquisition?.provenance);
  const tags = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(detail?.keywords ?? {})) {
    const key = k.toUpperCase();
    if (/^\$P\d+[NGV]$/.test(key)) tags.set(key, tags.has(key) || typeof v !== 'string' ? undefined : v);
  }
  return (parameter: string): Gain => {
    const out: Gain = {};
    if (!sample || (basis.get(parameter) ?? -1) < 0) return out;
    const native = sample.native_acquisition;
    if (native && Object.hasOwn(native.detector_channels, parameter)) {
      const channel = native.detector_channels[parameter];
      if (channel) {
        out.detector = channel;
        if (evidence.mode && native.linear_gain.status === 'decoded')
          out.linear = native.linear_gain.value;
        const gains = native.channel_gains;
        if (
          evidence.saved.has(channel) &&
          gains.status === 'decoded' &&
          Object.hasOwn(gains.value, channel)
        ) {
          const v = gains.value[channel];
          if (Number.isFinite(v) && v > 0) out.gain = v;
        }
      }
    }
    // $PnG is amplifier gain; $PnV is voltage. Neither stands in for a
    // decoded photodetector gain. Missing fields have no assumed default.
    const i = file.get(parameter);
    if (i !== undefined && i >= 0 && tags.get('$P' + (i + 1) + 'N') === parameter) {
      out.amplifier = number(tags.get('$P' + (i + 1) + 'G'), true);
      out.voltage = number(tags.get('$P' + (i + 1) + 'V'), false);
    }
    return out;
  };
}

export function gainRows(workspace: Workspace, scope: Scope, records: SampleDetail[]) {
  const byId = new Map(workspace.samples.map((s) => [s.id, s]));
  const fields = new Map(records.map((r) => [r.sample_id, r]));
  const ids = new Set([...scope.sources, ...scope.targets]);
  if (
    records.length &&
    (records.length !== ids.size || fields.size !== ids.size || [...ids].some((id) => !fields.has(id)))
  )
    throw Error('Invalid sample detail scope');
  const values = new Map(
    [...ids].map((id) => {
      const lookup = parameterGain(byId.get(id), fields.get(id));
      return [id, scope.parameters.map(lookup)] as const;
    }),
  );
  const rows: GainRow[] = [];
  for (const target of scope.targets)
    for (const source of scope.sources) {
      if (source === target) continue;
      scope.parameters.forEach((parameter, i) => {
        const from = values.get(source)![i],
          to = values.get(target)![i];
        const different = (['detector', 'gain', 'linear', 'amplifier', 'voltage'] as const).some(
          (key) => from[key] !== undefined && to[key] !== undefined && from[key] !== to[key],
        );
        const unknown =
          from.gain === undefined ||
          to.gain === undefined ||
          from.linear === undefined ||
          to.linear === undefined;
        rows.push({ source, target, parameter, from, to, different, unknown });
      });
    }
  return rows.sort(
    (a, b) => Number(b.different) - Number(a.different) || Number(b.unknown) - Number(a.unknown),
  );
}
