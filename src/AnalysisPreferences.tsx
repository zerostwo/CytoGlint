import { histogramFills } from "./histogram-format";
import type { ReactNode } from "react";
import { syncScaleHint, syncScaleLabel } from "./plot-scale-sync";
import { factoryOptions, warningPatch, type AnalysisOptions } from "./analysis-options";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SwatchBook, X } from "lucide-react";
import { FormatEditor } from "./PlotFormat";
import { styleNumberOptions } from "./display-number";
import { formatSelection, sameDefaults } from "./plot-format-targets";
import { defaultFormat, type PlotFormat } from "./plot-format";
import { dilutionFactor } from "./absolute-settings";
import NumberField from "./NumberField";
import { WarningSettings, warningCriteria } from "./ScaleWarning";
import "./styles/AnalysisPreferences.css";
export type SettingsChange = (p: Partial<AnalysisOptions>) => void;
function Numeric({
  value,
  min,
  max,
  whole = false,
  ratio = false,
  change,
  label,
}: {
  value: number;
  min: number;
  max?: number;
  whole?: boolean;
  ratio?: boolean;
  change: (v: number) => void;
  label: string;
}) {
  const [draft, set] = useState<string>();
  const n = ratio && draft != null ? dilutionFactor(draft) ?? NaN : Number(draft);
  const valid =
    draft === undefined ||
    (Number.isFinite(n) &&
      n >= min &&
      (!whole || Number.isSafeInteger(n)) &&
      (max === undefined || n <= max));
  return (
    <span className="analysis-number">
      {ratio && !/[:：∶]/.test(draft ?? "") && <span className="dilution-prefix" aria-hidden="true">1 ∶</span>}
      <NumberField
        aria-label={label}
        inputMode={ratio ? "decimal" : undefined}
        type={ratio ? "text" : "number"}
        aria-invalid={!valid}
        value={draft ?? value}
        min={min}
        max={max}
        step={whole ? 1 : "any"}
        onChange={(e) => set(e.target.value)}
        onBlur={() => {
          if (draft !== undefined && valid) change(n);
          set(undefined);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (ratio && valid && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            e.preventDefault();
            set(String(Math.max(min, (draft === undefined ? value : n) + (e.key === "ArrowUp" ? 1 : -1))));
          }
        }}
      />
    </span>
  );
}
export function AbsolutePreferences({
  options: o,
  patch,
  zh,
  onOpen,
}: {
  options: AnalysisOptions;
  patch: SettingsChange;
  zh: boolean;
  onOpen?: () => void;
}) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  return (
    <section className="analysis-options absolute-options">
      <fieldset>
        <legend>{l("New samples", "新样本")}</legend>
        <label>
          {l("Default dilution", "默认稀释倍数")}
          <Numeric ratio
            label={l("Default dilution", "默认稀释倍数")}
            value={o.dilution}
            min={1}
            change={(dilution) => patch({ dilution })}
          />
        </label>
        <label>
          {l("Absolute count unit", "绝对计数单位")}
          <select
            aria-label={l("Absolute count unit", "绝对计数单位")}
            value={o.unit}
            onChange={(e) => patch({ unit: e.target.value as AnalysisOptions["unit"] })}
          >
            <option value="uL">/µL</option>
            <option value="mL">/mL</option>
            <option value="L">/L</option>
          </select>
        </label>
      </fieldset>
      <div>
        {onOpen && (
          <button className="layout-reset" onClick={onOpen}>
            {l("Edit loaded samples…", "编辑已载入样本…")}
          </button>
        )}
        <button
          className="layout-reset"
          onClick={() => patch({ dilution: factoryOptions.dilution, unit: factoryOptions.unit })}
        >
          {l("Reset count defaults", "恢复计数默认值")}
        </button>
      </div>
    </section>
  );
}

export type TitleControls = {
  state: boolean | "mixed";
  setVisible: (visible: boolean, resetDisplay?: boolean) => void;
  preview?: string;
};

type PlotDefaults = { value: PlotFormat; save: (value: PlotFormat) => void };

function defaultSummary(value: PlotFormat, zh: boolean) {
  const { mixed, current } = formatSelection(value, "all");
  if (mixed("font") || mixed("size")) return zh ? "混合字体" : "Mixed fonts";
  return current.font + " · " + styleNumberOptions([], current.size, " pt")[0].label;
}

