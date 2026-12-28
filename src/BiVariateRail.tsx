import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { useI18n } from "./i18n";
import { formatNumber } from "./display-number";
import NumberField from "./NumberField";
import { heldStepPercent, quickSliderRange, stepPercent } from "./quick-compensation";
import "./styles/BiVariateRail.css";

type Props = {
  source: string;
  target: string;
  value: string;
  spectral: boolean;
  vertical: boolean;
  disabled: boolean;
  numericDisabled?: boolean;
  previewReady?: boolean;
  onInvalidChange?: (invalid: boolean) => void;
  onChange: (value: string) => void;
  onInteractive?: (change: number | {delta: number}, finalize: boolean) => Promise<number | undefined> | void;
  onStart?: () => boolean | void;
  onEnd?: () => void;
  onCancel?: () => void;
};

type Pointer = { id: number; control: HTMLElement; x: number; y: number };
type Gesture = {
  initial: number;
  low: number;
  high: number;
  pointer?: Pointer;
} & (
  | { type: "drag"; start: number; extent: number; last?: number }
  | { type: "hold"; delta: number; key?: string; timer?: number; sent: boolean; resolved: number }
);

export function validRailPercent(text: string, spectral: boolean) {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim())) return false;
  const n = Number(text);
  return n >= (spectral ? -100 : 0) && n <= (spectral ? 100 : 800);
}

