import { formatNumber } from "./display-number";
import NumberField from "./NumberField";
import {residualPairAllowed} from './residual-edit';
import { useI18n } from "./i18n";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Ellipsis, Grid3X3, Info, SlidersHorizontal, RotateCcw, RotateCw, TriangleAlert } from "lucide-react";
import "./styles/QuickCompensation.css";
import QuickComparison, {type ComparisonChoice,type ComparisonReader} from "./QuickComparison";
import {comparisonKey, comparisonRows, type ComparisonDraft} from "./quick-comparison";
import * as bridge from "./bridge";
import type { CompensationState, Sample, Workspace } from "./types";
import type { DetectorMatrixLayout } from "./detector-matrix";
import {
  SerialInteractionQueue,
  QuickGesture,
  mixedPulseStatus,
  type MixedPulseStatus,
  quickPercent,
  residualChannels,
  spectralOutputsInactive,
  fluorescenceEligibility,
  stepPercent,
  heldStepPercent,
  quickSliderRange,
  quickConfirmation,
  quickIdentity,
  typedPercent,
  type QuickCell,
  type QuickConfirmation,
  type QuickInput,
  type QuickResolution,
} from "./quick-compensation";

type HeldAdjustment = {
  key?: string;
  delta: number;
  pointer?: { id: number; control: HTMLElement; x: number; y: number };
  timer?: number;
  running: boolean;
  advance: () => void;
};

