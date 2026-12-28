import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, FileWarning, LoaderCircle } from 'lucide-react';
import { useI18n } from './i18n';
import { autoGatePlan } from './auto-gates';
import { formatNumber } from './display-number';
import {
  controlMatchPlan,
  type GateStep,
  missingChannels,
  reviewCandidates,
  type ImportRow,
} from './auto-control-import';
import type { Sample } from './types';
import type { AutoCompensationControl, AutoCompensationInput } from './auto-compensation-types';

export const sampleName = (sample: Pick<Sample, 'id' | 'name'>, samples: Sample[]) =>
  samples.some((s) => s.name === sample.name && s.id !== sample.id)
    ? sample.name + ' · ' + sample.id
    : sample.name;

type StatusProps = {
  rows: ImportRow[];
  samples: Sample[];
  parameters: string[];
  importing: boolean;
  stopping: boolean;
  stop: () => void;
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
};
export function ControlImportStatus({
  rows,
  samples,
  parameters,
  importing,
  stopping,
  stop,
  expanded,
  setExpanded,
}: StatusProps) {
  const { t, diagnostic } = useI18n();
  const count = (key: ImportRow['state']) => rows.filter((row) => row.state === key).length;
  const loaded = count('loaded'),
    failed = count('failed'),
    skipped = count('skipped');
  const done = loaded + failed + skipped;
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (importing && expanded)
      list.current?.querySelector('[data-file-state="reading"]')?.scrollIntoView({ block: 'nearest' });
  }, [expanded, importing, rows]);
  return (
    <section className="ac-import">
      <div className="ac-toolbar">
        <button
          type="button"
          className="ac-summary"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown size={14} />
          <span role="status">
            {t('autoComp.importProgress', { done, total: rows.length, loaded, failed, skipped })}
          </span>
        </button>
        {importing && (
          <>
            <progress max={rows.length} value={done} />
            <button type="button" className="button compact" disabled={stopping} onClick={stop}>
              {t(stopping ? 'autoComp.stopping' : 'autoComp.stopImport')}
            </button>
          </>
        )}
      </div>
      {expanded && (
        <ul className="ac-file-list" ref={list}>
          {rows.map((row, i) => {
            const sample = samples.find((s) => s.id === row.sampleId);
            const missing = sample ? missingChannels(sample, parameters) : [];
            const prefix = row.name + ' · ';
            const message = row.error?.startsWith(prefix) ? row.error.slice(prefix.length) : row.error;
            const error = message?.startsWith('autoComp.')
              ? t(message)
              : message
                ? diagnostic(message)
                : null;
            const detail =
              error ??
              (sample?.fcs_only_unmixed
                ? t('autoComp.unmixedOnly')
                : missing.length
                  ? t('autoComp.unavailableChannels', { names: missing.join(', ') })
                  : undefined);
            return (
              <li key={i} data-file-state={row.state}>
                <span>
                  {row.state === 'loaded' ? (
                    <Check size={13} />
                  ) : row.state === 'reading' ? (
                    <LoaderCircle size={13} />
                  ) : row.state === 'failed' ? (
                    <FileWarning size={13} />
                  ) : null}
                  {t(`autoComp.${row.state}`)}
                </span>
                <b>
                  {row.name}
                  {row.sampleId && rows.some((r) => r !== row && r.name === row.name)
                    ? ' · ' + row.sampleId
                    : ''}
                </b>
                <span className={detail ? 'ac-caution' : ''}>
                  {detail ??
                    (row.events !== undefined &&
                      t('autoComp.contributionEvents', { count: formatNumber(row.events, 0) }))}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {expanded && <p className="muted">{t('autoComp.importHelp')}</p>}
    </section>
  );
}

type ReviewProps = {
  controls: AutoCompensationControl[];
  targetId: string | null;
  shared?: AutoCompensationInput['universal_negative'];
  parameters: string[];
  samples: Sample[];
  imports: ImportRow[];
  onClose: () => void;
  batch?: boolean;
  onAccept: (next: AutoCompensationControl[], action: 'table' | 'preview' | 'batch' | GateStep[]) => void;
};
export function ControlMatchReview({
  controls,
  targetId,
  shared,
  parameters,
  samples,
  imports,
  onClose,
  onAccept,
  batch,
}: ReviewProps) {
  const { t, locale } = useI18n();
  const ids = new Set(imports.filter((r) => r.state === 'loaded').map((r) => r.sampleId));
  const [scope, setScope] = useState(ids.size ? 'batch' : 'workspace');
  const [includeOthers, showOthers] = useState(false);
  const available = scope === 'batch' ? samples.filter((s) => ids.has(s.id)) : samples;
  const rows = reviewCandidates(
    available,
    controls,
    targetId,
    shared?.sample_id,
    samples.find((s) => s.id === targetId),
    includeOthers,
  );
  const [edits, setEdits] = useState<Record<string, string>>({});
  const choices = Object.fromEntries(
    rows.map((row) => [
      row.parameter,
      Object.hasOwn(edits, row.parameter)
        ? row.options.find(o => o.sample.id === edits[row.parameter])?.sample.id ?? ''
        : row.initial,
    ]),
  );
  const plan = controlMatchPlan(controls, rows, choices, samples, parameters, shared);
  const propose = batch && plan.canConfirm && !plan.canPreview
    ? autoGatePlan(plan.next, samples, parameters, shared) : undefined;
  const status = (row: (typeof rows)[number]) => {
    const id = choices[row.parameter];
    const candidate = row.options.find(o => o.sample.id === id);
    const match = plan.matches.get(row.parameter);
    if (!candidate || !match) return <span className="ac-caution">
      {t(row.options.some(o => o.markerMismatch) ? 'autoComp.checkMarker' : 'autoComp.matchAmbiguous')}
    </span>;
    const warning = candidate.markerMismatch ? t('autoComp.checkMarker') : '';
    const donor = samples.find(s => s.id === id);
    const gate = (id: string | null) => donor?.gates.find(g => g.id === id)?.name;
    const detail = 'pair' in match
      ? (shared ? t('autoComp.universalUsed') : '− ' + gate(match.pair.negative_gate_id)) +
          ' · + ' + gate(match.pair.positive_gate_id)
      : t(match.kind === 'missing' ? 'autoComp.needGates' : 'autoComp.checkGates');
    const origin = match.kind === 'setup' ? t('autoComp.priorRoles')
      : match.kind === 'generated' ? t('autoComp.groupRoles') : '';
    return <span className={warning || match.kind === 'review' ? 'ac-caution' : 'ac-ok'}
      data-gate-match={match.kind} title={[origin,detail].filter(Boolean).join(' · ')}>
      {warning && <strong>{warning} · </strong>}{detail}
    </span>;
  };
  return (
    <section className="ac-match" aria-label={t('autoComp.matchTitle')}>
      <div className="ac-toolbar">
        <b>{t('autoComp.matchTitle')}</b>
        <span>{t('autoComp.ready',{ready:plan.ready,total:controls.length})}</span>
        {!!rows.length && <label className="ac-all-files">
          <input type="checkbox" checked={includeOthers} onChange={e => showOthers(e.target.checked)}/>
          {t('autoComp.compatibleFiles')}
        </label>}
        {ids.size > 0 && (
          <select
            aria-label={t('autoComp.matchScope')}
            value={scope}
            onChange={e => setScope(e.target.value)}
          >
            <option value="batch">{t('autoComp.matchBatch')}</option>
            <option value="workspace">{t('autoComp.matchWorkspace')}</option>
          </select>
        )}
      </div>
      {rows.length > 0 ? (
        <>
          <p>{t('autoComp.matchHelp')}</p>
          <div className="ac-candidates">
            {rows.map((row) => (
              <div key={row.parameter} data-match-parameter={row.parameter}>
                <strong>
                  {row.parameter}
                  {row.marker && <small> · {row.marker}</small>}
                </strong>
                {row.options.length ? (
                  <>
                    <select
                      aria-label={t('autoComp.candidateFor', { channel: row.parameter })}
                      value={choices[row.parameter]}
                      onChange={(e) => setEdits({ ...edits, [row.parameter]: e.target.value })}
                    >
                      <option value="">{t('autoComp.matchSkip')}</option>
                      {row.options.map(({ sample, label }) => (
                        <option key={sample.id} value={sample.id}>
                          {sampleName(sample, samples)}
                          {sample.sourceName && sample.sourceName !== sample.name
                            ? ' · ' + sample.sourceName
                            : ''}
                          {label ? ' · ' + label : ''}
                        </option>
                      ))}
                    </select>
                    {status(row)}
                  </>
                ) : (
                  <span className="muted">{t('autoComp.noMatch')}</span>
                )}
              </div>
            ))}
          </div>
        </>
      ) : (
        <p>{t('autoComp.noUnassigned')}</p>
      )}
      {plan.repeated && (
        <p className="ac-caution" role="alert">
          {t('autoComp.matchRepeated')}
        </p>
      )}
      <div className="ac-toolbar ac-end">
        <button type="button" className="button" onClick={onClose}>
          {t('autoComp.returnToTable')}
        </button>
        {plan.canPreview && <button type="button" className="button primary" data-match-preview=""
          onClick={() => onAccept(plan.next,'preview')}>{t('autoComp.matchPreview')}</button>}
        {propose && <button type="button" className="button primary" data-match-batch=""
          onClick={() => onAccept(plan.next,'batch')}>
          {propose.missing ? t('autoComp.batchPreview') : t('autoComp.matchPreview')}
        </button>}
        {plan.generate.length > 0 && <button type="button" className={propose ? 'button' : 'button primary'} data-match-gates=""
          onClick={() => onAccept(plan.next,plan.generate)}>
          {propose ? (locale === 'zh-CN' ? '逐管核对' : 'Review individually') : t('autoComp.matchGenerate', {count:plan.generate.length})}
        </button>}
        <button
          type="button"
          className={propose || plan.canPreview || plan.generate.length ? 'button' : 'button primary'}
          disabled={!plan.canConfirm}
          onClick={() => onAccept(plan.next,'table')}
        >
          {t('autoComp.confirmMatches', { count: plan.count })}
        </button>
      </div>
    </section>
  );
}
