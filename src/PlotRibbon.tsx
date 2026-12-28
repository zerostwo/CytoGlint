import { useState } from "react";
import { RibbonWarning } from "./RibbonNavigation";
import { Check, FileDown, Grid2X2, Layers, Expand, History, Maximize, Palette, SlidersHorizontal, ClipboardList, X } from "lucide-react";
import { useI18n } from "./i18n";
import { useDisplayChannels } from "./AliasContext";
import type { PlotData, PlotKind, PlotState, Sample, Transform } from "./types";
import { channelTitle, type AxisActions } from "./PlotAxes";
import { axisParameterChange, parameterGroups } from "./parameter-visibility";
import { transformDefaults } from "./AxisControls";
import { fullLimits, limitHint, rangeProblem, startLimits, typeLimit } from "./axis-limits";
import { postGainFactor } from "./gain-indicator";
import { plotNameEdit } from "./tree-operations";
import { canSetPlotPopulations } from "./gate-transfer";
import { displayOptions } from "./FitSettings";
import type { Display } from "./fit-panel";
import PlotDisplayControls, { type PlotDisplayOptions } from "./PlotDisplayControls";
import NumberField from "./NumberField";
import PlotShare, { type PlotShareProps } from "./PlotShare";
import "./styles/PlotRibbon.css";

type Fit = "djf" | "proliferation";
type Props = {
  plot: PlotState;
  sample: Sample;
  display: PlotDisplayOptions;
  blocked: ReadonlySet<string>;
  bounds?: PlotData["raw_bounds"];
  disabled: boolean;
  fit?: Fit;
  fitting?: {
    display: Display;
    gate: string | null;
    channel: number;
    changeChannel: (value: number) => void;
    ready: boolean;
    toggle: (key: Exclude<keyof Display, "colors">) => void;
    results: () => void;
  };
  rename: (value: string) => void;
  convert: (kind: PlotKind | Fit) => void;
  population: (id: string | null) => void;
  hasOverlay: boolean;
  populationAll: (id: string | null) => Promise<boolean>;
  titleState: boolean | "mixed";
  showTitles: (visible: boolean) => void;
  axes: Pick<AxisActions, "apply" | "changeKind">;
  format: () => void;
  properties: () => void;
  onBiVariate: () => void;
  copy: Pick<PlotShareProps, "image" | "stats" | "channels" | "share">;
  saveImage?: () => void;
  overlay?: () => void;
};

export function PlotName({ plot, disabled, rename }: Pick<Props, "plot" | "disabled" | "rename">) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const [draft, write] = useState(plot.name);
  const edit = plotNameEdit(plot.name, draft);
  const valid = "name" in edit && !!edit.name;
  const dirty = draft !== plot.name;
  const error =
    edit.issue === "blank"
      ? zh
        ? "请输入图名"
        : "Enter a plot name"
      : edit.issue === "long"
        ? zh
          ? "图名最多 120 个字符"
          : "Up to 120 characters"
        : "";
  const ok = zh ? "确定图名 (Enter)" : "Apply plot name (Enter)";
  return (
    <form
      className="pr-name"
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabled && plot.can_rename !== false && valid && edit.name) rename(edit.name);
      }}
    >
      <input
        aria-label={t("plots.name")}
        type="text"
        disabled={disabled || plot.can_rename === false}
        value={draft}
        aria-invalid={!!error}
        onFocus={(e) => e.target.select()}
        title={error || plot.name}
        onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            write(plot.name);
            e.currentTarget.select();
          }
        }}
      />
      {dirty && (
        <button type="submit" disabled={disabled || !valid} aria-label={ok} title={ok}>
          <Check size={14} />
        </button>
      )}
      {dirty && (
        <button
          type="button"
          disabled={disabled}
          title={zh ? "放弃修改" : "Discard changes"}
          onClick={event => {
            const input = event.currentTarget.form?.querySelector("input");
            input?.focus();
            write(plot.name);
            requestAnimationFrame(() => {
              if (input === document.activeElement) input?.select();
            });
          }}
        >
          <X size={13} />
        </button>
      )}
      {error && (
        <RibbonWarning message={error}/>
      )}
    </form>
  );
}

