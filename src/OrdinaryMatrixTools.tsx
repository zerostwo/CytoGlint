import { useLayoutEffect, useRef, useState } from 'react';
import { Copy, Download, Minus, Plus } from 'lucide-react';
import { useI18n } from './i18n';
import { formatNumber } from './display-number';
import { LatestPreviewQueue, stepPercent } from './quick-compensation';
import { inverseTable, INVERSE_CHANNEL_LIMIT, type CompensationInverse } from './ordinary-inverse';
import './styles/OrdinaryMatrixTools.css';

export async function navigateOrdinaryMatrix(
  event: React.KeyboardEvent<HTMLDivElement>,
  confirm: () => Promise<{ok:boolean}>,
  mounted: () => boolean,
  settling?: () => boolean,
) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const input = event.target;
  const moving = (event.metaKey || event.ctrlKey) && event.key.startsWith("Arrow");
  if (event.altKey || (!moving && (event.metaKey || event.ctrlKey || event.key !== "Tab"))) return;
  const fields = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>('td input:enabled'));
  let next: HTMLInputElement | undefined;
  if (moving) {
    const cell = input.closest("td")!;
    const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
    const direction = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
    const index = vertical ? "matrixColumn" : "matrixRow";
    const line = fields.filter(field => field.closest("td")!.dataset[index] === cell.dataset[index]);
    next = line[line.indexOf(input) + direction];
  } else {
    next = fields[fields.indexOf(input) + (event.shiftKey ? -1 : 1)];
  }
  // Let Tab leave the matrix at either boundary.
  if (!next && !moving) return;
  event.preventDefault();
  if (!next) return;
  await moveToOrdinaryCell(input, next, confirm, mounted, settling);
}

// The previous cell and its link mode are resolved asynchronously. Both can
// temporarily disable the table. Respect any newer focus or pointer intent.
export async function moveToOrdinaryCell(
  input: HTMLInputElement, next: HTMLInputElement,
  confirm: () => Promise<{ok:boolean}>, mounted: () => boolean,
  settling?: () => boolean,
) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const opts = {capture:true, signal:controller.signal};
  window.addEventListener("pointerdown", cancel, opts);
  window.addEventListener("keydown", cancel, opts);
  window.addEventListener("blur", cancel, {signal:controller.signal});
  const confirmed = await confirm();
  if (!confirmed.ok) { cancel(); return; }
  const move = (frames: number) => requestAnimationFrame(() => {
    if (controller.signal.aborted) return;
    if (!next.isConnected || !mounted() ||
        (document.activeElement !== input && document.activeElement !== document.body)) {
      cancel();
      return;
    }
    if (settling?.()) { move(2); return; }
    if (next.disabled && frames > 0) { move(frames - 1); return; }
    cancel();
    if (next.disabled) return;
    next.focus();
    next.select();
  });
  move(2);
}