function Slider({
  source,
  target,
  label,
  value,
  vertical,
  spectral,
  mixed,
  disabled,
  onMotion,
  onPreview,
  onCommit,
  onClearPreview,
  onCancel,
  plotId,
  expectedModel,
  onInteraction,
}: {
  plotId:string;
  expectedModel:CompensationState|null;
  onInteraction:(active:boolean, settled?:QuickInput)=>void;
  source: number;
  target: number;
  label: string;
  value: number;
  vertical: boolean;
  spectral: boolean;
  mixed?: MixedPulseStatus;
  disabled: boolean;
  onMotion: (input: QuickInput) => void;
  onPreview: (input: QuickInput, resolved?: number) => void;
  onCommit: (input: QuickInput) => Promise<boolean>;
  onClearPreview: () => void;
  onCancel: () => void;
}) {
  const { t,diagnostic,locale } = useI18n();
  const numericOnly = !!mixed && mixed !== "single";
  const [draft, setDraft] = useState(String(value)),
    [invalid, setInvalid] = useState(false),
    [dragging, setDragging] = useState(false),[resolving,setResolving]=useState(false),[finishing,setFinishing]=useState(false),[resolveError,setResolveError]=useState('');
  const warningId = useId();
  const [minimum, maximum] = quickSliderRange(value, spectral),
    inputMin = spectral ? -99 : 0,
    inputMax = spectral ? 99 : 800;
  const [pointerValue,followPointer]=useState<number>();
  const current = useRef(value),
    drag = useRef(false),
    hold = useRef<HeldAdjustment | undefined>(undefined),
    motion = useRef<{ id: number; start: number; extent: number; last: number } | undefined>(undefined),
    track = useRef<HTMLDivElement>(null);
  const numericEdited=useRef(false),gesture=useRef(new QuickGesture());
  const alive=useRef(true),generation=useRef(0),ending=useRef(false),last=useRef<QuickInput|null>(null),lastFailed=useRef(false);
  const resolver=useRef<SerialInteractionQueue<number,number,QuickResolution>|null>(null);
  if(!resolver.current)resolver.current=new SerialInteractionQueue(value,
    (percent,previous)=>bridge.resolveQuickCompensation({source,target,percent,plot_id:plotId,interaction:{previous_percent:previous,expected_model:expectedModel}}),
    result=>result.percent,
    (result,percent,previous,pending)=>{
      if(!alive.current)return;
      gesture.current.accept(previous,result.percent,result.operator_changed);
      current.current=result.percent;
      setDraft(String(result.percent));
      setInvalid(false);
      setResolveError('');
      lastFailed.current=false;
      last.current={source,target,percent,interaction:{previous_percent:previous,expected_model:expectedModel}};
      // Keep the request and previous coefficient for exact retry replay.
      if(!pending) onPreview(last.current, result.percent);
    },
    cause=>{if(alive.current){gesture.current.reject();lastFailed.current=true;setResolveError(cause instanceof Error?cause.message:String(cause));}},
    bridge.usingServerWell() ? (values,previous)=>bridge.resolveQuickBatch({
      source,target,values,plot_id:plotId,interaction:{previous_percent:previous,expected_model:expectedModel}
    }) : undefined);
  const stopHold = () => {
    window.clearTimeout(hold.current?.timer);
    hold.current = undefined;
  };
  const cancelInteraction=()=>{stopHold();generation.current++;resolver.current?.cancel();last.current=null;lastFailed.current=false;gesture.current=new QuickGesture();ending.current=false;drag.current=false;motion.current=undefined;setDragging(false);setFinishing(false);setResolving(false);onInteraction(false);};
  const abortDrag = () => {
    if (!drag.current) return;
    const pointer = hold.current?.pointer;
    const id = pointer?.id ?? motion.current?.id;
    const captured = pointer?.control ?? track.current;
    cancelInteraction();
    if (id != null && captured?.hasPointerCapture(id)) captured.releasePointerCapture(id);
    current.current = value;
    setDraft(String(value));
    onCancel();
  };
  useEffect(()=>{alive.current=true;return()=>{stopHold();alive.current=false;generation.current++;resolver.current?.cancel();};},[]);
  useLayoutEffect(() => {
    if (!dragging) return;
    // Pointer-up can arrive before React remounts the cancelled slider.
    // Invalidate the gesture synchronously, even when focus is in the panel.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      abortDrag();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", abortDrag);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", abortDrag);
    };
  }, [dragging, value, onCancel]);
  useLayoutEffect(()=>{if(disabled){stopHold();motion.current=undefined;generation.current++;resolver.current?.cancel();drag.current=false;ending.current=false;last.current=null;setDragging(false);setFinishing(false);setResolving(false);}},[disabled]);
  const update=(percent:number)=>{
    if(disabled||ending.current)return;
    onMotion({source, target, percent});
    onInteraction(true);setResolving(true);setResolveError('');
    const token=generation.current;
    return resolver.current!.enqueue(percent).then(async()=>{
      await resolver.current!.flush();
      if(!alive.current || token!==generation.current)return;
      setResolving(false);
      // Hide the prior result from pointer movement until the last queued
      // resolution has succeeded. Never show a value after release or cancel.
      if(drag.current && !lastFailed.current && last.current)onInteraction(true,last.current);
    });
  };
  const finishInteractive=async()=>{
    if(ending.current)return;ending.current=true;setFinishing(true);const token=generation.current;
    await resolver.current!.flush();
    if(!alive.current||token!==generation.current)return;
    setResolving(false);
    const input=last.current;
    if(lastFailed.current){current.current=value;setDraft(String(value));onCancel();}
    if(input&&!lastFailed.current){const ok=await onCommit({...input,finalize_pulses:!mixed && gesture.current.shouldFinalize(spectral)});if(!alive.current||token!==generation.current)return;if(!ok){current.current=value;setDraft(String(value));}}
    ending.current=false;setFinishing(false);setResolving(false);onInteraction(false);
  };
  const interactive=(percent:number)=>{if(disabled||ending.current||drag.current)return;gesture.current=new QuickGesture();update(percent);void finishInteractive();};
  const commit=async(percent:number)=>{
    cancelInteraction();current.current=percent;setDraft(String(percent));setInvalid(false);setResolveError('');
    ending.current=true;setFinishing(true);onInteraction(true);const token=generation.current;
    const ok=await onCommit({source,target,percent});
    if(alive.current&&token===generation.current){ending.current=false;setFinishing(false);onInteraction(false);if(!ok){current.current=value;setDraft(String(value));}}
  };
  const finishInput = () => {
    if(!numericEdited.current)return;numericEdited.current=false;
    const number = typedPercent(draft, value, spectral);
    if (number !== undefined && number !== value) {
      void commit(number);
      return;
    }
    setDraft(String(value));
    current.current = value;
    setInvalid(false);
    onClearPreview();
  };
  const coordinate = (e: React.PointerEvent) => vertical ? e.clientY : e.clientX;
  const beginGesture = () => {
    onInteraction(true);
    last.current = null;
    lastFailed.current = false;
    gesture.current = new QuickGesture();
    drag.current = true;
    followPointer(undefined);
    setDragging(true);
  };
  const releaseGesture = () => {
    stopHold();
    motion.current = undefined;
    drag.current = false;
    onInteraction(true);
    setDragging(false);
    void finishInteractive();
  };

  // Repeats use the same private preview and cancellation path as a drag.
  // Derive each step from the previous resolved value. On a slow connection
  // never build up a backlog that could keep changing the value on release.
  const beginHold = (delta: number, key?: string, event?: React.PointerEvent<HTMLElement>) => {
    if (disabled || ending.current || drag.current) return;
    if (event && (event.button !== 0 || !event.isPrimary)) return;
    const pointer = event && { id: event.pointerId, control: event.currentTarget, x: event.clientX, y: event.clientY };
    if (pointer) {
      event?.preventDefault();
      pointer.control.setPointerCapture(pointer.id);
    }
    beginGesture();
    const press: HeldAdjustment = { delta, key, pointer, running: false, advance };
    hold.current = press;
    function advance() {
      if (hold.current !== press || press.running || lastFailed.current) return;
      let limit: number | undefined;
      if (pointer && last.current) {
        const { control, x, y } = pointer;
        if (!control.contains(document.elementFromPoint(x, y))) return;
        if (control === track.current) {
          const rect = control.getBoundingClientRect();
          const thumb = control.querySelector(".quick-thumb")?.getBoundingClientRect();
          if (!thumb || !rect.width || !rect.height) return;
          const ratio = vertical ? (y - rect.top) / rect.height : 1 - (x - rect.left) / rect.width;
          const half = (vertical ? thumb.height / rect.height : thumb.width / rect.width) / 2;
          limit = minimum + (ratio - Math.sign(delta) * half) * (maximum - minimum);
        }
      }
      const next = heldStepPercent(current.current, delta, spectral, [minimum, maximum], limit);
      if (next === undefined) return;
      press.running = true;
      followPointer(next);
      void update(next)?.finally(() => { press.running = false; });
    }
    advance();
    // Cursor keys follow OS repeat. Space and Enter on the end buttons
    // behave like a pointer press, including on systems without key repeat.
    if (pointer || key === " " || key === "Enter") {
      const repeat = () => {
        if (hold.current !== press) return;
        advance();
        press.timer = window.setTimeout(repeat, 100);
      };
      press.timer = window.setTimeout(repeat, 420);
    }
  };
  const pointerId = () => hold.current?.pointer?.id ?? motion.current?.id;
  const endKey = (event: React.KeyboardEvent) => {
    if (hold.current?.key !== event.key) return;
    event.preventDefault();
    event.stopPropagation();
    releaseGesture();
  };
  const blurKey = () => { if (hold.current?.key) abortDrag(); };
  const stepHandlers = (delta: number) => ({
    "data-step": delta > 0 ? "increase" : "decrease",
    "aria-disabled": disabled || finishing,
    disabled,
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== " " && event.key !== "Enter") return;
      // Suppress the browser's synthetic click even on repeat or cancel.
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey)
        beginHold(delta, event.key);
    },
    onKeyUp: endKey,
    onBlur: blurKey,
    "data-held": hold.current?.delta === delta || undefined,
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => beginHold(delta, undefined, event),
    // Preserve click-only activation by assistive technology.
    onClick: (event: React.MouseEvent) => {
      if (!event.detail) interactive(stepPercent(current.current, delta, spectral));
    },
  });
  const moveThumb = (e: React.PointerEvent) => {
    const dragInfo = motion.current;
    if (!drag.current || !dragInfo || e.pointerId !== dragInfo.id || disabled) return;
    // Track displacement from the press, not the absolute cursor position.
    // Grabbing an edge of the thumb must not move the coefficient on its own.
    const offset = (coordinate(e) - dragInfo.start) * (vertical ? 1 : -1);
    const raw = value + offset * (maximum - minimum) / dragInfo.extent;
    const next = offset === 0 ? value : stepPercent(Math.max(minimum, Math.min(maximum, raw)), 0, spectral);
    if (next === dragInfo.last) return;
    dragInfo.last = next;
    followPointer(next);
    update(next);
  };
  // A retry may resolve to a safe coefficient different from the request.
  const shown = (dragging || finishing) && resolving ? pointerValue ?? current.current : current.current;
  // During a gesture the readout and accessible slider own the live value.
  // Writing the hidden native field also rebuilds its internal text on every
  // move. Sync it as soon as the readout closes, including retry and cancel.
  const fieldNumber = dragging ? value : shown;
  // A typed coefficient can exceed the initial drag scale. Expand its
  // displayed range without changing the sensitivity of an ongoing gesture.
  const [displayMin, displayMax] = numericEdited.current && !dragging && (shown < minimum || shown > maximum)
    ? quickSliderRange(shown, spectral) : [minimum, maximum];
  const fraction = Math.max(0, Math.min(1, (shown - displayMin) / (displayMax - displayMin)));
  const position = (vertical ? fraction : 1 - fraction) * 100;
  const holdHint = locale === "zh-CN" ? "按住连续调节 · 松开应用 · Esc 取消" : "Hold to repeat · Release to apply · Esc to cancel";
  const direction = numericOnly ? label : label + " · " + t(vertical ? "signal.increaseDown" : "signal.increaseLeft") + " · PgUp/PgDn ±0.1% · " + holdHint;
  const warning = resolveError ? diagnostic(resolveError)
    : invalid ? t("signal.percentRange", { min: inputMin, max: inputMax }) : "";
  return (
    <div className={`quick-slider ${vertical ? "vertical" : "horizontal"}`} role="group" aria-label={label}>
      {dragging && <span className="quick-readout" aria-hidden="true">
        <span>{label}</span><b>{formatNumber(shown)}%</b>
      </span>}
      {!numericOnly && <div className="quick-slider-control" title={direction}
        onPointerMove={event => {
          const pointer = hold.current?.pointer;
          if (pointer && pointer.id === event.pointerId) {
            pointer.x = event.clientX;
            pointer.y = event.clientY;
          } else moveThumb(event);
        }}
        onPointerUp={event => {
          if (!drag.current || pointerId() !== event.pointerId) return;
          moveThumb(event);
          releaseGesture();
        }}
        onLostPointerCapture={event => { if (pointerId() === event.pointerId) abortDrag(); }}
        onPointerCancel={event => { if (pointerId() === event.pointerId) abortDrag(); }}
      >
        <button
          className="quick-step"
          aria-label={t(
            vertical ? "signal.decreaseStep" : "signal.increaseStep",
            { direction: label },
          )}
          {...stepHandlers(vertical ? -0.01 : 0.01)}
        >
          <span aria-hidden="true" />
        </button>
        <div
          ref={track}
          role="slider"
          tabIndex={disabled||finishing ? -1 : 0}
          aria-label={t("signal.sliderAria", { direction: label })}
          aria-valuemin={displayMin}
          aria-valuemax={displayMax}
          aria-valuenow={Math.max(displayMin, Math.min(displayMax, shown))}
          aria-valuetext={t("signal.percentValue", { value: formatNumber(shown) })}
          aria-orientation={vertical ? "vertical" : "horizontal"}
          aria-busy={resolving}
          title={resolving ? t("signal.resolvingQuick") : direction + " · " + formatNumber(shown) + "%"}
          aria-disabled={disabled||finishing}
          onDoubleClick={() => {
            if (spectral && !disabled&&!finishing) interactive(0);
          }}
          className={`quick-track ${dragging ? "dragging" : ""}`}
          onPointerDown={(event) => {
            if (disabled||finishing||drag.current||event.button!==0||!event.isPrimary) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const extent = vertical ? rect.height : rect.width;
            if (!extent) return;
            event.preventDefault();
            if ((event.target as HTMLElement).closest(".quick-thumb")) {
              motion.current = { id: event.pointerId, start: coordinate(event), extent, last: value };
              beginGesture();
              event.currentTarget.setPointerCapture(event.pointerId);
            } else {
              const ratio = vertical ? (event.clientY - rect.top) / extent : 1 - (event.clientX - rect.left) / extent;
              const clicked = minimum + ratio * (maximum - minimum);
              beginHold(clicked > current.current ? 0.1 : -0.1, undefined, event);
            }
          }}
          aria-description={holdHint}
          aria-keyshortcuts={vertical ? "ArrowDown ArrowUp PageUp PageDown" : "ArrowLeft ArrowRight PageUp PageDown"}
          onKeyDown={event => {
            if (event.altKey || event.metaKey || event.ctrlKey) return;
            const delta = event.key === (vertical ? "ArrowDown" : "ArrowLeft") ? .01
              : event.key === (vertical ? "ArrowUp" : "ArrowRight") ? -.01
              : event.key === "PageUp" ? .1 : event.key === "PageDown" ? -.1 : 0;
            if (!delta) return;
            event.preventDefault();
            event.stopPropagation();
            if (hold.current?.key === event.key) hold.current.advance();
            else if (!event.repeat) beginHold(delta, event.key);
          }}
          onKeyUp={endKey}
          onBlur={blurKey}
        >
          <span className="quick-track-line" />
          {spectral && (
            <span
              className="quick-zero"
              onPointerDown={(e) => e.stopPropagation()}
              style={
                vertical
                  ? { top: `${(-displayMin / (displayMax - displayMin)) * 100}%` }
                  : { left: `${(displayMax / (displayMax - displayMin)) * 100}%` }
              }
              title={t("signal.zeroTrack")}
            />
          )}
          <span
            className="quick-thumb"
            style={
              vertical ? { top: `${position}%` } : { left: `${position}%` }
            }
          />
        </div>
        <button
          className="quick-step"
          aria-label={t(
            vertical ? "signal.increaseStep" : "signal.decreaseStep",
            { direction: label },
          )}
          {...stepHandlers(vertical ? 0.01 : -0.01)}
        >
          <span aria-hidden="true" />
        </button>
      </div>}
      <label className="quick-number" title={warning || direction}>
        <b aria-hidden="true"><span className="quick-source">{vertical ? "X→" : "Y→"}</span>{vertical ? "Y" : "X"}</b>
        <NumberField
          type="number"
          aria-label={t("signal.numberAria", { direction: label })}
          aria-invalid={!!warning}
          aria-describedby={warning ? warningId : undefined}
          style={{ width: Math.min(6, Math.max(3, formatNumber(fieldNumber).length)) + 0.5 + "ch" }}
          title={warning || direction}
          min={inputMin}
          max={inputMax}
          step="0.01"
          value={dragging || finishing ? fieldNumber : draft}
          disabled={disabled||finishing||resolving||dragging}
          onChange={(event) => {
            numericEdited.current=true;setDraft(event.target.value);
            const number = typedPercent(event.target.value, value, spectral);
            // Never leave the last valid plot or its statistics behind an
            // empty/out-of-range field. Keep the raw draft so typing can continue.
            setResolveError("");
            setInvalid(number === undefined);
            current.current = number ?? value;
            if (number === undefined || number === value) onClearPreview();
            else onPreview({ source, target, percent: number });
          }}
          onBlur={finishInput}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              if (invalid) event.currentTarget.select();
              else event.currentTarget.blur();
            }
            if (event.key === "Escape") {
              numericEdited.current=false;
              current.current = value;
              setDraft(String(value));
              setInvalid(false);
              onCancel();
            }
          }}
        />
        <span>%</span>
      </label>
      {warning && <span className={invalid ? "quick-input-warning" : "quick-feedback"}
        id={warningId} role="alert" title={warning}>{warning}</span>}
      {/* Keep the status node in place. Repeated insertion/removal while dragging
          forces the browser to re-evaluate ancestor :has() selectors. */}
      <span className="quick-feedback" role="status" style={{ display: resolving ? undefined : "none" }}>
        {t("signal.resolvingQuick")}
      </span>
    </div>
  );
}