type AxisProps = Pick<Props, "display" | "plot" | "sample" | "disabled" | "axes" | "bounds"> & { axis: "x" | "y" };
function RangeFields({ plot, axis, bounds, axes, sample, disabled }: AxisProps) {
  const zh = useI18n().locale === "zh-CN";
  const [draft, set] = useState(() => startLimits(plot, axis, bounds));
  const error = limitHint(rangeProblem(plot, axis, draft.raw), zh);
  const upper = sample.channels[plot.settings[axis]]?.range;
  const canFull =
    !(axis === "y" && plot.kind === "histogram") &&
    Number.isFinite(upper) &&
    upper > (draft.factor === "log" ? 1 : 0);
  const original = startLimits(plot, axis, bounds);
  const dirty = draft.mode === "manual" && draft.text.some((s, i) => s !== original.text[i]);
  const title = axis.toUpperCase() + " · ";
  const ok = title + (zh ? "应用范围 (Enter)" : "Apply limits (Enter)");
  const auto = title + (zh ? "自动范围" : "Auto range");
  const full = title + (zh ? "完整范围" : "Full range");
  function commit(value: [number, number] | null) {
    if (disabled || (value && rangeProblem(plot, axis, value))) return;
    const reset = () => set(startLimits(plot, axis, bounds));
    const old = plot.axis_ranges?.[axis] ?? null;
    if (value?.[0] === old?.[0] && value?.[1] === old?.[1]) return reset();
    const limits = { x: plot.axis_ranges?.x ?? null, y: plot.axis_ranges?.y ?? null, [axis]: value };
    if (axes.apply(plot.settings, limits) !== false) reset();
  }
  return (
    <form
      className="pr-range"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !error) commit(draft.raw);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          set(startLimits(plot, axis, bounds));
        }
      }}
    >
      {([0, 1] as const).map((i) => {
        const label = title + (i ? (zh ? "最大值" : "Maximum") : zh ? "最小值" : "Minimum");
        return (
          <NumberField
            key={i}
            type="text"
            inputMode="decimal"
            peer={draft.text[1 - i]}
            aria-label={label}
            title={label + " · " + draft.text[i]}
            placeholder={i ? "Max" : "Min"}
            disabled={disabled}
            aria-invalid={!!(dirty && error)}
            value={draft.text[i]}
            onFocus={(e) => e.target.select()}
            onChange={(e) => set(typeLimit(draft, i, e.target.value))}
          />
        );
      })}
      {dirty && (
        <button type="submit" disabled={disabled || !!error} title={ok} aria-label={ok}>
          <Check size={14} />
        </button>
      )}
      <button
        type="button"
        disabled={disabled}
        title={auto}
        aria-label={auto}
        aria-pressed={!plot.axis_ranges?.[axis]}
        onClick={() => commit(null)}
      >
        <Maximize size={13} />
      </button>
      <button
        type="button"
        disabled={disabled || !canFull}
        title={full}
        aria-label={full}
        onClick={() => commit(fullLimits(draft, upper).raw)}
      >
        <Expand size={14} />
      </button>
      {dirty && error && (
        <RibbonWarning message={error}/>
      )}
    </form>
  );
}

