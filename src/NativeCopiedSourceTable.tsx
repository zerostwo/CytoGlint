import { measurement } from "./NumericReadout";
import {useId, useState} from 'react';
import {useI18n} from './i18n';
import type {NativeCopiedSetupRow, NativeSourceTable, NativeSourceTableRow} from './types';
import './styles/NativeCopiedSourceTable.css';

type Bindings = NativeSourceTableRow['selection']['bindings'];
type Reference = NonNullable<NativeSourceTableRow['reference']>;
type SourceIdentity = NativeCopiedSetupRow['identity'];
type SourceTab = 'single' | 'unstained';
export interface NativeCopiedRowFocus {key: string; index: number}
export function nativeCopiedRowKey(identity: SourceIdentity): string {
  return identity.kind === 'control' ? `control:${identity.sample_id}` : identity.kind === 'library' ? `library:${identity.group_id}` : `imported_library:${identity.instance_id}`;
}
export function nativeCopiedFocusedRow(table: NativeSourceTable, tab: SourceTab, focus: NativeCopiedRowFocus | null): NativeSourceTableRow | undefined {
  const rows = table.rows.filter(row => row.is_unstained === (tab === 'unstained'));
  return rows.find(row => nativeCopiedRowKey(row.identity) === focus?.key)
    ?? rows[Math.min(Math.max(focus?.index ?? 0, 0), Math.max(rows.length - 1, 0))];
}
export function removeNativeCopiedSource(row: NativeSourceTableRow | undefined, busy: boolean, onRemove?: (identity: SourceIdentity) => void): void {
  if (!busy && row?.remove?.available && onRemove) onRemove({...row.identity});
}

export interface CopiedReferenceCurve {
  family: 'height' | 'area';
  kind: 'spectrum' | 'background';
  name: string | null;
  parameter: string | null;
  owner: string | null;
  channels: string[];
  values: number[] | null;
}

/** The Rust projection supplies prepared references and order. Do not derive
 * native sorting, gain adaptation, percentages, or availability in the UI. */
export function nativeCopiedCurves(reference: Reference | null): CopiedReferenceCurve[] {
  if (!reference) return [];
  return (['height', 'area'] as const).flatMap(family => {
    const pulse = reference[family];
    if (!pulse) return [];
    const channels = pulse.channel_parameters;
    return [
      ...pulse.spectra.map(spectrum => ({family, kind: 'spectrum' as const, name: spectrum.dye,
        parameter: spectrum.parameter, owner: spectrum.unstained_owner, channels, values: spectrum.values})),
      ...pulse.backgrounds.map(background => ({family, kind: 'background' as const, name: background.name,
        parameter: background.parameter, owner: background.unstained_owner, channels, values: background.values})),
    ];
  });
}

export function nativeCopiedSelectionAvailable(table: NativeSourceTable, row: NativeSourceTableRow, busy: boolean): boolean {
  return !busy && table.order === 'native_editor' && !row.is_unstained && row.selection.available
    && row.selection.bindings.length > 0
    && table.rows.filter(other => !other.is_unstained && other.dye === row.dye).length >= 2;
}

/** A native normal-source checkbox cannot clear its selected source. Its
 * bindings are one atomic choice across all pulse outputs. */
export function selectNativeCopiedSource(table: NativeSourceTable, row: NativeSourceTableRow, busy: boolean, onSelect: (bindings: Bindings) => void): void {
  if (!row.selected && nativeCopiedSelectionAvailable(table, row, busy)) {
    onSelect(row.selection.bindings.map(binding => ({...binding})));
  }
}