// The axes already describe the exact square after centering, zoom and rounding.
// Measure their edges instead of duplicating Plot's padding or resizing its host.
function useRailBounds(eligible: boolean, folded: boolean) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = strip.current;
    const tile = row?.closest<HTMLElement>(".plot-tile");
    if (!row || !tile) return;
    const x = tile.querySelector(".plot-axis-x");
    const y = tile.querySelector(".plot-axis-y");
    const header = tile.querySelector<HTMLElement>(".plot-titlebar");
    const title = header?.querySelector(".plot-focus");
    const dock = row.parentElement;
    if (!header || !title || !dock) return;
    const measure = () => {
      // On narrow tiles share the header with the window actions. The strip
      // stays in the slider's event subtree, outside normal canvas layout.
      const compact = !!row.querySelector(".quick-switch") &&
        tile.clientWidth < (tile.closest(".tile-zoom") ? 560 : 370);
      tile.toggleAttribute("data-quick-compact", compact);
      row.toggleAttribute("data-wide", tile.clientWidth >= 440);
      row.toggleAttribute("data-tight", tile.clientWidth < 228);
      const host = dock.getBoundingClientRect();
      const bar = header.getBoundingClientRect();
      tile.style.setProperty("--quick-gap", row.offsetWidth + 2 + "px");
      const next = title.nextElementSibling?.getBoundingClientRect();
      const edge = next?.width ? next.left - 2 : bar.right - 3;
      row.style.right = host.right - edge + "px";
      row.style.top = bar.top - host.top + (bar.height - row.offsetHeight) / 2 + "px";
      const box = row.getBoundingClientRect();
      if (!eligible || !x || !y) return;
      const horizontal = x.getBoundingClientRect();
      const vertical = y.getBoundingClientRect();
      // The strip is right-aligned. Its left edge moves when the value gets
      // another digit or a control disappears, before ResizeObserver fires.
      // Resolve 100% against its current width on every layout.
      row.style.setProperty("--rail-x", "calc(100% + " + (horizontal.left - box.right) + "px)");
      row.style.setProperty("--rail-y", vertical.top - box.top + "px");
      row.style.setProperty("--rail-w", horizontal.width + "px");
      row.style.setProperty("--rail-h", vertical.height + "px");
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const node of [tile, header, title, row, dock, x, y, tile.querySelector(".plot-canvas-host")]) {
      if (node) observer.observe(node);
    }
    return () => {
      observer.disconnect();
      tile.style.removeProperty("--quick-gap");
      tile.removeAttribute("data-quick-compact");
    };
  }, [eligible, folded]);
  return strip;
}