export function BiVariateQuickDirection({
  source,target,value,spectral,vertical,disabled,numericDisabled,previewReady=true,onInvalidChange,onChange,onInteractive,onStart,onEnd,onCancel,
}: Props) {
  const { t, locale } = useI18n();
  const number = value.trim() === "" ? NaN : Number(value);
  const valid = Number.isFinite(number) && number >= (spectral ? -100 : 0) && number <= (spectral ? 100 : 800);
  // Keep partial text local. Only a valid value may replace this cell in the shared preview.
  const [edit, setEdit] = useState<{ initial: string; invalidText?: string }>();
  const invalid = edit?.invalidText !== undefined;
  const warningId = useId();
  useLayoutEffect(() => {
    if (!invalid) return;
    onInvalidChange?.(true);
    return () => onInvalidChange?.(false);
  }, [invalid, onInvalidChange]);
  const typePercent = (text: string) => {
    const initial = edit?.initial ?? value;
    const accepted = validRailPercent(text, spectral);
    setEdit(accepted ? { initial } : { initial, invalidText: text });
    const next = accepted ? text : initial;
    if (value !== next) onChange(next);
  };
  const locked = disabled || !valid || invalid;
  const track = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const ready = useRef(previewReady);
  useLayoutEffect(() => { ready.current = previewReady; }, [previewReady]);
  const [shown, show] = useState<number>();
  const [low, high] = gesture.current ? [gesture.current.low, gesture.current.high] : quickSliderRange(valid ? number : 0, spectral);
  const amount = shown ?? (valid ? number : 0);
  const position = (v: number) => {
    const ratio = (v - low) / (high - low);
    const offset = Math.max(0, Math.min(1, vertical ? ratio : 1 - ratio)) * 100 + "%";
    return vertical ? { top: offset } : { left: offset };
  };
  const name = source + " → " + target;
  const hint = locale === "zh-CN" ? "按住连续预览 · 松开保留草稿 · Esc 取消" : "Hold to preview · Release to keep draft · Esc to cancel";
  const help = [name, t(vertical ? "signal.increaseDown" : "signal.increaseLeft"),
    locale === "zh-CN" ? "箭头 0.01% · 轨道 0.1%" : "Arrows 0.01% · Track 0.1%", hint].join(" · ");
  const send = (v: number | {delta: number}, done: boolean) => {
    if (onInteractive) return onInteractive(v, done);
    const next = typeof v === "number" ? v : stepPercent(number, v.delta, spectral);
    onChange(String(next));
    return next;
  };
  const finish = (commit: boolean, pointer?: number) => {
    const g = gesture.current;
    if (!g || (pointer != null && g.pointer?.id !== pointer)) return;
    gesture.current = null;
    if (g.type === "hold") window.clearTimeout(g.timer);
    show(undefined);
    if (g.pointer?.control.hasPointerCapture(g.pointer.id)) g.pointer.control.releasePointerCapture(g.pointer.id);
    if (commit) {
      onEnd?.();
      // Preserve a single resolver call for a tap. A held gesture already
      // previewed the matrix and onEnd queues its sole pulse finalization.
      if (g.type === "hold" && !g.sent) send({delta:g.delta}, true);
    } else if (onCancel) onCancel();
    else onChange(String(g.initial));
  };
  const active = shown !== undefined;
  useLayoutEffect(() => {
    if (!active) return;
    const cancel = () => finish(false);
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !gesture.current) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
    };
  }, [active]);
  useLayoutEffect(() => { if (locked) finish(false); }, [locked]);
  useLayoutEffect(() => () => {
    const g = gesture.current;
    gesture.current = null;
    if (g?.type === "hold") window.clearTimeout(g.timer);
  }, []);

  const begin = (g: Gesture) => {
    if (locked || gesture.current || onStart?.() === false) return false;
    gesture.current = g;
    if (g.pointer) g.pointer.control.setPointerCapture(g.pointer.id);
    return true;
  };
  const hold = (delta: number, pointer?: Pointer, key?: string) => {
    const first = heldStepPercent(number, delta, spectral, [low, high]);
    if (first === undefined) return;
    const g: Gesture = { type:"hold", initial:number, low, high, pointer, key, delta, sent:false, resolved:number };
    if (!begin(g)) return;
    show(first);
    const repeat = async () => {
      if (gesture.current !== g) return;
      const wait = () => { g.timer = window.setTimeout(repeat, 60); };
      // Let each resolved preview reach the canvas before advancing. Holding
      // a key or button must not starve the parent's delayed preview request.
      if (g.sent && !ready.current) return wait();
      let limit: number | undefined;
      if (pointer && g.sent) {
        const { control, x, y } = pointer;
        if (!control.contains(document.elementFromPoint(x,y))) return wait();
        if (control === track.current) {
          const box = control.getBoundingClientRect();
          const thumb = control.querySelector(".bivariate-quick-thumb")?.getBoundingClientRect();
          if (!thumb || !box.width || !box.height) return;
          const ratio = vertical ? (y-box.top)/box.height : 1-(x-box.left)/box.width;
          const half = (vertical ? thumb.height/box.height : thumb.width/box.width)/2;
          limit = low + (ratio - Math.sign(delta)*half)*(high-low);
        }
      }
      const next = heldStepPercent(g.resolved, delta, spectral, [low, high], limit);
      if (next === undefined) return limit === undefined ? undefined : wait();
      g.sent = true;
      show(next);
      const actual = await send(next, false);
      if (gesture.current !== g) return;
      if (actual === undefined || !Number.isFinite(actual)) {
        show(g.resolved);
        return;
      }
      show(actual);
      if ((actual-g.resolved)*delta <= 0) return;
      g.resolved = actual;
      g.timer = window.setTimeout(repeat, 180);
    };
    g.timer = window.setTimeout(repeat, 240);
  };
  const pointerOf = (e: PointerEvent<HTMLElement>): Pointer => ({
    id: e.pointerId, control: e.currentTarget, x: e.clientX, y: e.clientY,
  });
  const coordinate = (e: PointerEvent) => vertical ? e.clientY : e.clientX;
  const press = (e: PointerEvent<HTMLDivElement>) => {
    if (locked || !e.isPrimary || e.button !== 0 || gesture.current) return;
    const r = e.currentTarget.getBoundingClientRect();
    const extent = vertical ? r.height : r.width;
    if (!extent) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    const start = coordinate(e);
    if (!(e.target as Element).closest(".bivariate-quick-thumb")) {
      const ratio = (start - (vertical ? r.top : r.left)) / extent;
      const v = low + (vertical ? ratio : 1 - ratio) * (high - low);
      hold(v > number ? 0.1 : -0.1, pointerOf(e));
      return;
    }
    if (begin({type:"drag", pointer:pointerOf(e), low, high, initial:number, start, extent})) show(number);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.pointer?.id !== e.pointerId || locked) return;
    if (g.type === "hold") {
      g.pointer.x = e.clientX;
      g.pointer.y = e.clientY;
      return;
    }
    const offset = (coordinate(e) - g.start) * (vertical ? 1 : -1);
    if (!offset && g.last == null) return;
    const raw = g.initial + offset * (g.high - g.low) / g.extent;
    const v = offset === 0 ? g.initial : stepPercent(Math.min(g.high, Math.max(g.low, raw)), 0, spectral);
    if (v === (g.last ?? g.initial)) return;
    g.last = v;
    show(v);
    send(v, false);
  };
  const keyHandlers = {
    onKeyUp: (e: React.KeyboardEvent) => {
      const g = gesture.current;
      if (g?.type !== "hold" || g.key !== e.key) return;
      e.preventDefault();
      e.stopPropagation();
      finish(!locked);
    },
    onBlur: () => {
      const g = gesture.current;
      if (g?.type === "hold" && g.key) finish(false);
    },
  };
  const keyPress = (e: React.KeyboardEvent, delta: number) => {
    if (!delta || locked || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) hold(delta, undefined, e.key);
  };
  const arrow = (increase: boolean) => {
    const key = increase ? "signal.increaseStep" : "signal.decreaseStep";
    const delta = increase ? .01 : -.01;
    const held = gesture.current?.type === "hold" && gesture.current.delta === delta;
    const label = t(key,{direction:name});
    return <button type="button" title={label + " · " + hint} aria-label={label}
      disabled={locked || (active && !held)} data-held={held || undefined}
      onPointerDown={e => {
        if (locked || !e.isPrimary || e.button !== 0 || gesture.current) return;
        e.preventDefault();
        e.currentTarget.focus({preventScroll:true});
        hold(delta,pointerOf(e));
      }}
      onKeyDown={e => { if (e.key === " " || e.key === "Enter") keyPress(e, delta); }}
      {...keyHandlers}
      onClick={e => { if (!e.detail && !locked && !gesture.current) send({delta},true); }}>
      <span/>
    </button>;
  };
  const readout = active ? formatNumber(amount,2) : value;
  return <div className={"bivariate-quick-direction " + (vertical ? "vertical" : "horizontal")} title={help}>
    <label>
      <b>{vertical ? "X→Y" : "Y→X"}</b>
      <NumberField aria-label={name + " %"} precision={2} inputMode="decimal" value={edit?.invalidText ?? readout}
        disabled={disabled || numericDisabled || active} aria-invalid={invalid || !valid}
        data-rail-editing={edit ? true : undefined} aria-describedby={invalid ? warningId : undefined}
        onChange={e => typePercent(e.currentTarget.value)}
        onBlur={() => setEdit(undefined)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape" && edit) {
            e.preventDefault();
            e.stopPropagation();
            if (value !== edit.initial) onChange(edit.initial);
            setEdit(undefined);
          } else if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            if (invalid) e.currentTarget.select();
            else e.currentTarget.blur();
          }
        }} />
      <span>%</span>
    </label>
    {invalid && <span id={warningId} role="alert" className="bi-quick-warning">
      {t("signal.percentRange", { min: spectral ? -100 : 0, max: spectral ? 100 : 800 })}
    </span>}
    <div className="bivariate-quick-controls" onPointerMove={move}
      onPointerUp={e => { move(e); finish(!locked,e.pointerId); }}
      onPointerCancel={e => finish(false,e.pointerId)}
      onLostPointerCapture={e => finish(false,e.pointerId)}>
      {arrow(!vertical)}
      <div ref={track} className="bivariate-quick-track" role="slider" tabIndex={locked ? -1 : 0}
        aria-label={name + " " + t('bivariate.quick')} aria-orientation={vertical?"vertical":"horizontal"}
        aria-valuemin={low} aria-valuemax={high} aria-valuenow={amount} aria-valuetext={formatNumber(amount,2)+"%"}
        aria-disabled={locked} data-dragging={active||undefined}
        onDoubleClick={() => { if (spectral && !locked && !gesture.current) send(0,true); }}
        aria-keyshortcuts={vertical ? "ArrowDown ArrowUp PageUp PageDown" : "ArrowLeft ArrowRight PageUp PageDown"}
        aria-description={hint}
        onKeyDown={e => {
          const plus = vertical ? "ArrowDown" : "ArrowLeft";
          const minus = vertical ? "ArrowUp" : "ArrowRight";
          keyPress(e, e.key===plus ? .01 : e.key===minus ? -.01 : e.key==="PageUp" ? .1 : e.key==="PageDown" ? -.1 : 0);
        }}
        {...keyHandlers}
        onPointerDown={press}>
        {spectral && <i className="bivariate-quick-zero" style={position(0)}/>}
        <i className="bivariate-quick-thumb" style={position(amount)}/>
      </div>
      {arrow(vertical)}
    </div>
  </div>;
}