export function nativeCopiedCurveGeometry(values: number[] | null): {points: string; zero: number} | null {
  if (!values?.length || values.some(value => !Number.isFinite(value))) return null;
  // Scale only drawing coordinates to avoid overflowing max - min. The numeric
  // inspector below always presents the untouched saved values.
  const magnitude = Math.max(...values.map(Math.abs)) || 1;
  const scaled = values.map(value => value / magnitude);
  const min = Math.min(0, ...scaled), max = Math.max(0, ...scaled);
  const span = max - min || 1;
  const y = (value: number) => 68 - (value / magnitude - min) / span * 60;
  return {points: values.map((value, index) => `${10 + index / Math.max(1, values.length - 1) * 180},${y(value)}`).join(' '), zero: y(0)};
}

export function nativeCopiedSimilarityDisplay(row: NativeSourceTableRow): string {
  if (row.similarity_status === 'selected' || row.similarity_status === 'not_applicable') return '';
  if (row.similarity_status !== 'available' || row.similarity === null || !Number.isFinite(row.similarity)) return 'N/A';
  // English default, at most two fraction digits. Do not imply bit-exact
  // parity with .NET CurrentCulture numeric formatting.
  return new Intl.NumberFormat('en-US', {maximumFractionDigits: 2, useGrouping: false}).format(row.similarity);
}

function SpectrumInspector({row}: {row: NativeSourceTableRow}) {
  const {t, diagnostic} = useI18n();
  const curves = nativeCopiedCurves(row.reference);
  if (!row.reference) return <span className="muted" title={row.reference_unavailable_reason ? diagnostic(row.reference_unavailable_reason) : undefined}>{t('copiedTable.unavailable')}</span>;
  if (!curves.length) return <span className="muted">{t('copiedTable.noSpectra')}</span>;
  return <details className="copied-source-inspector"><summary>{t('copiedTable.inspectSpectra')}</summary>
    <p className="muted small">{t('copiedTable.rawHelp')}</p>
    {curves.map((curve, index) => {
      const geometry = nativeCopiedCurveGeometry(curve.values);
      const name = curve.name ?? t('copiedTable.unavailable');
      return <section className="copied-source-curve" key={index}>
        <h5>{t(`copiedTable.${curve.family}`)} · {t(`copiedTable.${curve.kind}`)} · {name}</h5>
        {curve.owner && <p className="muted small">{t('copiedTable.owner')}: {curve.owner}</p>}
        {geometry && <svg role="img" aria-label={t('copiedTable.curveLabel', {name})} viewBox="0 0 200 80">
          <title>{t('copiedTable.rawHelp')}</title><line x1="10" y1={geometry.zero} x2="190" y2={geometry.zero} className="copied-source-zero"/>
          <polyline points={geometry.points}/>{curve.values?.length === 1 && <circle cx="10" cy={Number(geometry.points.split(',')[1])} r="2"/>}
        </svg>}
        {curve.values?.length ? <table aria-label={t('copiedTable.valuesLabel', {name})}><thead><tr><th>{t('copiedTable.channel')}</th><th>{t('copiedTable.parameter')}</th><th>{t('copiedTable.rawValue')}</th></tr></thead><tbody>
          {curve.values.map((value, point) => <tr key={point}><th scope="row">{curve.channels[point] ?? t('copiedTable.channelIndex', {index: point + 1})}</th><td>{curve.parameter ?? t('copiedTable.unavailable')}</td><td>{Number.isFinite(value) ? measurement(value) : t('copiedTable.unavailable')}</td></tr>)}
        </tbody></table> : <p className="muted">{t('copiedTable.noValues')}</p>}
      </section>;
    })}
  </details>;
}

function GainInspector({row}: {row: NativeSourceTableRow}) {
  const {t, diagnostic} = useI18n();
  const gains = row.reference?.calibration.channel_gains;
  if (gains?.status !== 'decoded') return <span className="muted" title={gains?.status === 'invalid' ? diagnostic(gains.error) : undefined}>{t('copiedTable.unavailable')}</span>;
  const entries = Object.entries(gains.value);
  if (!entries.length) return <span className="muted">{t('copiedTable.emptyGains')}</span>;
  return <details className="copied-source-inspector"><summary>{t('copiedTable.inspectGains')}</summary>
    <table aria-label={t('copiedTable.gainsLabel', {source: row.source_name})}><thead><tr><th>{t('copiedTable.channel')}</th><th>{t('copiedTable.gain')}</th></tr></thead>
      <tbody>{entries.map(([channel, gain]) => <tr key={channel}><th scope="row">{channel}</th><td>{measurement(gain)}</td></tr>)}</tbody>
    </table>
  </details>;
}

