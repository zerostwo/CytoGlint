import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RotateCcw } from "lucide-react";
import { belowZeroSource, maxBelowZero } from "./axis-preview";
import {
  editedBiVariateAxisView,
  validBiVariateAxisView,
  type BiVariateAxisView,
} from "./bivariate-compensation";
import { gridBelowZero, setGridBelowZero, type GridAxis, type GridAxisGrip } from "./bivariate-axis-drag";
import { useI18n } from "./i18n";
import NumberField from "./NumberField";

type Grip = Exclude<GridAxisGrip, "zoom">;
export default function GridAxisDialog({
  axis,
  dir,
  grip,
  trigger,
  zh,
  stale,
  apply,
  close,
}: {
  axis: GridAxis;
  dir: "x" | "y";
  grip: Grip;
  trigger: HTMLButtonElement;
  zh: boolean;
  stale: boolean;
  apply: (grip: Grip, view?: BiVariateAxisView) => void;
  close: () => void;
}) {
  const { t } = useI18n();
  const modal = useRef<HTMLDialogElement>(null);
  const { view, raw, name } = axis;
  const type = view.transform.type;
  const scale =
    type === "logicle" ? "Bi" : t(type === "asinh" ? "bivariate.asinhCustom" : `bivariate.${type}`);
  const source = belowZeroSource(view.transform, view.logicle_setting);
  const bi = gridBelowZero(axis);
  const [bounds, setBounds] = useState(raw.map(String));
  const initial = String(source?.below_zero ?? "");
  const [below, setBelow] = useState(initial);
  const min = bounds[0].trim() ? Number(bounds[0]) : NaN;
  const max = bounds[1].trim() ? Number(bounds[1]) : NaN;
  const changed = below !== initial;
  const next = changed
    ? below.trim()
      ? setGridBelowZero(view, axis.channelRange, Number(below))
      : undefined
    : view;
  // Untouched endpoints stay automatic. No display rounding is written back.
  const draft =
    next &&
    (min !== raw[0] || max !== raw[1] ? editedBiVariateAxisView(next, next.transform, [min, max]) : next);
  const valid = draft && validBiVariateAxisView(draft);
  const problem = stale
    ? zh
      ? "视图已变化，请重新打开。"
      : "View changed. Reopen the editor."
    : !next
      ? zh
        ? "请输入 0 至 2,147,483,647 的整数。"
        : "Enter an integer from 0 to 2,147,483,647."
      : !valid
        ? t("bivariate.axisInvalid")
        : "";
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    const inputs = dialog.querySelectorAll("input");
    const focus = inputs[grip === "bi" ? 2 : grip === "high" ? 1 : 0];
    focus?.focus();
    focus?.select();
    return () => {
      dialog.close();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger, grip]);
  return createPortal(
    <dialog
      ref={modal}
      className="bi-axis-dialog"
      aria-labelledby="bi-axis-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!draft || problem || draft === view) return;
          close();
          apply(changed ? "bi" : grip, draft);
        }}
      >
        <header id="bi-axis-title">
          <strong title={name}>
            {dir.toUpperCase()} · {name}
          </strong>
          <span>{scale}</span>
        </header>
        <div className="bi-limit-fields">
          {bounds.map((value, i) => (
            <label key={i}>
              {t(i ? "bivariate.axisMaximum" : "bivariate.axisMinimum")}
              <NumberField
                step="any"
                peer={bounds[1 - i]}
                value={value}
                aria-invalid={!!next && !valid}
                onChange={(e) => setBounds(bounds.map((v, j) => (j === i ? e.target.value : v)))}
              />
            </label>
          ))}
          {bi && (
            <label>
              {t("app.logicleBelowZero")}
              <NumberField
                min={0}
                max={maxBelowZero}
                precision={0}
                step={1}
                value={below}
                aria-invalid={!next}
                placeholder={t("app.logicleCustom")}
                onChange={(e) => setBelow(e.target.value)}
              />
            </label>
          )}
        </div>
        <p role="status">
          {problem || (zh ? "同步更新同一通道的所有图" : "Updates all plots using this channel")}
        </p>
        <footer>
          <button
            type="button"
            disabled={stale}
            className="bi-limit-reset"
            onClick={() => {
              close();
              apply(grip);
            }}
          >
            <RotateCcw size={12} />
            {grip === "bi" ? (zh ? "重置 Bi" : "Reset Bi") : zh ? "自动范围" : "Auto range"}
          </button>
          <button type="button" onClick={close}>
            {zh ? "取消" : "Cancel"}
          </button>
          <button type="submit" disabled={!!problem || draft === view}>
            {zh ? "应用" : "Apply"}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  );
}