function PlotAxis(props: AxisProps) {
  const { plot, sample, axis, bounds, axes, disabled } = props;
  const { locale, t } = useI18n();
  const zh = locale === "zh-CN";
  const captions = useDisplayChannels(sample);
  const { settings } = plot,
    current = settings[axis];
  const counts = axis === "y" && plot.kind === "histogram";
  const groups = parameterGroups(sample, counts ? [] : [current], zh);
  const label = (i: number) => channelTitle(captions[i], postGainFactor(sample, i));
  const title = axis.toUpperCase();
  const overlay = counts && props.display.overlayHistogram;
  const countLabel = overlay && overlay.value.normalize ? (zh ? "归一化" : "Normalized") : (zh ? "计数" : "Count");
  const scale = title + (zh ? " · 刻度" : " · Scale");
  const transform = counts ? "linear" : settings[axis === "x" ? "x_transform" : "y_transform"].type;
  const change = (type: Transform["type"], index: number) => {
    const next =
      type === transform ? settings[axis === "x" ? "x_transform" : "y_transform"] : transformDefaults(type);
    axes.apply(
      { ...settings, [axis]: index, [axis + "_transform"]: next },
      undefined,
      type === "logicle" ? { axis, mode: "restore" } : undefined,
    );
  };
  return (
    <div className="pr-axis" role="group" aria-label={title} data-pr-axis={axis}>
      <b>{title}</b>
      <select
        className="pr-channel"
        disabled={disabled || (counts && !!plot.allowed_kinds && !plot.allowed_kinds.includes("scatter"))}
        aria-label={t("app.axisChannel", { axis: title })}
        value={counts ? "count" : current}
        title={counts ? countLabel : label(current)}
        onChange={(e) => {
          const value = e.target.value;
          const patch = axisParameterChange(plot, axis, value === "count" ? "count" : Number(value), sample);
          if (patch?.kind) axes.changeKind?.(patch.kind, patch.settings);
          else if (patch) axes.apply(patch.settings, undefined,
            patch.settings[`${axis}_transform`].type === "logicle" ? {axis, mode:"restore"} : undefined);
        }}
      >
        {groups.map((g) => (
          <optgroup key={g.id} label={g.label}>
            {g.items.map(({ index, visible }) => (
              <option value={index} key={index} disabled={!visible || !!sample.unavailable_channels?.[index]}>
                {label(index)}
                {!visible
                  ? zh
                    ? "（隐藏）"
                    : " (hidden)"
                  : sample.unavailable_channels?.[index]
                    ? zh
                      ? "（不可用）"
                      : " (unavailable)"
                    : ""}
              </option>
            ))}
          </optgroup>
        ))}
        {axis === "y" && (
          <option value="count" disabled={!!plot.allowed_kinds && !plot.allowed_kinds.includes("histogram")}>
            {countLabel}
          </option>
        )}
      </select>
      <select
        className="pr-scale"
        disabled={disabled || counts}
        value={transform}
        aria-label={scale}
        title={scale}
        onChange={(e) => change(e.target.value as Transform["type"], current)}
      >
        {(["linear", "log10", "logicle", "asinh"] as const).map((type) => (
          <option key={type} value={type}>
            {type === "logicle"
              ? zh
                ? "双指数"
                : "Bi"
              : type === "log10"
                ? "Log"
                : t(type === "asinh" ? "app.asinh" : "app.linear")}
          </option>
        ))}
      </select>
      {overlay
        ? <span className="muted small" data-profile-axis="y">{zh ? "自动范围" : "Auto range"}</span>
        : <RangeFields {...props} key={JSON.stringify([plot.kind, settings, plot.axis_ranges, bounds])} />}
    </div>
  );
}