export default function NativeCopiedSourceTable({table, busy, onSelect, onRemove, onImport}: {table: NativeSourceTable; busy: boolean; onSelect: (bindings: Bindings) => void; onRemove?: (identity: SourceIdentity) => void; onImport?:()=>void}) {
  const {t, diagnostic,locale} = useI18n();
  const [tab, setTab] = useState<SourceTab>('single');
  const [focus, setFocus] = useState<NativeCopiedRowFocus | null>(null);
  const focused = nativeCopiedFocusedRow(table, tab, focus);
  const switchTab = (next: SourceTab) => {setTab(next); setFocus(null);};
  const id = useId();
  const unavailable = <span className="muted" title={t('copiedTable.metadataUnavailable')}>{t('copiedTable.unavailable')}</span>;
  return <section className="native-copied-source-table" aria-label={t('copiedTable.title')} data-native-copied-sources>
    <h4>{t('copiedTable.title')}</h4>
    <p className="muted small">{t('copiedTable.help')}</p>
    {(onRemove||onImport) && <div className="copied-source-actions">
      {onImport&&<button type="button" data-native-import-open disabled={busy||table.order!=='native_editor'} onClick={onImport}>{locale==='zh-CN'?'从参考库导入':'Import from Library'}</button>}
      {onRemove&&<button type="button" disabled={busy || !focused?.remove?.available} title={focused?.remove?.reason ? diagnostic(focused.remove.reason) : undefined} onClick={() => removeNativeCopiedSource(focused, busy, onRemove)}>{t('copiedTable.remove')}</button>}
      <span className="muted small" role="status">{focused ? t('copiedTable.focusedSource', {source: focused.is_unstained ? focused.dye : focused.source_name}) : t('copiedTable.noFocusedSource')}</span>
      {focused?.remove?.reason && <span className="muted small">{diagnostic(focused.remove.reason)}</span>}
    </div>}
    {table.order !== 'native_editor' && <p className="alert warning" role="status">{t('copiedTable.orderUnavailable')}{table.unavailable_reason ? ` ${diagnostic(table.unavailable_reason)}` : ''}</p>}
    <div role="tablist" aria-label={t('copiedTable.title')} className="copied-source-tabs">
      {(['single', 'unstained'] as const).map(kind => <button key={kind} type="button" role="tab" id={`${id}-${kind}-tab`} aria-controls={`${id}-${kind}`} aria-selected={tab === kind} tabIndex={tab === kind ? 0 : -1}
        onClick={() => switchTab(kind)} onKeyDown={event => {if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {event.preventDefault(); const next = event.key === 'Home' ? 'single' : event.key === 'End' ? 'unstained' : tab === 'single' ? 'unstained' : 'single'; switchTab(next); document.getElementById(`${id}-${next}-tab`)?.focus();}}}>
        {t(`copiedTable.${kind}`)} ({table.rows.filter(row => row.is_unstained === (kind === 'unstained')).length})
      </button>)}
    </div>
    {(['single', 'unstained'] as const).map(kind => {
      const unstained = kind === 'unstained', rows = table.rows.filter(row => row.is_unstained === unstained);
      return <div key={kind} role="tabpanel" id={`${id}-${kind}`} aria-labelledby={`${id}-${kind}-tab`} hidden={tab !== kind} tabIndex={0}>
        {unstained && <p className="muted small">{t('copiedTable.unstainedHelp')}</p>}
        {!rows.length ? <p className="muted">{t('copiedTable.noRows')}</p> : <div className="matrix-table-scroll"><table className="copied-source-table" aria-label={t(`copiedTable.${kind}`)}>
          <thead><tr>{(unstained ? ['name', 'af', 'controlType', 'spectra', 'acquisitionTime', 'gain', 'notes'] : ['selected', 'source', 'dye', 'displayName', 'marker', 'controlType', 'emission', 'spectra', 'acquisitionTime', 'gain', 'notes', 'similarity']).map(column => <th key={column} scope="col">{t(`copiedTable.${column}`)}</th>)}</tr></thead>
          <tbody>{rows.map((row, rowIndex) => {
            const key = nativeCopiedRowKey(row.identity);
            const rowFocused = tab === kind && focused !== undefined && nativeCopiedRowKey(focused.identity) === key;
            const focusRow = () => setFocus({key, index: rowIndex});
            const alternatives = table.rows.filter(other => !other.is_unstained && other.dye === row.dye).length >= 2;
            const reason = row.selection.reason ? diagnostic(row.selection.reason) : undefined;
            const af = [...new Set([row.reference?.height, row.reference?.area].flatMap(pulse => pulse?.spectra.filter(spectrum => spectrum.auto_fluorescence === true).flatMap(spectrum => spectrum.dye ? [spectrum.dye] : []) ?? []))];
            return <tr key={key} id={`${id}-${kind}-row-${rowIndex}`} data-native-source-row={key} data-source-selected={row.selected} data-row-focused={rowFocused}
              tabIndex={rowFocused ? 0 : -1} aria-current={rowFocused ? 'true' : undefined} onFocus={focusRow}
              onClick={event => {focusRow(); if (!(event.target as Element).closest('button,input,select,summary,a')) event.currentTarget.focus();}}
              onKeyDown={event => {
                // Nested checkbox/details controls retain their own key semantics.
                if (event.target !== event.currentTarget || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                const index = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, rowIndex + (event.key === 'ArrowUp' ? -1 : 1)));
                setFocus({key: nativeCopiedRowKey(rows[index].identity), index});
                document.getElementById(`${id}-${kind}-row-${index}`)?.focus();
              }}>
              {unstained ? <><th scope="row">{row.dye}</th><td>{af.length ? af.join(', ') : unavailable}</td><td>{unavailable}</td></> : <>
                <td>{alternatives ? <input type="checkbox" checked={row.selected} disabled={!nativeCopiedSelectionAvailable(table, row, busy)} title={reason} aria-label={t('copiedTable.chooseSource', {dye: row.dye, source: row.source_name})} onChange={() => selectNativeCopiedSource(table, row, busy, onSelect)}/> : <span aria-label={t(row.selected ? 'copiedTable.selected' : 'copiedTable.notSelected')}>{row.selected ? '✓' : '—'}</span>}{reason && <span className="copied-source-reason muted small">{reason}</span>}</td>
                <th scope="row">{row.source_name}<small className="muted">{t(row.identity.kind === 'control' ? 'copiedTable.controlOrigin' : 'copiedTable.libraryOrigin')}</small></th>
                <td>{row.dye}</td><td>{unavailable}</td><td>{unavailable}</td><td>{unavailable}</td>
                <td title={row.emission_unavailable_reason ? diagnostic(row.emission_unavailable_reason) : undefined}>{row.emission_display === null ? unavailable : row.emission_display || t('copiedTable.noEmission')}</td>
              </>}
              <td><SpectrumInspector row={row}/></td><td>{unavailable}</td><td><GainInspector row={row}/></td><td>{unavailable}</td>{!unstained && <td title={row.similarity_unavailable_reason ? diagnostic(row.similarity_unavailable_reason) : undefined}>{nativeCopiedSimilarityDisplay(row)}</td>}
            </tr>;
          })}</tbody>
        </table></div>}
      </div>;
    })}
    <p className="muted small">{t('copiedTable.metadataUnavailable')}</p>
  </section>;
}
