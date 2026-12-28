import NumberField from "./NumberField";
import { useState } from "react";
import type { Transform } from "./types";
import type { BiVariateAxisView } from "./bivariate-compensation";
import { validBiVariateAxisView, editedBiVariateAxisView } from "./bivariate-compensation";
import { useI18n } from "./i18n";
import { setGridBelowZero } from "./bivariate-axis-drag";
import { belowZeroSource, maxBelowZero } from "./axis-preview";
const initial = (type: Transform["type"]): Transform =>
  type === "asinh"
    ? { type, cofactor: 150 }
    : type === "logicle"
      ? { type, t: 262144, w: 0.5, m: 4.5, a: 0 }
      : { type };
/** Remounted by parameter/current value so unaccepted numeric input never leaks to another axis. */
export default function BiVariateAxisEditor({
  name,
  value,
  channelRange,
  disabled,
  onChange,
}: {
  name: string;
  channelRange: number;
  value: BiVariateAxisView;
  disabled: boolean;
  onChange: (value: BiVariateAxisView) => void;
}) {
  const { t } = useI18n();
  const [type, setType] = useState(value.transform.type),
    [fields, setFields] = useState<Record<string, string>>(() =>
      Object.fromEntries(
        Object.entries(value.transform)
          .filter(([key]) => key !== "type")
          .map(([key, v]) => [key, String(v)]),
      ),
    ),
    [auto, setAuto] = useState(value.range === null),
    [bounds, setBounds] = useState([String(value.range?.[0] ?? 0), String(value.range?.[1] ?? 262144)]);
  const keys = type === "asinh" ? ["cofactor"] : type === "logicle" ? ["t", "w", "m", "a"] : [];
  const transform = {
    type,
    ...Object.fromEntries(keys.map((key) => [key, fields[key]?.trim() ? Number(fields[key]) : NaN])),
  } as Transform;
  // Editing T/W/M/A switches back to a custom transform. Never round
  // adjacent fields or keep a Below Zero source after an unrelated edit.
  const [manual, setManual] = useState<string>();
  const base = editedBiVariateAxisView(value, transform, value.range);
  const source = belowZeroSource(base.transform, base.logicle_setting);
  const fitted =
    manual === undefined
      ? base
      : manual.trim()
        ? setGridBelowZero(base, channelRange, Number(manual))
        : undefined;
  const next =
    fitted &&
    editedBiVariateAxisView(
      fitted,
      fitted.transform,
      auto ? null : (bounds.map((v) => (v.trim() ? Number(v) : NaN)) as [number, number]),
    );
  const valid = next && validBiVariateAxisView(next),
    changed = next !== value;
  const displayed =
    manual !== undefined && fitted
      ? Object.fromEntries(Object.entries(fitted.transform).map(([key, v]) => [key, String(v)]))
      : fields;
  const below = manual ?? String(source?.below_zero ?? "");
  const submit = () => {
    if (next && valid && changed && !disabled) onChange(next);
  };
  return (
    <fieldset className="bivariate-options" disabled={disabled} data-bivariate-axis-editor={name}>
      <legend>{t("bivariate.axisSettings", { name })}</legend>
      <label>
        {t("bivariate.axisTransform")}
        <select
          aria-label={t("bivariate.axisTransform")}
          value={type}
          onChange={(event) => {
            const nextType = event.target.value as Transform["type"];
            setManual(undefined);
            setType(nextType);
            setFields(
              Object.fromEntries(
                Object.entries(initial(nextType))
                  .filter(([key]) => key !== "type")
                  .map(([key, value]) => [key, String(value)]),
              ),
            );
          }}
        >
          {(["linear", "log10", "asinh", "logicle"] as const).map((type) => (
            <option key={type} value={type}>
              {type === "logicle" ? "Bi · " : ""}
              {t(type === "asinh" ? "bivariate.asinhCustom" : `bivariate.${type}`)}
            </option>
          ))}
        </select>
      </label>
      {type === "logicle" && (
        <label className="bi-axis-source">
          {t("app.logicleBelowZero")}
          <NumberField
            value={below}
            min={0}
            max={maxBelowZero}
            step={1}
            precision={0}
            placeholder={t("app.logicleCustom")}
            aria-invalid={!fitted}
            onChange={(e) => setManual(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat) {
                e.preventDefault();
                e.stopPropagation();
                submit();
              }
            }}
          />
        </label>
      )}
      {keys.map((key) => (
        <label key={key} className="bi-coefficient" data-key={key}>
          {key === "cofactor" ? t("bivariate.cofactor") : key.toUpperCase()}
          <NumberField
            precision={3}
            aria-label={`${name} ${key}`}
            type="number"
            step="any"
            value={displayed[key] ?? ""}
            onChange={(event) => {
              setManual(undefined);
              setFields({ ...displayed, [key]: event.target.value });
            }}
          />
        </label>
      ))}
      <label>
        <input type="checkbox" checked={auto} onChange={(event) => setAuto(event.target.checked)} />
        {t("bivariate.axisAutomatic")}
      </label>
      {!auto &&
        bounds.map((value, index) => (
          <label key={index}>
            {t(index === 0 ? "bivariate.axisMinimum" : "bivariate.axisMaximum")}
            <NumberField
              type="number"
              step="any"
              aria-label={t(index === 0 ? "bivariate.axisMinimum" : "bivariate.axisMaximum")}
              peer={bounds[1 - index]}
              value={value}
              onChange={(event) =>
                setBounds(bounds.map((old, i) => (i === index ? event.target.value : old)))
              }
            />
          </label>
        ))}
      <button
        className="button compact"
        type="button"
        disabled={disabled || !valid || !changed}
        onClick={submit}
      >
        {t("bivariate.setAxis")}
      </button>
      {!valid && (
        <span role="status">
          {!fitted ? t("app.logicleBelowZero") + " · 0 – 2,147,483,647" : t("bivariate.axisInvalid")}
        </span>
      )}
      {value.logicle_setting?.expired && <span role="status">{t("plots.logicleExpired")}</span>}
    </fieldset>
  );
}