function FitOptions({ fitting, disabled, sample }: { fitting: NonNullable<Props["fitting"]>; disabled: boolean; sample: Sample }) {
  const channels = useDisplayChannels(sample);
  const zh = useI18n().locale === "zh-CN";
  const options = displayOptions(zh);
  const table = zh ? "查看当前图的拟合结果" : "View fitting results for this plot";
  const names = {
    stats: zh ? "拟合结果" : "Fit results",
    sum: zh ? "总和" : "Sum",
    components: zh ? "分量" : "Components",
    fill: zh ? "填充" : "Fill",
  };
  const unavailable = zh ? "拟合不可用，请重新拟合" : "Fit unavailable. Refit to update.";
  return (
    <div className="pr-fit-options" role="group" aria-label={zh ? "拟合显示" : "Fit display"}>
      <select className="pr-channel pr-fit-channel" style={{maxWidth:158}} value={fitting.channel}
        disabled={disabled || !fitting.ready}
        title={zh ? "更换 X 轴通道并重新拟合" : "Change X channel and refit"}
        aria-label={zh ? "拟合通道" : "Fit channel"}
        onChange={e => fitting.changeChannel(Number(e.target.value))}>
        {parameterGroups(sample, [fitting.channel], zh).map(group =>
          <optgroup key={group.id} label={group.label}>
            {group.items.map(({ index, visible }) =>
              <option key={index} value={index} disabled={!visible || !!sample.unavailable_channels?.[index]}>
                {channelTitle(channels[index], postGainFactor(sample, index))}
              </option>)}
          </optgroup>)}
      </select>
      {(["stats", "sum", "components", "fill"] as const).map(key => (
        <label className="pr-check" key={key} title={fitting.ready ? options[key] : unavailable}>
          <input
            type="checkbox" data-fit-display={key} aria-label={options[key]}
            disabled={disabled || !fitting.ready || (key === "fill" && !fitting.display.components)}
            checked={fitting.display[key]} onChange={() => fitting.toggle(key)}
          />
          {names[key]}
        </label>
      ))}
      <button className="pr-fit-results" type="button" title={table} aria-label={table}
        aria-haspopup="dialog" disabled={disabled} onClick={fitting.results}>
        <ClipboardList size={14} />
      </button>
    </div>
  );
}

