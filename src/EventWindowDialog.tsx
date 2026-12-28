import { MAX_WINDOW_EVENTS } from "./bivariate-settings";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { GripVertical, Minus, Plus, X } from "lucide-react";
import { constrain, placeWindow, type Point } from "./event-window-placement";
import NumberField from "./NumberField";
import "./styles/EventWindowDialog.css";

type Target = { plot: string; sample: string };

function plots(target?: Target) {
  const active: DOMRect[] = [],
    others: DOMRect[] = [];
  const selector = target ? ".plot-tile canvas.gate-overlay" : ".bivariate-modal .bi-thumbnail";
  for (const el of document.querySelectorAll(selector)) {
    const rect = el.getBoundingClientRect();
    if (
      !rect.width ||
      !rect.height ||
      rect.bottom <= 0 ||
      rect.right <= 0 ||
      rect.left >= innerWidth ||
      rect.top >= innerHeight
    )
      continue;
    const tile = el.closest<HTMLElement>(".plot-tile");
    const selected = target
      ? tile?.dataset.plotId === target.plot && tile.dataset.sampleId === target.sample
      : el.closest(".bivariate-panel.selected");
    (selected ? active : others).push(rect);
  }
  return { active, others };
}

export function EventWindowDialog({
  zh,
  title,
  name,
  target,
  children,
  close,
  apply,
  disabled,
  live,
  setLive,
}: {
  zh: boolean;
  title: string;
  name?: string;
  target?: Target;
  children: ReactNode;
  close: () => void;
  apply: () => void;
  disabled: boolean;
  live: boolean;
  setLive: (v: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const grip = useRef<HTMLButtonElement>(null);
  const manual = useRef<Point | null>(null);
  const drag = useRef<{ id: number; dx: number; dy: number; before: Point | null } | null>(null);
  const [folded, fold] = useState(false);
  const place = (position = manual.current) => {
    const node = ref.current;
    if (!node?.open) return;
    const panel = node.getBoundingClientRect(),
      screen = { width: innerWidth, height: innerHeight };
    manual.current = position && constrain(position, panel, screen);
    const point =
      manual.current ??
      (() => {
        const { active, others } = plots(target);
        return placeWindow(panel, screen, active, others);
      })();
    node.style.left = point.x + "px";
    node.style.top = point.y + "px";
  };
  const cancelMove = () => {
    if (!drag.current) return;
    place(drag.current.before);
    drag.current = null;
  };
  useLayoutEffect(() => {
    const node = ref.current!;
    const handle = grip.current!;
    // Chromium can suppress the next button tap after a touch drag. Consume
    // only movement on the grip, leaving taps, native inputs and scroll alone.
    const moveTouch = (event: TouchEvent) => {
      if (drag.current && event.cancelable) event.preventDefault();
    };
    handle.addEventListener("touchmove", moveTouch, { passive: false });
    node.showModal();
    node.querySelector<HTMLInputElement>("input[type=radio]:checked")?.focus({ preventScroll: true });
    place();
    const update = () => place();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    window.addEventListener("resize", update);
    window.addEventListener("blur", cancelMove);
    return () => {
      handle.removeEventListener("touchmove", moveTouch);
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("blur", cancelMove);
      node.close();
    };
  }, [target]);
  const move = zh
    ? "拖动或用方向键移动，双击或按 Home 复位"
    : "Drag or use arrows to move, double-click or press Home to reset";
  const toggle = folded ? (zh ? "展开" : "Expand") : zh ? "收起" : "Collapse";
  return (
    <dialog
      ref={ref}
      className={"ff-preferences event-window " + (target ? "recent-dialog" : "bi-window-dialog")}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" && drag.current) {
          e.preventDefault();
          cancelMove();
        }
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          if (!disabled) apply();
        }
      }}
    >
      <header>
        <button
          ref={grip}
          className="event-grip"
          aria-label={move}
          title={move}
          onDoubleClick={() => place(null)}
          onKeyDown={(e) => {
            if (e.key === "Home") {
              e.preventDefault();
              place(null);
              return;
            }
            if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
            e.preventDefault();
            const { x, y } = ref.current!.getBoundingClientRect(),
              step = e.shiftKey ? 32 : 8;
            place({
              x: x + (e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0),
              y: y + (e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0),
            });
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary || drag.current) return;
            const { x, y } = ref.current!.getBoundingClientRect();
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = {
              id: e.pointerId,
              dx: e.clientX - x,
              dy: e.clientY - y,
              before: manual.current,
            };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (d?.id === e.pointerId) place({ x: e.clientX - d.dx, y: e.clientY - d.dy });
          }}
          onPointerUp={(e) => {
            if (drag.current?.id === e.pointerId) drag.current = null;
          }}
          onLostPointerCapture={(e) => {
            if (drag.current?.id === e.pointerId) cancelMove();
          }}
        >
          <GripVertical size={14} />
          <strong title={name}>
            {title}
            {name && " · " + name}
          </strong>
        </button>
        <button aria-label={toggle} title={toggle} aria-expanded={!folded} onClick={() => fold(!folded)}>
          {folded ? <Plus size={15} /> : <Minus size={15} />}
        </button>
        <button aria-label={zh ? "关闭" : "Close"} onClick={close}>
          <X size={15} />
        </button>
      </header>
      <section hidden={folded}>{children}</section>
      <footer hidden={folded}>
        <label>
          <input
            type="checkbox"
            name="preview"
            checked={live}
            onChange={(e) => setLive(e.target.checked)}
          />
          {zh ? "预览" : "Preview"}
        </label>
        <button className="secondary" onClick={close}>
          {zh ? "取消" : "Cancel"}
        </button>
        <button className="primary" disabled={disabled} onClick={apply}>
          {zh ? "确定" : "OK"}
        </button>
      </footer>
    </dialog>
  );
}

export function EventWindowRow({
  zh,
  unit,
  selected,
  value,
  invalid,
  matrix = false,
  set,
}: {
  zh: boolean;
  unit: "count" | "percent";
  selected: boolean;
  value: string;
  invalid: boolean;
  matrix?: boolean;
  set: (s: string) => void;
}) {
  const count = unit === "count";
  const label = count ? (zh ? "最近事件数" : "Last events") : zh ? "最近比例 (%)" : "Last percent (%)";
  const presets = count ? [100, 500, 1000, 5000, 10000, 50000, 100000] : [1, 5, 10, 25, 50, 75, 100];
  const quick = (zh ? "快捷选择 · " : "Presets · ") + label;
  return (
    <div className="event-row">
      <label>
        <input
          type="radio"
          name={matrix ? "window-unit" : "recent-mode"}
          value={unit}
          checked={selected}
          onChange={() => set(value)}
        />
        {label}
      </label>
      <NumberField
        name={unit}
        aria-label={label}
        aria-invalid={selected && invalid}
        min={count ? (matrix ? 0 : 1) : matrix ? 0.01 : 0}
        max={count ? (matrix ? MAX_WINDOW_EVENTS : 0xffffffff) : 100}
        step={count ? 1 : matrix ? 0.01 : "any"}
        precision={count ? 0 : matrix ? 2 : undefined}
        value={value}
        onFocus={() => {
          if (!selected) set(value);
        }}
        onChange={(e) => set(e.target.value)}
      />
      <select aria-label={quick} title={quick} value="" onChange={(e) => set(e.target.value)}>
        <option value="" disabled hidden></option>
        {presets.map((n) => (
          <option key={n} value={n}>
            {count ? n.toLocaleString() : n + "%"}
          </option>
        ))}
      </select>
    </div>
  );
}