// A trial is a read-only projection. Only release may open a real matrix
// transaction, including the normal pulse propagation and failure prompt.
interface SliderPreview {
  resolve:(value:number,current:()=>boolean)=>Promise<(() => void) | undefined>;
  restore:()=>void;
}
export function OrdinarySlider({pair, value, disabled, commit, preview, invalid, leaveField}:{
  preview?: SliderPreview;
  invalid?: boolean;
  leaveField?: () => void;
  pair:string; value:number; disabled:boolean; commit:(value:number)=>void;
}) {
  const zh = useI18n().locale === 'zh-CN';
  const [draft,setDraft] = useState<number | null>(null);
  const dragging = useRef(false), cancelled = useRef(false);
  const keyTarget = useRef<HTMLInputElement | HTMLButtonElement | null>(null);
  // Pending edits briefly disable the range. Preserve keyboard focus across
  // that transaction, unless the user already moved to a different control.
  useLayoutEffect(() => {
    const target = keyTarget.current;
    if (disabled || !target) return;
    keyTarget.current = null;
    if (target.isConnected && !target.disabled && document.activeElement === document.body)
      target.focus({preventScroll:true});
  });
  const change = (next:number) => {
    if (!disabled && Number.isFinite(next) && next!==value && next>=0 && next<=800) commit(next);
  };
  const [status,setStatus] = useState<'pending'|'visible'|'unavailable'>();
  const position = useRef(value);
  const queue = useRef<LatestPreviewQueue<number, (()=>void)|undefined> | null>(null);
  const restore = useRef<(()=>void) | null>(null);
  const reset = () => {
    queue.current?.cancel();
    queue.current = null;
    restore.current?.();
    restore.current = null;
    setStatus(undefined);
  };
  const stop = () => {
    if (!dragging.current) return;
    dragging.current = false;
    cancelled.current = true;
    reset();
    setDraft(null);
  };
  useLayoutEffect(() => {
    const escape = (event:KeyboardEvent) => {
      if (!dragging.current || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      stop();
    };
    window.addEventListener('keydown',escape,true);
    window.addEventListener('blur',stop);
    return () => {
      window.removeEventListener('keydown',escape,true);
      window.removeEventListener('blur',stop);
      stop();
    };
  },[pair,value,disabled,!!preview]);
  const move = (next:number) => {
    position.current = next;
    setDraft(next);
    if (!preview) return;
    if (next===value) { reset(); return; }
    setStatus('pending');
    if (!queue.current) {
      const unavailable = () => {
        restore.current?.();
        restore.current = null;
        setStatus('unavailable');
      };
      const session: LatestPreviewQueue<number, (()=>void)|undefined> = new LatestPreviewQueue(
        percent => preview.resolve(percent,()=>queue.current===session && position.current===percent),
        publish => {
          if (!publish) { unavailable(); return; }
          publish();
          restore.current = preview.restore;
          setStatus('visible');
        }, unavailable);
      queue.current = session;
    }
    queue.current.enqueue(next);
  };
  const label = (zh?'调节溢出百分比':'Adjust spillover percent')+' · '+pair;
  const current = draft ?? value;
  const readout = invalid ? '0–800%' : formatNumber(current)+'%';
  return <div className="ordinary-slider" data-dragging={draft!==null||undefined} data-preview={status} title={preview
      ? (zh?'拖动预览 · 松开更新草稿 · Esc 取消':'Drag to preview · Release to update draft · Esc to cancel')
      : (zh?'松开更新草稿 · Esc 取消':'Release to update draft · Esc to cancel')}>
    <strong title={pair}>{pair}</strong>
    <button className="button compact" aria-label={zh?'减少 0.01%':'Decrease by 0.01%'} disabled={disabled||value<=0}
      onPointerDown={event=>{if(leaveField)event.preventDefault();}}
      onClick={event=>{if (!event.detail) keyTarget.current=event.currentTarget; change(stepPercent(value,-.01));}}><Minus size={13}/></button>
    <input type="range" aria-label={label} min="0" max="800" step="0.01" value={current} disabled={disabled}
      aria-valuetext={readout}
      onPointerDown={event=>{
        if (event.button!==0 || !event.isPrimary) { event.preventDefault(); return; }
        cancelled.current=false;
        event.currentTarget.setPointerCapture(event.pointerId);
        dragging.current=true;
        position.current=value;
        // Mark the gesture before the thumb moves. An untouched press keeps
        // the exact coefficient even when the native range rounds its value.
        setDraft(value);
      }}
      onKeyDown={event=>{
        if (dragging.current) event.preventDefault();
        else cancelled.current=false;
      }}
      onChange={event=>{
        if (cancelled.current) return;
        if (dragging.current) move(event.currentTarget.valueAsNumber);
        else { keyTarget.current=event.currentTarget; change(event.currentTarget.valueAsNumber); }
      }}
      onPointerUp={()=>{
        const release=dragging.current;
        stop();
        if (release) change(position.current);
      }}
      onLostPointerCapture={stop} onPointerCancel={stop} onBlur={()=>{stop();leaveField?.();}}/>
    <button className="button compact" aria-label={zh?'增加 0.01%':'Increase by 0.01%'} disabled={disabled||value>=800}
      onPointerDown={event=>{if(leaveField)event.preventDefault();}}
      onClick={event=>{if (!event.detail) keyTarget.current=event.currentTarget; change(stepPercent(value,.01));}}><Plus size={13}/></button>
    <output data-invalid={invalid||undefined} title={invalid ? (zh?'请输入 0–800%':'Enter 0–800%') : current+'%'} aria-busy={status==='pending'}>{status==='unavailable' &&
      <span role="img" aria-label={zh?'暂时无法预览':'Preview unavailable'} title={zh?'暂时无法预览，松开后检查系数。':'Preview unavailable. Release to check the value.'}>! </span>}{readout}</output>
  </div>;
}

export function downloadCoefficientCsv(csv: string, name: string) {
  const data = new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(data);
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

export function OrdinaryInverse({result, labels}:{
  result:CompensationInverse; labels:string[];
}) {
  const zh=useI18n().locale==='zh-CN';
  const [percent,setPercent]=useState(true);
  const [message,setMessage]=useState<'pending'|'copied'|'manual'|null>(null);
  if (!result.ok) {
    const reasons = {
      invalid: zh?'请先检查参数和溢出矩阵。':'Check the parameters and spillover matrix first.',
      unstable: zh?'矩阵奇异或求逆不稳定，请检查溢出值。':'The matrix is singular or unstable. Check the spillover values.',
      size: zh?'此视图最多支持 '+INVERSE_CHANNEL_LIMIT+' 个参数。':'This view supports up to '+INVERSE_CHANNEL_LIMIT+' parameters.',
    };
    return <div role="alert" className="alert warning ordinary-inverse-error">
      {zh?'无法显示或导出逆矩阵。':'Inverse unavailable for viewing or export. '}{reasons[result.reason]}
    </div>;
  }
  const rows=result.rows;
  const copy = async () => {
    setMessage('pending');
    try { await navigator.clipboard.writeText(inverseTable(labels,rows,percent,'\t')); setMessage('copied'); }
    catch { setMessage('manual'); }
  };
  const download = () => downloadCoefficientCsv(
    inverseTable(labels,rows,percent,','), 'compensation-inverse-'+(percent?'percent':'coefficients')+'.csv',
  );
  const unit=percent?'%':'×1';
  const direction=zh?'实测 → 校正':'Measured → Corrected';
  return <div className="ordinary-inverse">
    <div className="ordinary-inverse-toolbar">
      <strong>{zh?'仅查看 · 全部矩阵参数':'Read only · All matrix parameters'}</strong>
      <select value={unit} aria-label={zh?'逆矩阵单位':'Inverse units'} disabled={message==='pending'}
        onChange={event=>{ setPercent(event.target.value==='%'); setMessage(null); }}>
        <option value="%">{zh?'百分比 (%)':'Percent (%)'}</option>
        <option value="×1">{zh?'系数 (×1)':'Coefficients (×1)'}</option>
      </select>
      <button className="button compact" disabled={message==='pending'} onClick={()=>void copy()}>
        <Copy size={13}/>{zh?'复制逆矩阵':'Copy inverse'}
      </button>
      <button className="button compact" onClick={download}><Download size={13}/>{zh?'导出 CSV':'Export CSV'}</button>
      {message==='copied'&&<span role="status">{zh?'已复制':'Copied'}</span>}
    </div>
    {message==='manual'&&<label>{zh?'选中以下内容并复制':'Select and copy this text'}
      <textarea autoFocus readOnly onFocus={event=>event.target.select()} value={inverseTable(labels,rows,percent,'\t')} rows={3}/>
    </label>}
    <div className="matrix-table-scroll">
      <table className="matrix-table">
        <thead><tr><th>{direction} ({unit})</th>{labels.map((label,i)=><th scope="col" key={i}>{label}</th>)}</tr></thead>
        <tbody>{rows.map((row,i)=><tr key={i}>
          <th scope="row">{labels[i]}</th>
          {row.map((v,j)=>{
            const number=percent?v*100:v;
            return <td key={j} title={labels[i]+' → '+labels[j]+' · '+number+' '+unit}>
              {formatNumber(number,percent?4:6)}
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
    <p className="muted small">
      {zh?'按溢出草稿计算。行是实测参数，列是校正参数。':'From the spillover draft. Rows are measured inputs, columns are corrected outputs.'}
      {' '}{percent?(zh?'100% = 系数 1。':'100% = 1. '):''}
      <span title={zh?'无穷范数条件数，达到 10⁶ 时不显示逆矩阵。':'Infinity-norm condition number. Inverse hidden at 10⁶ or above.'}>κ∞ = {formatNumber(result.condition,3)}</span>
    </p>
  </div>;
}