function DefaultFormatEditor({ value, save, close, zh }: PlotDefaults & {
  close: () => void;
  zh: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, edit] = useState(value);
  const changed = !sameDefaults(value, draft);
  const title = zh ? "新图默认格式" : "Default format for new plots";
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog ref={ref} className="ff-preferences ff-format-dialog analysis-format-dialog"
      aria-label={title} onCancel={e => { e.preventDefault(); close(); }}>
      <header>
        <strong>{title}</strong>
        <button type="button" aria-label={zh ? "关闭" : "Close"} onClick={close}><X size={16}/></button>
      </header>
      <FormatEditor value={draft} change={edit}/>
      <footer>
        <button type="button" className="secondary" onClick={close}>{zh ? "取消" : "Cancel"}</button>
        <button type="button" className="secondary" onClick={() => save(draft)} disabled={!changed}>{zh ? "应用" : "Apply"}</button>
        <button type="button" onClick={() => { if (changed) save(draft); close(); }}>{zh ? "确定" : "OK"}</button>
      </footer>
    </dialog>,
    document.body,
  );
}

export default function AnalysisPreferences({
  defaults,
  parameter, gateColor, resetDisplay, busy,
  titles,
  options: o,
  patch,
  zh,
}: {
  defaults?: PlotDefaults;
  parameter: ReactNode;
  gateColor: ReactNode;
  resetDisplay: () => void;
  busy: boolean;
  titles: TitleControls;
  options: AnalysisOptions;
  patch: SettingsChange;
  zh: boolean;
}) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const [formatOpen, format] = useState(false);
  const [warningOpen, showWarning] = useState(false);
  const toggle = (
    key:
      | "showGateNames"
      | "showGatePercent"
      | "outliers"
      | "normalize"
      | "legend"
      | "fitLabels"
      | "proliferationFitLabels"
      | "titleSample"
      | "titleSpecimen"
      | "titleGate"
      | "titlePath",
    en: string,
    cn: string,
  ) => (
    <label>
      {l(en, cn)}
      <input type="checkbox" name={key} checked={o[key]} onChange={(e) => patch({ [key]: e.target.checked })} />
    </label>
  );
  const style = defaults?.value;
  const saveStyle = (next: PlotFormat) => {
    if (style && next.gradient === "gray" && style.gradient !== "gray")
      patch({ previousPalette: style.gradient });
    defaults?.save(next);
  };
  const smooth = (key: "smoothHistogram" | "smoothDensity", en: string, cn: string) =>
    style && <label>{l(en, cn)}
      <input type="checkbox" name={key} checked={style[key]}
        onChange={e => saveStyle({ ...style, [key]: e.target.checked })}/>
    </label>;
  return (
    <section className="analysis-options analysis-panel">
      <fieldset className="new-plot-options">
        <legend>{l("New plots", "新图")}</legend>
        {defaults && (
          <button type="button" className="analysis-format" aria-haspopup="dialog"
            aria-label={l("Format…", "格式…")} title={defaultSummary(defaults.value, zh)}
            onClick={() => format(true)}>
            <SwatchBook size={14}/>{l("Format…", "格式…")}
            <span>{defaultSummary(defaults.value, zh)}</span>
          </button>
        )}
        {defaults && formatOpen && <DefaultFormatEditor value={defaults.value} save={saveStyle} close={() => format(false)} zh={zh}/>}
        {parameter}
        <label title={l(
          "For a selected gate, suggest FSC-A × FSC-H, then CD45 or another identity marker when available. Only the new plot axes change.",
          "从所选门新建图时，优先推荐 FSC-A × FSC-H，再推荐 CD45 或其他细胞身份标记。只设置新图坐标轴，不自动圈门。",
        )}>
          {l("Suggest axes after gating", "圈门后推荐坐标轴")}
          <input type="checkbox" name="suggestGateAxes" checked={o.suggestGateAxes}
            onChange={(e) => patch({ suggestGateAxes: e.target.checked })} />
        </label>
        {style && <>
          <label>
            {l("Histogram fill", "直方图填充")}
            <select name="fill" value={style.fill} aria-label={l("Histogram fill", "直方图填充")}
              onChange={e => saveStyle({ ...style, fill: e.target.value as PlotFormat["fill"] })}>
              {histogramFills.map(item => <option key={item.plot} value={item.plot}>{zh ? item.zh : item.en}</option>)}
            </select>
          </label>
          {smooth("smoothHistogram", "Smooth histogram", "平滑直方图")}
          <label>
            {l("Density pseudocolor", "密度图伪彩")}
            <input type="checkbox" name="pseudocolor" checked={style.gradient !== "gray"}
              onChange={e => saveStyle({ ...style, gradient: e.target.checked ? o.previousPalette : "gray" })}/>
          </label>
          {smooth("smoothDensity", "Smooth density", "平滑密度图")}
        </>}
        <label>
          {l("Contour level", "等高线级别")}
          <select
            aria-label={l("Contour level", "等高线级别")}
            value={o.contour}
            onChange={(e) => patch({ contour: Number(e.target.value) as AnalysisOptions["contour"] })}
          >
            {[2, 5, 10].map((n) => (
              <option key={n} value={n}>
                {n}%
              </option>
            ))}
          </select>
        </label>
        {toggle("outliers", "Show outliers", "显示离群点")}
        <label
          title={l(
            "Only new fluorescence axes. Auto follows reference plots.",
            "仅用于新图荧光轴。自动模式沿用参考图设置。",
          )}
        >
          {l("Fluorescence axes", "荧光坐标轴")}
          <select
            aria-label={l("Fluorescence axes", "荧光坐标轴")}
            value={o.fluorescenceScale}
            onChange={(e) =>
              patch({ fluorescenceScale: e.target.value as AnalysisOptions["fluorescenceScale"] })
            }
          >
            <option value="auto">{l("Auto", "自动")}</option>
            <option value="logicle">{l("Bi", "双指数")}</option>
            <option value="log10">Log</option>
            <option value="linear">{l("Linear", "线性")}</option>
          </select>
        </label>
        {toggle("normalize", "Normalize histogram overlays", "叠加直方图归一化")}
        {toggle("legend", "Overlay legend", "叠加图图例")}
        {toggle("fitLabels", "Cell cycle fit results", "细胞周期拟合结果")}
        {toggle("proliferationFitLabels", "Cell proliferation fit results", "细胞增殖拟合结果")}
      </fieldset>
      <fieldset>
        <legend>{l("Title details", "标题内容")}</legend>
        <label title={l("All plots in this workspace and the default for new plots", "当前工作区的所有图和新图默认值")}>
          {l("Show titles on plots", "在图中显示标题")}
          <input type="checkbox" className="analysis-title-toggle" checked={titles.state === true}
            ref={el => { if (el) el.indeterminate = titles.state === "mixed"; }}
            onChange={e => titles.setVisible(e.target.checked)} />
        </label>
        {toggle("titleSample", "Sample", "样本名")}
        {toggle("titleSpecimen", "Specimen", "标本名")}
        {toggle("titleGate", "Parent population", "父群体")}
        {toggle("titlePath", "Gate hierarchy", "门层级")}
        {titles.preview && <output className="analysis-title-preview" title={titles.preview}
          aria-label={l("Current title", "当前标题")}>{titles.preview}</output>}
      </fieldset>
      <fieldset>
        <legend>{l("Axis display", "坐标显示")}</legend>
        <label title={syncScaleHint(zh)}>
          {syncScaleLabel(zh)}
          <input
            type="checkbox"
            className="sync-plot-preference"
            checked={o.synchronizeScale}
            onChange={(e) => patch({ synchronizeScale: e.target.checked })}
          />
        </label>
        <label title={warningCriteria(zh)}>
          {l("Off-scale warning", "超出坐标范围提醒")}
          <select
            aria-label={l("Off-scale warning", "超出坐标范围提醒")}
            value={o.warning}
            onChange={e => patch(warningPatch(e.target.value as AnalysisOptions["warning"], o.warningLimits))}
          >
            <option value="none">{l("Off", "关闭")}</option>
            <option value="percent">{l("Percent", "百分比")}</option>
            <option value="count">{l("Count", "事件数")}</option>
          </select>
        </label>
        <div className="analysis-warning-limit">
          <button type="button" aria-haspopup="dialog" onClick={() => showWarning(true)}>
            {l("Thresholds…", "提醒阈值…")}
          </button>
          {o.warning !== "none" && (
            <Numeric
              key={o.warning}
              label={l("Warning threshold", "提醒阈值")}
              value={o.threshold}
              min={o.warning === "count" ? 1 : Number.MIN_VALUE}
              max={o.warning === "count" ? undefined : 100}
              whole={o.warning === "count"}
              change={(threshold) => patch({ threshold })}
            />
          )}
        </div>
        {warningOpen && <WarningSettings options={o} patch={patch} zh={zh} close={() => showWarning(false)}/>}
      </fieldset>
      <fieldset>
        <legend>{l("Display", "显示选项")}</legend>
        {gateColor}
        {toggle("showGateNames", "Show gate names", "显示门名")}
        {toggle("showGatePercent", "Show population %", "显示群体百分比")}
        <label>
          {l("Mean / median decimals", "均值和中位数小数位")}
          <select
            aria-label={l("Mean / median decimals", "均值和中位数小数位")}
            value={o.decimals}
            onChange={(e) => patch({ decimals: Number(e.target.value) })}
          >
            {[0, 1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      </fieldset>
      <button
        className="layout-reset"
        disabled={busy}
        onClick={() => {
          resetDisplay();
          titles.setVisible(defaultFormat.title, true);
          patch({ ...factoryOptions, dilution: o.dilution, unit: o.unit });
        }}
      >
        {l("Reset analysis defaults", "恢复分析默认值")}
      </button>
    </section>
  );
}
