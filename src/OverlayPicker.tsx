import { compactSource } from "./overlay-workspace";
import { useId, useLayoutEffect, useMemo, useState } from "react";
import { overlayGateOptions, overlayGateProblem, overlaySampleRows, type ProjectionChoice } from "./overlay-query";
import type { OverlayLayer } from "./overlay-data";

type Props = {
  zh: boolean;
  name: string;
  title: (c: ProjectionChoice) => string;
  sampleLabel: (sample: ProjectionChoice["sample"]) => string;
  sources: ProjectionChoice[];
  layers: OverlayLayer[];
  capacity: number;
  omitted: {sample: ProjectionChoice["sample"]; reason: string}[];
  samples: boolean;
  changeMode: (samples: boolean) => void;
  add: (ids: string[], close: boolean) => void;
  cancel: () => void;
  pending: (hasSelection: boolean) => void;
};

export function OmittedOverlays({omitted,zh,sampleLabel}:Pick<Props,"omitted"|"zh"|"sampleLabel">) {
  return (
    <details className="overlay-unmatched">
      <summary>{zh ? "不可叠加" : "Unavailable"} · {omitted.length}</summary>
      <ul>{omitted.map(({sample,reason})=>
        <li key={sample.id} data-overlay-source={sample.id}>
          <b>{sampleLabel(sample)}</b><span>{reason}</span>
        </li>)}</ul>
    </details>
  );
}

