import { useChannelAliases, displayChannels } from "./AliasContext";
import NumberField from "./NumberField";
import { automaticLogicle, resetHint } from "./axis-reset";
import { belowZeroSource, maxBelowZero } from "./axis-preview";
import {axisParameterChange, parameterChoices} from "./parameter-visibility";
import { useI18n } from "./i18n";
import type { PlotLogicleEdit, PlotLogicleSetting, Transform, Workspace } from "./types";
export const transformDefaults = (type: string): Transform =>
  type === "asinh"
    ? { type, cofactor: 150 }
    : type === "logicle"
      ? { type, t: 262144, w: 0.5, m: 4.5, a: 0 }
      : type === "log10"
        ? { type }
        : { type: "linear" };
const transformName = (t: Transform) =>
  ({
    linear: "app.linear",
    log10: "app.log10",
    asinh: "app.asinh",
    logicle: "app.logicle",
  })[t.type];

export default function Axis({
  axis,
  workspace,
  onChange,
  disabled,
  logicleSetting,
}: {
  axis: "x" | "y";
  workspace: Workspace;
  onChange: (transform: Transform, channel: number, logicle?:PlotLogicleEdit) => void;
  disabled: boolean;
  logicleSetting?:PlotLogicleSetting;
}) {
  const { t: translate, locale } = useI18n();
  const sample = workspace.samples.find((s) => s.id === workspace.active_id),
    t = workspace.settings[`${axis}_transform`];
  const aliases=useChannelAliases();
  const labels=sample?displayChannels(aliases,sample):[];
  const source=belowZeroSource(t,logicleSetting);
  const plot=sample?.plots?.find(p=>p.id===workspace.active_plot_id);
  const data=workspace.plot_views?.find(v=>v.id===plot?.id && v.sample_id===sample?.id)?.data ?? workspace.plot;
  return (
    <div className="axis-group">
      <span className="axis-badge">{axis.toUpperCase()}</span>
      <select
        aria-label={translate("app.axisChannel", { axis: axis.toUpperCase() })}
        disabled={disabled}
        value={workspace.settings[axis]}
        onChange={(e) => {
          const index = Number(e.target.value);
          const next = plot && axisParameterChange(plot, axis, index, sample);
          const scale = next?.settings[`${axis}_transform`] ?? t;
          onChange(scale, index, scale.type === "logicle" ? {axis, mode:"restore"} : undefined);
        }}
      >
        {(sample?parameterChoices(sample,[workspace.settings[axis]]):[]).map(({channel:c,index:i,visible}) => (
          <option key={i} value={i}>
            {c.name}{!visible?` · ${translate("visibility.hidden")}`:""}{sample?.unavailable_channels?.[i]?` · ${translate("availability.unavailable")}`:""}
            {labels[i].label && labels[i].label !== c.name ? ` · ${labels[i].label}` : ""}
          </option>
        ))}
      </select>
      <select
        aria-label={translate("app.axisTransform", {
          axis: axis.toUpperCase(),
        })}
        disabled={disabled}
        value={t.type}
        onChange={(e) =>
          onChange(transformDefaults(e.target.value), workspace.settings[axis], e.target.value==='logicle'?{axis,mode:'restore'}:undefined)
        }
      >
        {["linear", "asinh", "logicle", "log10"].map((type) => (
          <option key={type} value={type}>
            {translate(transformName(transformDefaults(type)))}
          </option>
        ))}
      </select>
      {t.type === "asinh" && (
        <label className="transform-param">
          c
          <NumberField
            aria-label={translate("app.axisCofactor", {
              axis: axis.toUpperCase(),
            })}
            type="number"
            min="0.001"
            precision={3} step="any" defaultValue={t.cofactor}
            key={`${axis}-${t.cofactor}`}
            disabled={disabled}
            onBlur={(e) => {
              const value = Number(e.target.value);
              if (!Number.isFinite(value) || value <= 0) e.currentTarget.value = String(t.cofactor);
              else if (value !== t.cofactor)
                onChange({ ...t, cofactor: value }, workspace.settings[axis]);
            }}
          />
        </label>
      )}
      {t.type === "logicle" && (
        <label className="transform-param">
          {translate("app.logicleBelowZero")}
          <NumberField
            precision={0} type="number" min="0" max={maxBelowZero} step="1"
            aria-label={translate("app.axisBelowZero",{axis:axis.toUpperCase()})}
            key={`${axis}-${workspace.settings[axis]}-${JSON.stringify(t)}-${source?.below_zero}`}
            defaultValue={source?.below_zero??''}
            placeholder={translate("app.logicleCustom")}
            disabled={disabled}
            onBlur={e=>{
              const magnitude=Number(e.currentTarget.value);
              if(e.currentTarget.value.trim()!=='' && e.currentTarget.validity.valid && Number.isFinite(magnitude)){
                if(magnitude!==source?.below_zero)onChange(t,workspace.settings[axis],{axis,mode:'below_zero',magnitude});
              }else e.currentTarget.value=String(source?.below_zero??'');
            }}
          />
          <button type="button" className="button" disabled={disabled}
            aria-label={translate("app.axisAutoLogicle",{axis:axis.toUpperCase()})}
            title={resetHint(locale === "zh-CN", plot, data)}
            onClick={()=>onChange(t,workspace.settings[axis],automaticLogicle(axis, plot, data))}>
            {translate("app.logicleAutomatic")}
          </button>
        </label>
      )}
      {t.type === "logicle" && (
        <details className="transform-advanced">
          <summary>{translate("app.parameters")}</summary>
          <div className="transform-fields">
            {(["t", "w", "m", "a"] as const).map((key) => (
              <label key={key}>
                {key.toUpperCase()}
                <NumberField
                  type="number"
                  aria-label={translate("app.axisLogicle", {
                    axis: axis.toUpperCase(),
                    parameter: key.toUpperCase(),
                  })}
                  precision={3} step="any" defaultValue={t[key]}
                  key={`${axis}-${workspace.settings[axis]}-${t[key]}`}
                  disabled={disabled}
                  onBlur={(e) => {
                    const value = Number(e.target.value);
                    if (!e.currentTarget.value.trim() || !Number.isFinite(value))
                      e.currentTarget.value = String(t[key]);
                    else if (value !== t[key])
                      onChange(
                        { ...t, [key]: value },
                        workspace.settings[axis],
                      );
                  }}
                />
              </label>
            ))}
          </div>
        </details>
      )}
      {t.type === "logicle" && logicleSetting?.expired && (
        <small className="logicle-expired" role="status" title={translate("plots.logicleExpiredHelp")}>
          {translate("plots.logicleExpired")}
        </small>
      )}
    </div>
  );
}