export default function QuickCompensation({ children, epoch, ...props }: QuickProps) {
  const { workspace, enabled, historyEnabled } = props;
  // The controls remount after a commit. Keep the last successful direction
  // on the tile so that the matrix button can address that exact coefficient.
  const [lastCell, setLastCell] = useState<QuickCell>();
  const dock = useRef<HTMLDivElement>(null);
  const [restore, setRestore] = useState<ReturnType<typeof focusTarget>>();
  const focusTarget = () => {
    const focused = document.activeElement;
    if (!focused?.matches(".quick-track, .quick-step") || !dock.current?.contains(focused)) return;
    const slider = focused.closest(".quick-slider-control");
    const orientation = slider?.querySelector(".quick-track")?.getAttribute("aria-orientation");
    if (!orientation) return;
    return {
      orientation, step: focused.getAttribute("data-step"),
      sample: workspace.active_id, plot: workspace.active_plot_id,
    };
  };
  // Wait for React to commit the replacement controls. A frame callback can
  // run against the disabled old sliders while the worker result is queued.
  useLayoutEffect(() => {
    if (!restore || props.busy) return;
    setRestore(undefined);
    const here = dock.current;
    if (!enabled || restore.sample !== workspace.active_id || restore.plot !== workspace.active_plot_id ||
        !here?.closest(".plot-tile.active") || document.activeElement !== document.body ||
        document.querySelector("dialog[open],.modal-backdrop")) return;
    const track = here.querySelector<HTMLElement>(
      `.quick-track[aria-orientation="${restore.orientation}"][aria-disabled=false]`
    );
    const destination = restore.step
      ? track?.parentElement?.querySelector<HTMLButtonElement>(`.quick-step[data-step="${restore.step}"]:enabled`)
      : track;
    destination?.focus({preventScroll:true});
  }, [restore, props.busy, enabled, workspace.active_id, workspace.active_plot_id]);
  const cancel = () => {
    const resume = focusTarget();
    props.onCancel();
    if (resume) setRestore(resume);
  };
  const commit = async (input: QuickInput) => {
    const here = dock.current;
    const resume = focusTarget();
    const ok = await props.onCommit(input);
    if (ok) setLastCell({sampleId: workspace.active_id!, source: input.source, target: input.target});
    if (resume && here === dock.current) setRestore(resume);
    return ok;
  };
  // Keep a deliberate comparison across slider commits; never carry it
  // to another project, newly selected plot or hidden control.
  const [choice, setChoice] = useState<ComparisonChoice>();
  useEffect(() => {
    if (!enabled || !props.compareStats || choice?.session!==props.compareSession) setChoice(undefined);
  }, [enabled, !!props.compareStats, props.compareSession, choice]);
  // Cancel uncommitted gestures on Escape and channel changes, keeping the
  // canvas mounted so the initial fallback dimensions never flash on toggle.
  return (
    <div className="quick-dock quick-plot-wrap" ref={dock}>
      <div className="quick-plot-content">{children}</div>
      {(enabled || historyEnabled) && (
        <QuickControls key={`${workspace.active_id}:${JSON.stringify(workspace.settings)}:${epoch}`} {...props}
          lastCell={lastCell} onCommit={commit} onCancel={cancel} choice={choice} change={setChoice} />
      )}
    </div>
  );
}