export default function OverlayPicker({
  zh, name, title, sampleLabel, sources, layers, capacity, omitted, samples, changeMode, add, cancel, pending: setPending,
}: Props) {
  const [query, setQuery] = useState("");
  const [selection, select] = useState<string[]>([]);
  const hasSelection = selection.length > 0;
  useLayoutEffect(() => {
    setPending(hasSelection);
    return () => setPending(false);
  }, [hasSelection, setPending]);
  const parent = sources[0].gate;
  const initial = parent === null ? null : undefined;
  const [gate, setGate] = useState<string | null | undefined>(initial);
  const group = useId();
  const reset = () => { select([]); setGate(initial); };
  const rows = useMemo(() => overlaySampleRows(sources, layers, true), [sources, layers]);
  const pending = new Set(layers.map(row => row.id));
  const search = query.trim().toLowerCase();
  const matches = (text: string) => !search || text.toLowerCase().includes(search);
  const selectedRows = rows.filter(row => selection.includes(row.choice.id));
  const options = overlayGateOptions(selectedRows, parent !== null, gate);
  const targets = samples ? options.find(o => o.name === gate)?.ids ?? [] : selection;
  const choices = samples
    ? rows.filter(row => matches(title(row.choice)) || [...row.gates.keys()].some(g => g !== null && matches(g)))
        .map(row => row.choice)
    : sources.filter(c => !pending.has(c.id) && matches(title(c)));
  // Changes to the other layers must not let the Add button apply a subset.
  const selected = choices.filter(c => selection.includes(c.id)).map(c => c.id);
  const complete = targets.length === selection.length && selected.length === selection.length;
  const enough = complete && targets.length > 0 && targets.length <= capacity;
  const queryName = zh ? "筛选样本或父群" : "Filter samples or parents";
  const all = zh ? "全部事件" : "All events";
  const auto = zh ? "自动匹配" : "Auto";
  const hint = zh ? "同名门优先，无同名门时用全部" : "Same gate name, otherwise All";
  const gateLabel = (value: string | null | undefined) => value === undefined ? auto : value === null ? all
    : value === all || value === auto ? (zh ? "门 · " : "Gate · ") + value : value;
  const resolved = selectedRows.map(row => gateLabel(row.choice.gate));
  const summary = [...new Set(resolved)].map(label => label + " × " + resolved.filter(v => v === label).length).join(" · ");
  const automatic = new Set(rows.map(row => row.auto));
  // Keep the actual tube and resulting population paired. Counts alone do
  // not identify which member of a mixed selection falls back to All.
  const selectedDetails = samples ? selectedRows.map(row=>{
    const sample=row.choice.sample;
    const target=gate===undefined?row.auto:row.gates.get(gate);
    const actual=gate===undefined?row.choice.gate:gate;
    const requested=gate===undefined?parent:gate;
    const problem = target ? undefined : overlayGateProblem(sample,requested,zh)
      ?? (requested!==null && !sample.gates.some(g=>g.name===requested) && gate!==undefined
        ? (zh?"没有此门":"Gate not found") : (zh?"已添加":"Already added"));
    const fallback=!!target && gate===undefined && parent!==null && actual===null;
    const label=problem ?? (fallback ? (zh?"无同名门 → ":"No matching gate → "):"")+gateLabel(actual);
    return {id:sample.id,name:sampleLabel(sample),label,fallback,problem};
  }) : [];
  const fallback=selectedDetails.filter(d=>d.fallback);
  const blocked=selectedDetails.filter(d=>d.problem);
  const labels = choices.map(c => {
    const label = samples ? sampleLabel(c.sample) : title(c);
    const short = samples ? compactSource(label.replace(/\.(?:fcs|ncf)$/i, ""), 21) : compactSource(label, 25);
    const tooltip = samples && gate === undefined && automatic.has(c.id)
      ? label + " · " + gateLabel(c.gate) : label;
    return { short, tooltip };
  });
  // Preserve selectable identities even if two long names have identical ends.
  const numbered = new Set(labels.map(row => row.short)).size !== labels.length;
  const submit = (close: boolean) => {
    if (!enough) return;
    add(targets, close);
    reset();
  };
  return (
    <div className="overlay-picker" role="group" aria-label={name} onKeyDown={e => {
      if (e.defaultPrevented || e.nativeEvent.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (e.target instanceof HTMLInputElement && e.target.type === "search" && query) {
          setQuery("");
          reset();
        } else cancel();
      } else if (e.key === "Enter" && !(e.target as Element).closest("button,summary")) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) submit(true);
      }
    }}>
      <div className="overlay-choice-mode">
        {[true, false].map(mode =>
          <button key={String(mode)} type="button" aria-pressed={mode === samples}
            onClick={() => { if (mode !== samples) { reset(); changeMode(mode); } }}>
            {mode ? zh ? "样本" : "Samples" : zh ? "所有群体" : "Populations"}
          </button>
        )}
        <small>{selected.length} / {capacity}</small>
      </div>
      <input type="search" aria-label={queryName} placeholder={queryName} value={query}
        onChange={e => {setQuery(e.target.value); reset();}}/>
      {!!omitted.length && <OmittedOverlays omitted={omitted} zh={zh} sampleLabel={sampleLabel}/>}
      <div className="overlay-pick-pair" data-samples={samples}>
        <small>{zh ? "Ctrl / Shift 多选" : "Ctrl / Shift to select"}</small>
        {samples && <small>{zh ? "门" : "Gate"}</small>}
        <select multiple aria-label={name} value={selected}
          size={samples ? 5 : Math.min(6, Math.max(2, choices.length))}
          onChange={e => {
            const ids = [...e.target.selectedOptions].map(o => o.value);
            select(ids);
            if (!ids.length) setGate(initial);
          }}>
          {choices.length === 0 && <option value="" disabled>{zh ? "没有匹配项" : "No matches"}</option>}
          {choices.map((c, i) => (
            <option key={c.id} value={c.id} title={labels[i].tooltip}>
              {numbered ? "#" + (i + 1) + " " : ""}{labels[i].short}
            </option>
          ))}
        </select>
        {samples && (
          <div className="overlay-pick-gates" role="radiogroup" aria-label={zh ? "门" : "Gate"}>
            {options.map(({ name: value, count, ids }) => {
              const label = gateLabel(value);
              const disabled = !ids.length;
              return (
                <label key={JSON.stringify([typeof value, value])} title={value === undefined ? hint : label}>
                  <input type="radio" name={group} aria-label={label}
                    disabled={disabled} checked={gate === value} onChange={() => setGate(value)} />
                  <span>{label}</span>
                  {disabled && selectedRows.length > 0 && <small>{count}/{selectedRows.length}</small>}
                </label>
              );
            })}
          </div>
        )}
      </div>
      {samples && selected.length > 0 && (
        blocked.length || fallback.length ? (
          <details className="overlay-unmatched overlay-resolved" data-blocked={!!blocked.length}>
            <summary>
              <span role={blocked.length?"alert":"status"}>
                {blocked.length ? (zh?"无法添加":"Cannot add")+" · "+blocked.length :
                  (zh?"无同名门 → 全部事件":"No matching gate → All events")+" · "+fallback.length}
              </span>
            </summary>
            <ul>{selectedDetails.map(d=><li key={d.id} data-overlay-source={d.id} data-fallback={d.fallback} data-invalid={!!d.problem}>
              <b>{d.name}</b><span>{d.label}</span>
            </li>)}</ul>
          </details>
        ) : !complete
          ? <small role="alert">{zh ? "请重新选择样本" : "Reselect samples"}</small>
          : gate === undefined && <small className="overlay-auto-summary" title={summary}>{auto} · {summary}</small>
      )}
      {selected.length > capacity && (
        <small role="alert">{zh ? "最多再选 " + capacity + " 层" : "Select up to " + capacity + " more"}</small>
      )}
      <div>
        {[false, true].map(close => (
          <button type="button" key={String(close)} disabled={!enough}
            onClick={() => submit(close)} aria-keyshortcuts={close ? "Enter" : undefined}>
            {close ? (zh ? "添加并关闭" : "Add & close") : zh ? "添加" : "Add"}
          </button>
        ))}
        <button type="button" onClick={cancel} aria-keyshortcuts="Escape">{zh ? "关闭" : "Close"}</button>
      </div>
    </div>
  );
}
