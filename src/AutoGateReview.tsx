import { useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { useI18n } from './i18n';
import { formatFieldValue, formatNumber } from './display-number';
import { ScatterPreview, HistogramPreview } from './ControlGateGenerator';
import { AutoSpilloverTable } from './AutoSpilloverTable';
import { sampleName } from './AutoControlReview';
import type { AutoCompensationInput, AutoCompensationReport, AutoGatePreview } from './auto-compensation-types';
import type { Sample } from './types';
import './styles/AutoGateReview.css';

export function AutoGateReview({ request, preview, samples, disabled }: {
  disabled?: boolean;
  request: AutoCompensationInput;
  preview: AutoGatePreview;
  samples: Sample[];
}) {
  const { t, diagnostic, locale } = useI18n();
  const l = (en: string, zh: string) => locale === 'zh-CN' ? zh : en;
  const { report, rows } = preview;
  const [focus, setFocus] = useState<number>();
  const index = focus != null && rows[focus]?.proposal ? focus : rows.findIndex(r => r.proposal);
  const current = rows[index];
  const proposal = current?.proposal;
  const samplesById = new Map(samples.map(s => [s.id, s]));
  const name = (id: string) => {
    const sample = samplesById.get(id);
    return sample ? sampleName(sample, samples) : id;
  };
  const count = (n?: number | null) => n == null ? '—' : formatNumber(n, 0);
  const generated = rows.filter(r => r.proposal);
  const shared = request.universal_negative;
  const partial = request.controls.some((control, i) => rows[i].proposal &&
    (control.positive_gate_id || (!shared && control.negative_gate_id)));
  const gateName = (sample: Sample | undefined, id?: string | null) =>
    id ? sample?.gates.find(gate => gate.id === id)?.name : undefined;
  const range = (pair: [number, number] | null) =>
    pair?.map((v, i) => formatFieldValue(String(v), String(pair[1 - i]))).join(' – ') ?? '—';
  const label = (row: AutoGatePreview['rows'][number]) => row.parameter ?? l('Unstained','未染');
  const separateColumn = rows.some(row => name(row.sample_id) !== label(row));
  const previewTitle = current && [...new Set([name(current.sample_id), label(current)])].join(' · ');
  // Keep the risk text visible once per distinct issue. The disclosure names
  // its affected controls, including when several tubes share a warning.
  const warnings = new Map<string,Set<string>>();
  for (const row of rows) {
    const p = row.proposal;
    if (!p) continue;
    for (const text of [...p.warnings, p.main.error, p.stain.error]) {
      if (!text) continue;
      const message = diagnostic(text);
      const controls = warnings.get(message) ?? new Set<string>();
      controls.add(name(row.sample_id));
      warnings.set(message,controls);
    }
  }
  for (const warning of report.warnings) {
    const message = diagnostic(warning);
    if (!warnings.has(message)) warnings.set(message,new Set());
  }
  return <section className="ac-gate-review" aria-label={l('Control gate preview', '对照门预览')}>
    <div className="ac-gate-summary">
      <strong>{l('New gate sets', '新增门组')} · {generated.length}</strong>
      {shared && <span>{l('Shared negative', '通用阴性')} · {name(shared.sample_id)}</span>}
      <span>{l('Counts used in the matrix', '按矩阵实际使用的群体计数')}</span>
    </div>
    <div className="ac-gate-columns">
      <div className="ac-gate-list">
        <table>
          <thead><tr>
            <th>{l('Control','对照样本')}</th>{separateColumn && <th>{l('Channel','通道')}</th>}
            <th>{l('Main','主群')}</th><th>{l('Neg.','阴性')}</th><th>{l('Pos.','阳性')}</th>
            <th>{l('Gates','门')}</th>
          </tr></thead>
          <tbody>{rows.map((row, i) => {
            const sample = samplesById.get(row.sample_id);
            const pop = report.populations.find(p => p.parameter === row.parameter);
            const raw = request.controls[i];
            const isShared = row.parameter === null;
            const main = row.proposal?.main.raw_vertices ? row.proposal.parent_events :
              isShared ? sample?.gates.find(g => g.id === shared?.gate_id)?.count : null;
            const state = !row.proposal ? l('Keep','沿用') : isShared ? l('New Main','新建主群') :
              raw?.positive_gate_id ? l('Keep +','保留阳性') : !shared && raw?.negative_gate_id ?
                l('Keep −','保留阴性') : l('New','新建');
            return <tr key={JSON.stringify([row.sample_id,row.parameter])} data-gate-row={i}
              data-selected={index === i} data-proposed={!!row.proposal}
              onClick={() => { if (row.proposal) setFocus(i); }}>
              <td title={name(row.sample_id)}>{row.proposal ?
                <button type="button" aria-pressed={index === i} onClick={() => setFocus(i)}>{name(row.sample_id)}</button>
                : name(row.sample_id)}</td>
              {separateColumn && <td>{label(row)}</td>}
              <td>{count(main)}</td>
              <td title={shared ? gateName(samplesById.get(shared.sample_id), shared.gate_id)
                : gateName(sample, raw?.negative_gate_id)}>{count(isShared ? main : pop?.negative_events)}</td>
              <td title={gateName(sample, raw?.positive_gate_id)}>{count(pop?.positive_events)}</td>
              <td>{state}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {proposal && <div className="ac-gate-preview" data-preview-tube={current.sample_id}>
        <strong>{previewTitle}</strong>
        <div>
          {proposal.main.raw_vertices && <figure>
            <ScatterPreview proposal={proposal} label={t('controlGates.scatter')}/>
            <figcaption>{l('Main','主群')} · {count(proposal.parent_events)} / {count(proposal.input_events)}</figcaption>
          </figure>}
          {current.parameter && <figure>
            <HistogramPreview proposal={proposal} label={t('controlGates.stain')}/>
            <figcaption>
              <span>− {range(proposal.stain.negative)}</span>
              <span>+ {range(proposal.stain.positive)}</span>
            </figcaption>
          </figure>}
        </div>
      </div>}
    </div>
    {partial && <small>{l('New gate sets add both ranges. The matrix keeps your selected gates.',
      '新门组包含阴、阳两个区间。矩阵仍使用已指定的门。')}</small>}
    <AutoSpilloverTable report={report} disabled={disabled} />
    {warnings.size > 0 && <div className="ac-gate-alert" role="note" aria-label={l('Warnings','注意事项')}>
      <TriangleAlert aria-hidden size={14}/>
      <div>{[...warnings].map(([warning,names]) => names.size > 1 ?
        <details key={warning}>
          <summary><b>{names.size} {l('tubes','管')}</b> · {warning}</summary>
          <div>{[...names].join(' / ')}</div>
        </details>
        : <div key={warning}>{names.size ? [...names][0]+' · ' : ''}{warning}</div>)}
      </div>
    </div>}
  </section>;
}