type QuickProps = {
  workspace: Workspace;
  enabled: boolean;
  epoch: number;
  historyEnabled?: boolean;
  onAdjust?: (target:import("./smart-preview").CompTarget)=>void;
  compareStats?: ComparisonReader;
  compareBlocked?: boolean;
  comparisonDraft?: ComparisonDraft;
  compareSession?: object;
  busy: boolean;
  previewing: boolean;
  children: ReactNode;
  onMotion: (input: QuickInput) => void;
  onPreview: (input: QuickInput, pair?: [string,string], resolved?: number) => void;
  onCommit: (input: QuickInput) => Promise<boolean>;
  onClearPreview: () => void;
  onCancel: () => void;
  onMatrix?: (cell?: QuickCell) => void;
  confirmation?: QuickConfirmation;
  onConfirm: (value: QuickConfirmation) => void;
  fullPreview?: number;
  onUndo: () => void;
  onRedo: () => void;
};

// Several tiles can address the same accepted sample. Share the read only
// within that immutable sample, never across projects reusing its ID.
const detectorLayouts = new WeakMap<Sample, Promise<DetectorMatrixLayout>>();
function useMixedPulse(enabled: boolean, sample: Sample, x: number, y: number, session?: object) {
  const needed = enabled && mixedPulseStatus(sample, x, y) === "checking";
  // Activating a previously inactive plot refreshes the Sample object.
  // Keep the captured thumb mounted for the identical detector layout while
  // the new snapshot is checked. Never carry it across a session or sample.
  const scope = session ?? sample;
  const identity = useMemo(() => needed ? JSON.stringify([
    sample.id, sample.name, sample.events, sample.location, sample.original_channels.map(c => c.name),
    sample.native_acquisition?.detector_channels, sample.unavailable_channels,
  ]) : "", [needed, sample]);
  const [result, setResult] = useState<{scope: object; identity: string; layout: DetectorMatrixLayout | null}>();
  useEffect(() => {
    if (!needed) return;
    let active = true;
    let read = detectorLayouts.get(sample);
    if (!read) {
      read = bridge.detectorMatrixLayout(sample.id);
      detectorLayouts.set(sample, read);
    }
    read.then(layout => {
      if (active) setResult({scope, identity, layout});
    }, () => {
      detectorLayouts.delete(sample);
      if (active) setResult({scope, identity, layout: null});
    });
    return () => { active = false; };
  }, [needed, sample, scope, identity]);
  const layout = result?.scope === scope && result.identity === identity ? result.layout : undefined;
  return needed ? mixedPulseStatus(sample, x, y, layout) : undefined;
}

