import { useEffect, useMemo, useState } from 'react';
import { sampleDetails } from './bridge';
import { gainRows, gainScope, type GainRow } from './ordinary-gain-check';
import { formatFieldValue, formatNumber } from './display-number';
import { useI18n } from './i18n';
import type { Workspace, Sample } from './types';
import type { SampleDetail } from './sample-details';
import './styles/OrdinaryGainCheck.css';

type Request = ReturnType<typeof gainScope>;
type Review = { request: Request; rows: GainRow[]; unavailable: boolean };
const PER_PAGE = 60;
export function useOrdinaryGainCheck(
  workspace: Workspace,
  ordinary: boolean,
  source: Sample | undefined,
  specimenId: string | undefined,
  targets: string[],
) {
  const [attempt, retry] = useState(0);
  const request = useMemo(
    () => (ordinary && targets.length ? gainScope(workspace, source, specimenId, targets) : null),
    [workspace, ordinary, source, specimenId, targets, attempt],
  );
  const [result, setResult] = useState<Review>();
  const [accepted, accept] = useState<Review>();
  const [offset, move] = useState(0);
  useEffect(() => {
    move(0);
    accept(undefined);
    setResult(undefined);
    if (!request) return;
    let stale = false;
    const ids = [...new Set([...request.sources, ...request.targets])];
    // Let a burst of selections settle. Each response belongs to exactly
    // this workspace snapshot and selection; changes invalidate it immediately.
    const timer = setTimeout(async () => {
      try {
        const data: SampleDetail[] = [];
        for (let i = 0; i < ids.length; i += 24) {
          const batch = ids.slice(i, i + 24);
          const records = await sampleDetails(batch);
          if (stale) return;
          if (
            !Array.isArray(records) ||
            records.length !== batch.length ||
            records.some((r) => !batch.includes(r.sample_id))
          )
            throw Error('Mismatched sample details');
          data.push(...records);
        }
        setResult({ request, rows: gainRows(workspace, request, data), unavailable: false });
      } catch {
        if (!stale) setResult({ request, rows: gainRows(workspace, request, []), unavailable: true });
      }
    }, 70);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [request, workspace]);
  const { locale } = useI18n();
  const zh = locale === 'zh-CN',
    l = (en: string, cn: string) => (zh ? cn : en);
  const names = useMemo(() => new Map(workspace.samples.map((s) => [s.id, s.name])), [workspace]);
  if (!request) return { panel: null, blocked: false };
  const current = result?.request === request ? result : undefined;
  const rows = current?.rows ?? [];
  const conflicts = rows.filter((r) => r.different).length;
  const unknown = rows.filter((r) => r.unknown).length;
  const confirmed = !!current && accepted === current;
  const blocked = !current || (conflicts > 0 && !confirmed);
  const name = (id: string) => (names.get(id) ?? '—') + ' · ' + id;
  const mode = (linear?: boolean) =>
    linear === undefined ? '?' : linear ? l('linear', '线性') : l('nonlinear', '非线性');
  function cell({ from: a, to: b }: GainRow, key: 'gain' | 'amplifier' | 'voltage') {
    const value = (v?: number, peer?: number) =>
      v === undefined ? '—' : formatFieldValue(String(v), String(peer), 3);
    const x = a[key],
      y = b[key];
    const extra = key === 'gain' && !!(a.detector || b.detector);
    const changed =
      (x !== undefined && y !== undefined && x !== y) ||
      (extra &&
        ((a.linear !== undefined && b.linear !== undefined && a.linear !== b.linear) ||
          (a.detector !== undefined && b.detector !== undefined && a.detector !== b.detector)));
    return (
      <td data-changed={!!changed}>
        {x === undefined && y === undefined ? '—' : value(x, y) + ' → ' + value(y, x)}
        {extra && (
          <small>
            {a.detector ?? '—'} ({mode(a.linear)}) → {b.detector ?? '—'} ({mode(b.linear)})
          </small>
        )}
      </td>
    );
  }
  const panel = (
    <section className="gain-check" aria-label={l('Acquisition gain', '采集增益')} aria-busy={!current}>
      <header>
        <strong>{l('Acquisition gain', '采集增益')}</strong>
        <span role="status">
          {!current
            ? l('Reading records…', '正在读取记录…')
            : l('Differences', '差异') +
              ' ' +
              formatNumber(conflicts, 0) +
              ' · ' +
              l('Unknown detector gain or mode', '探测器增益或模式未知') +
              ' ' +
              formatNumber(unknown, 0)}
        </span>
        <button
          type="button"
          className="button compact"
          disabled={!current}
          onClick={() => retry((n) => n + 1)}
        >
          {l('Refresh', '刷新')}
        </button>
      </header>
      {current && (
        <>
          {(request.incomplete || !rows.length) && (
            <p className="inline-warning">
              {l(
                'The source or channel list is incomplete. Some gains are unknown.',
                '来源或通道不全，部分增益未知。',
              )}
            </p>
          )}
          {current.unavailable && (
            <p className="inline-warning">
              {l(
                'FCS fields unavailable. Showing native records only.',
                'FCS 记录不可用，仅显示原生采集记录。',
              )}
            </p>
          )}
          {!!rows.length && (
            <div className="gain-list">
              <table>
                <thead>
                  <tr>
                    <th>{l('Channel', '通道')}</th>
                    <th>{l('Source', '来源')}</th>
                    <th>{l('Target', '目标')}</th>
                    <th>{l('Detector gain', '探测器增益')}</th>
                    <th>{l('Amplifier', '放大增益')} $PnG</th>
                    <th>{l('Voltage', '电压')} $PnV</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(offset, offset + PER_PAGE).map((r, i) => (
                    <tr key={offset + i} data-different={r.different}>
                      <th>{r.parameter}</th>
                      <td title={name(r.source)}>{name(r.source)}</td>
                      <td title={name(r.target)}>{name(r.target)}</td>
                      {cell(r, 'gain')}
                      {cell(r, 'amplifier')}
                      {cell(r, 'voltage')}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows.length > PER_PAGE && (
            <div className="gain-pages">
              <button
                type="button"
                className="button compact"
                disabled={!offset}
                onClick={() => move(offset - PER_PAGE)}
              >
                {l('Previous', '上一页')}
              </button>
              {offset + 1}–{Math.min(rows.length, offset + PER_PAGE)} / {rows.length}
              <button
                type="button"
                className="button compact"
                disabled={offset + PER_PAGE >= rows.length}
                onClick={() => move(offset + PER_PAGE)}
              >
                {l('Next', '下一页')}
              </button>
            </div>
          )}
          <p>
            {l(
              'Source → target. — or ? means unknown. Verify matching detector gains separately. Amplifier gain and voltage cannot establish a match.',
              '来源 → 目标。— 或 ? 表示未知。请核实探测器增益一致，放大增益和电压不能代替此核对。',
            )}
          </p>
          {!!conflicts && (
            <label className="gain-ack">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => accept(e.target.checked ? current : undefined)}
              />
              {l(
                'I reviewed the differences. Different gains can invalidate compensation.',
                '我已核对差异。增益不同可能导致补偿失效。',
              )}
            </label>
          )}
        </>
      )}
    </section>
  );
  return { panel, blocked };
}