export default function PlotRibbon(props: Props) {
  const { plot, sample, disabled, fit, blocked } = props;
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const format = zh ? "图形格式" : "Plot format",
    settings = !fit ? zh ? "图表设置" : "Plot settings"
      : fit === "proliferation" ? zh ? "细胞增殖设置…" : "Proliferation settings…"
      : zh ? "细胞周期设置…" : "Cell cycle settings…";
  const recentTitle = zh ? "最近事件…" : "Recent events…";
  const kind = zh ? "图形类型" : "Plot type";
  const regular = !fit && plot.kind !== "spectrum";
  const [all, setAll] = useState(false);
  const eligible = regular && !props.hasOverlay && canSetPlotPopulations(sample);
  const applyLabel = zh ? "应用到所有图" : "Apply to All Plots";
  const applyHint = props.hasOverlay
    ? zh ? "请从普通图批量切换群体" : "Select a plot without overlays to apply to all"
    : !eligible
    ? zh ? "关联对照或光谱样本无法批量切换群体" : "Unavailable for linked controls or spectral samples"
    : zh ? "当前样本，含最小化图。跳过依赖图、拟合图和叠加图。可一次撤销。"
      : "This sample, including minimized plots. Skips dependencies, fits and overlays. Undo restores the group.";
  const titleLabel = zh ? "在图中显示标题" : "Show Title on Plot";
  const titleHint = zh ? "工作区所有分析图" : "All analysis plots in this workspace";
  const applyAll = async (id: string | null) => {
    setAll(true);
    if (!await props.populationAll(id)) setAll(false);
  };
  const commands = [
    ["bivariate", t("bivariate.plotsTitle"), Grid2X2, props.onBiVariate],
    ["overlay", zh ? "叠加图" : "Overlay", Layers, props.overlay],
  ] as const;
  const save = zh ? "另存为图像…" : "Save as image…";
  return (
    <div
      role="group"
      className="command-strip pr-strip"
      aria-label={zh ? "当前图" : "Current plot"}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
          e.stopPropagation();
      }}
    >
      <div className="pr-main">
        <label className="pr-check pr-title-toggle" title={titleLabel+" · "+titleHint}>
          <input type="checkbox" className="pr-show-title" aria-label={titleLabel}
            disabled={disabled} checked={props.titleState === true}
            ref={input=>{if(input) input.indeterminate = props.titleState === "mixed";}}
            onChange={e=>props.showTitles(e.target.checked)} />
          {zh ? "标题" : "Title"}
        </label>
        <PlotName key={plot.name} {...props} />
        <select
          className="pr-kind"
          title={kind}
          aria-label={kind}
          disabled={disabled}
          value={fit ?? plot.kind}
          onChange={(e) => props.convert(e.target.value as PlotKind | Fit)}
        >
          {(["scatter", "density", "histogram", "contour", "spectrum"] as const).map((k) => (
            <option value={k} key={k} disabled={!!plot.allowed_kinds && !plot.allowed_kinds.includes(k)}>
              {t(`plots.kind.${k}`)}
            </option>
          ))}
          <option value="djf" disabled={plot.kind==="spectrum"}>{zh ? "细胞周期…" : "Cell cycle…"}</option>
          <option value="proliferation" disabled={plot.kind==="spectrum"}>{zh ? "细胞增殖…" : "Proliferation…"}</option>
        </select>
        {(!fit || props.fitting) && (
          <select
            className="pr-population"
            aria-label={t("plots.population")}
            title={sample.gates.find(g => g.id === (fit ? props.fitting?.gate : plot.population_gate_id))?.name ?? t("app.allEvents")}
            disabled={disabled || (!!fit && !props.fitting?.ready)}
            value={(fit ? props.fitting?.gate : plot.population_gate_id) ?? ""}
            onChange={(e) => {
              const id = e.target.value || null;
              if (all && eligible) void applyAll(id);
              else props.population(id);
            }}
          >
            <option value="">{t("app.allEvents")}</option>
            {sample.gates.map((g) => (
              <option key={g.id} value={g.id} disabled={g.available === false || (fit ? g.count == null : blocked.has(g.id))}>
                {g.name}
              </option>
            ))}
          </select>
        )}
        {regular && <label className="pr-check pr-all-toggle" title={applyLabel+" · "+applyHint}>
          <input type="checkbox" className="pr-apply-all" aria-label={applyLabel}
            disabled={disabled || !eligible} checked={all && eligible}
            onChange={e=>{if (e.target.checked) void applyAll(plot.population_gate_id); else setAll(false);}} />
          {zh ? "全部图" : "All plots"}
        </label>}
        {regular && props.display.recent && (
          <button type="button" className="recent-button" title={recentTitle} aria-label={recentTitle}
            aria-pressed={props.display.limited} aria-haspopup="dialog" disabled={disabled}
            onClick={props.display.recent}><History size={14}/></button>
        )}
        <button type="button" title={format} aria-label={format} disabled={disabled} onClick={props.format}>
          <Palette size={14} />
        </button>
        <button
          type="button"
          disabled={disabled}
          title={settings}
          aria-label={settings}
          onClick={props.properties}
        >
          <SlidersHorizontal size={14} />
        </button>
      </div>
      {fit && props.fitting && <FitOptions fitting={props.fitting} sample={sample} disabled={disabled} />}
      <div className="pr-tools">
        <div className="pr-shortcuts">
          {commands.map(([id, label, Icon, action]) => (
            <button key={id} type="button" className={`pr-${id}`} title={label} aria-label={label}
              disabled={disabled || !action} onClick={action}>
              <Icon size={14} />
            </button>
          ))}
          <PlotShare zh={zh} {...props.copy} imageOnly={plot.kind === "spectrum"} />
          <button type="button" className="pr-save" title={save} aria-label={save}
            disabled={disabled || !props.saveImage} onClick={props.saveImage}>
            <FileDown size={14} />
          </button>
        </div>
        {!fit && <PlotDisplayControls plot={plot} options={props.display} disabled={disabled}/>}
      </div>
      {regular && (["x", "y"] as const).map((axis) => <PlotAxis key={axis} axis={axis} {...props} />)}
    </div>
  );
}