function QuickControls({
  workspace,
  enabled,
  busy,
  previewing,
  onMotion,
  onPreview,
  onCommit,
  onClearPreview,
  onCancel,
  onUndo,
  onMatrix,fullPreview,confirmation,onConfirm,lastCell,
  compareStats, compareBlocked, compareSession, comparisonDraft, choice, change, onAdjust,
  onRedo,
}: Omit<QuickProps, "children" | "epoch"> & {
  lastCell?: QuickCell;
  choice?:ComparisonChoice;
  change:(value:ComparisonChoice | undefined)=>void;
}) {
  const { t,locale } = useI18n();
  const sample = workspace.samples.find((s) => s.id === workspace.active_id)!;
  const { x, y } = workspace.settings,
    [interactionOwner,setInteractionOwner]=useState<string|null>(null);
  const [settled,setSettled]=useState<QuickInput>();
  const interaction=(owner:"v"|"h")=>(active:boolean,input?:QuickInput)=>{
    setInteractionOwner(active?owner:null);
    setSettled(input);
  };
  useEffect(()=>{setInteractionOwner(null);setSettled(undefined);},[enabled,busy,sample.id,JSON.stringify(sample.compensation_state)]);
  const cx = sample.channels[x],
    cy = sample.channels[y];
  const spectral =
    !!sample.compensation_state &&
    sample.compensation_state.method !== "compensation";
  const outputs = residualChannels(sample);
  const inactiveOutputs=spectralOutputsInactive(sample.compensation_state);
  const member=workspace.spectral_specimens?.find(item=>item.id===sample.spectral_control?.specimen_id)?.config.members.find(item=>item.sample_id===sample.id);
  const canEditSource=(name:string|undefined)=>!spectral||!sample.spectral_control||!!(name&&member?.own_sources.includes(name));
  // An exact NCF matrix match can also vouch for nonstandard detector names.
  const saved=typeof window==="undefined"?undefined:window.__ncf?.samples.find(
    t=>workspace.active_plot_id?.startsWith("ncf-"+t.id+"-")&&sample.location?.well===t.well
  );
  const eligibility = [cx, cy].map((c, i) =>
    spectral
      ? outputs.includes(i ? y : x)
        ? "known"
        : "excluded"
      : c
        ? saved?.compensation.channels.includes(i?y:x)&&saved.channels[i?y:x]===c.name&&
          saved.labels[i?y:x]===c.label&&fluorescenceEligibility(c)==="confirm"
          ?"known":fluorescenceEligibility(c)
        : "excluded",
  );
  let reason = "";
  if (inactiveOutputs) reason=t("signal.noActiveSpectralOutputs");
  else if (x === y) reason = t("signal.differentAxes");
  else if (sample.unavailable_channels?.[x] || sample.unavailable_channels?.[y]) reason = t("availability.unavailable");
  else if (eligibility.includes("excluded"))
    reason = t(spectral ? "signal.residualAxes" : "signal.ordinaryAxes");
  else if(spectral&&!residualPairAllowed(sample.compensation_state,outputs.indexOf(x),outputs.indexOf(y),outputs.map(index=>sample.channels[index].name),sample.spectral_control?sample.spectral_control.source_model??null:undefined))
    reason=t("paired.crossResidual");
  else if (sample.compensated && !sample.compensation_state)
    reason = t("signal.missingMatrix");
  const forward = quickPercent(sample, x, y),
    reverse = quickPercent(sample, y, x);
  if (
    !reason &&
    [forward, reverse].some(
      (value) =>
        !Number.isFinite(value) ||
        value < (spectral ? -100 : -.1) ||
        value > (spectral ? 100 : 800.1),
    )
  )
    reason = t("signal.outsideRange", { range: spectral ? "−100–100" : "−0.1–800.1" });
  const required = [x, y].filter((_, i) => eligibility[i] === "confirm");
  const identity = useMemo(() => quickIdentity(sample), [sample]);
  const {confirmed, update} = quickConfirmation(confirmation, compareSession ?? sample, identity, required);
  const ask = enabled && !reason && required.length > 0;
  const needsConfirmation = ask && !confirmed;
  const eligible = enabled && !reason && !needsConfirmation;
  const mixed = useMixedPulse(eligible, sample, x, y, compareSession);
  const numericOnly = !!mixed && mixed !== "single";
  const [folded, fold] = useState(false);
  const strip = useRailBounds(eligible && !numericOnly, folded);
  const zh = locale === "zh-CN";
  const reverseCell = lastCell?.sampleId === sample.id && lastCell.source === y && lastCell.target === x;
  const cell = eligible && !spectral && !numericOnly
    ? {sampleId: sample.id, source: reverseCell ? y : x, target: reverseCell ? x : y} : undefined;
  const matrix = zh ? "矩阵" : "Matrix";
  const matrixHint = cell ? matrix + " · " + t("signal.direction", {
    source: sample.channels[cell.source].name,
    target: sample.channels[cell.target].name,
  }) : matrix;
  const title = t(spectral ? "signal.quickResidualTitle" : "signal.quickTitle");
  const confirm = !ask ? "" : t(confirmed ? "signal.revokeFluorescence" : "signal.confirmFluorescence", {
    channels: required.map(index => sample.channels[index].name).join(zh ? "、" : ", "),
  });
  const warning = [
    mixed === "checking" && (zh ? "正在核对 A/H 检测器…" : "Checking A/H detectors…"),
    mixed === "same" && (zh ? "同一检测器的 A/H 仅支持输入数值。" : "Same detector A/H · numeric edits only."),
    mixed === "unknown" && (zh ? "无法确认 A/H 检测器，仅支持输入数值。" : "Unverified A/H detectors · numeric edits only."),
    mixed === "single" && (zh ? "混合 A/H · 仅调整所选通道对，不联动其他脉冲。" : "Mixed A/H · adjust only the selected pair. Other pulse coefficients stay unchanged."),
    sample.compensation_source_id && t("signal.quickLinked"),
    spectral && sample.spectral_control && t(member?.own_sources.length ? "specimen.residualOwned" : "specimen.residualNoOwn"),
  ].filter(Boolean).join("\n");
  const status = onMatrix && !inactiveOutputs
    ? fullPreview !== undefined
      ? (zh ? "未验证 · 全量统计预览 " : "Unverified · Full preview ") + formatNumber(fullPreview) + (zh ? "% · 松开应用" : "%. Release to apply.")
      : previewing ? (zh ? "抽样绘图 · 统计待更新" : "Sampled preview · statistics pending")
      : (zh ? "手动调整未经验证 · 松开应用" : "Manual edits are unverified. Release to apply.")
    : t(inactiveOutputs ? "signal.rawWithInactiveSpectral" : previewing ? "signal.previewPending" : sample.compensated ? "signal.previewApplied" : "signal.previewHint");
  const activeComparison=eligible && !spectral && !!compareStats && !!compareSession;
  const populations=useMemo(()=>{
    if (!activeComparison) return [];
    const view=workspace.plot_views.find(v=>v.id===workspace.active_plot_id && v.sample_id===sample.id);
    return comparisonRows(sample,workspace.active_plot_id,workspace.settings,view,true);
  },[activeComparison,sample,workspace.active_plot_id,workspace.settings,workspace.plot_views]);
  const rows=useMemo(()=>populations.filter(row=>row.count>0),[populations]);
  useLayoutEffect(() => {
    if (choice?.follow && interactionOwner) {
      const axis = interactionOwner === "v" ? "y" : "x";
      if (choice.axis !== axis) change({ ...choice, axis });
    }
  }, [choice, interactionOwner, change]);
  const [typing,setTyping]=useState(false);
  const pair: [string, string] | undefined = choice && choice.session === compareSession &&
    rows.length >= 2 && comparisonKey(rows[0]) === choice.key && choice.a !== choice.b &&
    [choice.a, choice.b].every(id => rows.some(r => r.gate.id === id))
    ? [choice.a, choice.b] : undefined;
  // The slider's serial resolver lives for the whole gesture. Read the
  // current pair on completion, including after a panel was opened or closed.
  const latest = useRef({ pair, onPreview });
  useLayoutEffect(() => {
    const previous = latest.current.pair;
    latest.current = { pair, onPreview };
    if (pair && previous && (pair[0] !== previous[0] || pair[1] !== previous[1]) &&
        settled && previewing && !busy && !typing) onPreview(settled, pair);
  });
  const preview = (input: QuickInput, resolved?: number) =>
    latest.current.onPreview(input, input.interaction ? latest.current.pair : undefined, resolved);
  const insufficient = activeComparison && rows.length<2;
  const hint = [title, warning, reason, confirm, insufficient && (zh?"当前图需两个非空同级门以比较均值和中位数。":"Draw two non-empty gates at this level to compare their means and medians."), (eligible || inactiveOutputs) && status, eligible && !numericOnly && t("signal.quickShortcuts"), eligible && !spectral && !mixed && t("signal.quickPulseFinalize")].filter(Boolean).join("\n");
  return (
    <div ref={strip} className="quick-strip" data-folded={folded || undefined} role="group" aria-label={title}
      onClick={e => e.stopPropagation()}
      onInput={e=>{if((e.target as Element).closest(".quick-number"))setTyping(true);}} onBlur={()=>setTyping(false)}>
      {enabled && (
        <span className={`quick-preview-status ${previewing ? "pending" : ""}`} role="status"
          title={hint} aria-label={hint} data-warning={!!reason || !!warning}>
          {compareStats && compareSession && rows.length>=2
            ? <QuickComparison stats={compareStats} session={compareSession} rows={rows} populations={populations}
                choice={choice} change={change} zh={zh} hint={hint} adjust={numericOnly ? undefined : onAdjust}
                cancelDrag={interactionOwner && !busy ? onCancel : undefined}
                draft={previewing && !busy && !typing ? comparisonDraft : undefined} settled={settled}
                blocked={!!compareBlocked || previewing || busy || typing || interactionOwner!==null}/>
            : reason || warning ? <TriangleAlert size={12} /> : <Info size={12} />}
          <span className="quick-details">{hint}</span>
          {eligible && mixed && !previewing && <b>A/H</b>}
          {previewing && <b>{fullPreview !== undefined ? formatNumber(fullPreview) + "%" : (zh ? "预览" : "Preview")}</b>}
        </span>
      )}
      {ask && (
        <label className="quick-confirm" title={confirm}>
          <input type="checkbox" aria-label={confirm} checked={confirmed}
            disabled={busy || previewing || interactionOwner !== null}
            onChange={event => onConfirm(update(event.target.checked))} />
          {!confirmed && (zh ? "确认荧光通道" : "Confirm fluorescence")}
        </label>
      )}
      {eligible && (
        <>
          <Slider
            key={`v-${sample.id}-${x}-${y}-${JSON.stringify(sample.compensation_state)}`}
            plotId={workspace.active_plot_id!}
            expectedModel={sample.compensation_state}
            onInteraction={interaction("v")}
            source={x}
            target={y}
            label={t("signal.direction", {
              source: cx.name,
              target: cy.name,
            })}
            value={forward}
            vertical
            spectral={spectral}
            mixed={mixed}
            disabled={busy || !canEditSource(cx?.name)||(interactionOwner!==null&&interactionOwner!=='v')}
            onMotion={onMotion}
            onPreview={preview}
            onCommit={onCommit}
            onClearPreview={onClearPreview}
            onCancel={onCancel}
          />
          <Slider
            key={`h-${sample.id}-${x}-${y}-${JSON.stringify(sample.compensation_state)}`}
            plotId={workspace.active_plot_id!}
            expectedModel={sample.compensation_state}
            onInteraction={interaction("h")}
            source={y}
            target={x}
            label={t("signal.direction", {
              source: cy.name,
              target: cx.name,
            })}
            value={reverse}
            vertical={false}
            spectral={spectral}
            mixed={mixed}
            disabled={busy || !canEditSource(cy?.name)||(interactionOwner!==null&&interactionOwner!=='h')}
            onMotion={onMotion}
            onPreview={preview}
            onCommit={onCommit}
            onClearPreview={onClearPreview}
            onCancel={onCancel}
          />
        </>
      )}
      {enabled && <button type="button" className="quick-switch" disabled={busy || previewing}
        aria-label={folded ? title : (zh ? "显示图窗口按钮" : "Show plot window buttons")}
        title={folded ? title : (zh ? "显示图窗口按钮" : "Show plot window buttons")}
        onClick={() => fold(!folded)}>
        {folded ? <SlidersHorizontal size={14}/> : <Ellipsis size={15}/>}
      </button>}
      <div className="quick-history">
        {onMatrix && <button className="quick-matrix" disabled={busy || previewing} title={matrixHint} aria-label={matrix} onClick={() => onMatrix(cell)}><Grid3X3 size={12} /></button>}
        <button disabled={busy || !sample.can_undo_compensation} onClick={onUndo}
          aria-label={t("signal.undo")} title={t("signal.undoTitle")}>
          <RotateCcw size={12} />
        </button>
        <button disabled={busy || !sample.can_redo_compensation} onClick={onRedo}
          aria-label={t("signal.redo")} title={t("signal.redoTitle")}>
          <RotateCw size={12} />
        </button>
      </div>
    </div>
  );
}
