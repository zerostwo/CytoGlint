import { gainStar, gainTitle } from "./gain-indicator";
import { Fragment } from "react";
import { RotateCcw } from "lucide-react";
import { fitMetricLabel, fitMetricDigits, fitMetricValue } from "./batch-fit-metrics";
import { formatNumber } from "./display-number";
import {
  cycleFields,
  cycleModel,
  divisionFields,
  isCycle,
  resetInput,
  setConstraint,
  suggested,
  type Display,
} from "./fit-panel";
import type { FitInput, FitResult } from "./fit-record";
import { useI18n } from "./i18n";
import NumberField from "./NumberField";

export function displayOptions(zh: boolean) {
  return {
    sum: zh ? "显示拟合总和" : "Draw model sum",
    components: zh ? "显示分量" : "Draw components",
    fill: zh ? "填充分量" : "Fill components",
    stats: zh ? "显示拟合结果" : "Show fitting result",
  };
}
type Props = {
  input: FitInput;
  result?: FitResult;
  onEdit: (next: FitInput) => void;
  display: Display;
  onShow: (next: Display) => void;
  palette: { id: string; label: string; color: string }[];
};

export default function FitSettings({ input, result, onEdit, display, onShow, palette }: Props) {
  const { locale, t } = useI18n(),
    zh = locale === "zh-CN";
  const cycle = isCycle(input),
    division = input.kind === "proliferation";
  const opts = displayOptions(zh);
  const floatingRatio = division && input.model === "floating" && result ? fitMetricValue(result, "ratio") : null;
  const singlePeak = division && (input.generations === 1 ||
    (input.generations == null && input.ratio == null && result?.kind === "proliferation" && result.metrics?.generations === 1));
  const limits = (peak: "g1" | "g2") => (
    <div className="fit-limits" data-limits={peak}>
      <span>{peak.toUpperCase()} {zh ? "峰位范围" : "limits"}</span>
      {(["min", "max"] as const).map((end) => {
        const key = `${peak}_${end}` as const;
        const peer = input[`${peak}_${end === "min" ? "max" : "min"}`];
        return (
          <NumberField
            key={key}
            id={"fit-" + key}
            type="number"
            step="any"
            aria-label={fitMetricLabel(key, zh, input.kind)}
            peer={String(peer ?? "")}
            placeholder={end === "min" ? (zh ? "下限" : "Min") : (zh ? "上限" : "Max")}
            precision={4}
            value={input[key] ?? ""}
            onChange={(e) => onEdit({ ...input, [key]: e.target.value === "" ? undefined : Number(e.target.value) })}
          />
        );
      })}
    </div>
  );
  return (
    <aside className="fit-settings" data-cycle={cycle || undefined} tabIndex={-1}>
      <header>
        {zh ? "模型与约束" : "Model & constraints"}
        <button
          type="button"
          className="icon-button fit-reset"
          title={zh ? "恢复自动范围并解除约束" : "Restore automatic limits and release constraints"}
          aria-label={zh ? "重置约束" : "Reset constraints"}
          onClick={() => onEdit(resetInput(input))}
        >
          <RotateCcw size={14} />
        </button>
      </header>
      <div className="fit-field-grid">
        {cycle && (
          <label>
            {zh ? "周期模型" : "Cycle model"}
            <select
              aria-label={zh ? "周期模型" : "Cycle model"}
              value={input.kind}
              onChange={(e) => onEdit(cycleModel(input, e.target.value === "djf" ? "djf" : "watson"))}
            >
              <option value="djf">Dean–Jett–Fox</option>
              <option value="watson">Watson</option>
            </select>
          </label>
        )}
        {input.kind === "djf" && (
          <label>
            {zh ? "S 期形状" : "S phase shape"}
            <select
              aria-label={zh ? "S 期形状" : "S phase shape"}
              value={input.s_shape ?? "rectangle"}
              onChange={(e) => onEdit({ ...input, s_shape: e.target.value as FitInput["s_shape"] })}
            >
              <option value="rectangle">{zh ? "矩形" : "Rectangle"}</option>
              <option value="trapezoid">{zh ? "梯形" : "Trapezoid"}</option>
              <option value="polynomial">{zh ? "多项式" : "Polynomial"}</option>
            </select>
          </label>
        )}
        {input.kind === "djf" && (
          <label className="fit-sync-s" title={zh
            ? "在 S 期内拟合额外的高斯峰，虚线显示。该峰已计入 S 期。"
            : "Fit an additional Gaussian within S. The dashed curve is included in S."}>
            <input
              type="checkbox"
              id="fit-synchronous_s"
              checked={input.synchronous_s ?? false}
              onChange={e => onEdit({ ...input, synchronous_s: e.target.checked || undefined })}
            />
            {zh ? "同步 S 期" : "Synchronous S phase"}
          </label>
        )}
        {division && (
          <label>
            {zh ? "增殖模型" : "Proliferation model"}
            <select
              aria-label={zh ? "增殖模型" : "Proliferation model"}
              value={input.model ?? "standard"}
              onChange={(e) =>
                onEdit(
                  e.target.value === "floating"
                    ? { ...setConstraint(input, "ratio"), model: "floating" }
                    : { ...input, model: "standard" },
                )
              }
            >
              <option value="standard">{zh ? "标准" : "Standard"}</option>
              <option value="floating">{zh ? "浮动" : "Floating"}</option>
            </select>
          </label>
        )}
        {input.kind === "histogram" && (
          <label>
            {zh ? "坐标" : "Scale"}
            <select
              value={input.log10 ? "log" : "linear"}
              onChange={(e) => onEdit(resetInput(input, { log10: e.target.value === "log" }))}
            >
              <option value="linear">{t("app.linear")}</option>
              <option value="log">Log₁₀</option>
            </select>
          </label>
        )}
        {(cycle || division) && (
          <label className="fit-iterations">
            {zh ? "迭代上限" : "Iteration limit"}
            <NumberField
              type="number"
              precision={0}
              placeholder={String(division ? 150 : input.kind === "djf" ? 100 : 50)}
              min={1}
              max={200}
              step={1}
              value={input.max_iterations ?? ""}
              onChange={(e) =>
                onEdit({
                  ...input,
                  max_iterations: e.target.value === "" ? undefined : Number(e.target.value),
                })
              }
            />
          </label>
        )}
        {(cycle || division) &&
          (cycle ? cycleFields : divisionFields).map((key) => {
            if (key === "ratio" && singlePeak) return null;
            if (key === "ratio" && input.model === "floating")
              return (
                <div className="fit-floating-ratio" key={key}>
                  <label htmlFor="fit-floating-ratio">{fitMetricLabel(key, zh, input.kind)}</label>
                  <span>{zh ? "均值" : "Mean"}</span>
                  <output id="fit-floating-ratio" title={floatingRatio == null ? undefined : String(floatingRatio)}>
                    {formatNumber(floatingRatio, fitMetricDigits(key))}
                  </output>
                </div>
              );
            const label = fitMetricLabel(key, zh, input.kind),
              n = input[key],
              auto = suggested(result, key);
            const fixed = key === "generations" || !!input.fixed?.includes(key);
            return (
              <Fragment key={key}>
                <div className="fit-constraint" data-constraint={key}>
                  <label htmlFor={"fit-" + key}>{label}</label>
                  <select
                    value={n == null ? "auto" : fixed ? "fixed" : "seed"}
                    aria-label={label + (zh ? " 约束" : " constraint")}
                    onChange={(e) =>
                      onEdit(
                        setConstraint(
                          input,
                          key,
                          e.target.value === "auto" ? undefined : (n ?? auto),
                          e.target.value === "fixed",
                        ),
                      )
                    }
                  >
                    <option value="auto">{zh ? "自动" : "Auto"}</option>
                    {key !== "generations" && (
                      <option disabled={n == null && auto == null} value="seed">
                        {zh ? "初值" : "Initial"}
                      </option>
                    )}
                    <option disabled={n == null && auto == null} value="fixed">
                      {zh ? "固定" : "Fixed"}
                    </option>
                  </select>
                  <NumberField
                    id={"fit-" + key}
                    aria-label={t("analysis.parameterLabel", { parameter: key })}
                    type="number"
                    step={key === "generations" ? 1 : "any"}
                    min={
                      key === "ratio"
                        ? 0.45
                        : key === "generations"
                          ? 1
                          : key === "g2_g1_ratio"
                            ? 1
                            : key === "parent_mean"
                              ? undefined
                              : 0
                    }
                    max={
                      key === "ratio"
                        ? 0.55
                        : key === "generations"
                          ? 16
                          : key === "g2_g1_ratio"
                            ? 3.8
                            : undefined
                    }
                    precision={fitMetricDigits(key)}
                    placeholder={auto != null ? formatNumber(auto, fitMetricDigits(key)) : "—"}
                    value={n ?? ""}
                    title={n == null && auto != null ? String(auto) : undefined}
                    onChange={(e) =>
                      onEdit(
                        setConstraint(input, key, e.target.value === "" ? undefined : Number(e.target.value)),
                      )
                    }
                  />
                </div>
                {key === "g1_mean" ? limits("g1") : key === "g2_mean" ? limits("g2") : null}
              </Fragment>
            );
          })}
        {cycle && (
          <label className="fit-tail-sd" title={zh
            ? "线性强度。CV 是标准差与均值的百分比。Sub-G1 低于 G1 均值减 k 个标准差，Super-G2 高于 G2 均值加 k 个标准差。"
            : "Linear intensity. CV is SD as a percentage of the mean. Sub-G1 falls below G1 mean − k SD, Super-G2 above G2 mean + k SD."}>
            <span>{zh ? "两侧分界" : "Tail cutoffs"} <small>G1 − / G2 +</small></span>
            <NumberField
              type="number"
              id="fit-tail_sd"
              aria-label={zh ? "两侧分界（标准差倍数）" : "Tail cutoffs (SD)"}
              value={input.tail_sd ?? ""}
              placeholder="2"
              min={1}
              max={6}
              precision={3}
              step="any"
              onChange={e => onEdit({ ...input, tail_sd: e.target.value === "" ? undefined : Number(e.target.value) })}
            />
            <span>SD</span>
          </label>
        )}
      </div>
      {cycle && <p className="fit-note">
        {zh ? "两侧比例按范围内事件计。分界超出范围时留空。"
          : "Tails use in-range events. Clipped cutoffs show —."}
      </p>}
      {division && (
        <p className="fit-note">
          {zh
            ? "范围、亲代峰和峰宽使用 log₁₀，排除非正值。"
            : "Bounds, parent mean and SD use log₁₀. Nonpositive values are excluded."}{" "}
          {!singlePeak && (input.model === "floating"
            ? zh
              ? "各代峰位独立，显示平均峰位比。"
              : "Adjacent peak ratios vary. The mean is shown."
            : zh
              ? "峰位比 0.45–0.55。"
              : "Peak Ratio 0.45–0.55.")}
        </p>
      )}
      <header>{zh ? "曲线显示" : "Display"}</header>
      {input.kind !== "histogram" && (
        <div className="fit-options">
          {(Object.keys(opts) as (keyof typeof opts)[]).map((key) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={display[key]}
                disabled={key === "fill" && !display.components}
                onChange={(e) => onShow({ ...display, [key]: e.target.checked })}
              />
              {opts[key]}
            </label>
          ))}
        </div>
      )}
      <div className="fit-palette">
        {Object.keys(display.colors).length > 0 && (
          <button type="button" className="button compact"
            title={zh ? "恢复曲线颜色，观测值使用直方图颜色" : "Reset curve colors and use the plot histogram color"}
            onClick={() => onShow({ ...display, colors: {} })}>
            <RotateCcw size={12}/>{zh ? "默认颜色" : "Reset colors"}
          </button>
        )}
        {palette.map(({ id, label, color }) => (
          <label key={id} title={label}>
            <input
              type="color"
              aria-label={label + (zh ? " 颜色" : " color")}
              value={color}
              onChange={(e) => onShow({ ...display, colors: { ...display.colors, [id]: e.target.value } })}
            />
            {label}
          </label>
        ))}
      </div>
    </aside>
  );
}
export function FitParameters({ input, data, gain }: { input: FitInput; data: FitResult; gain?: number }) {
  const { locale } = useI18n(),
    zh = locale === "zh-CN";
  const result = data.result!;
  const params = result.parameters ?? result.model ?? {};
  const labels: Record<string, string> = {
    g1_area: zh ? "G1 面积" : "G1 area",
    g2_area: zh ? "G2 面积" : "G2 area",
    s_area: result.synchronous_s ? (zh ? "基础 S 期面积" : "Base S area") : (zh ? "S 期面积" : "S area"),
    sync_s_area: zh ? "同步 S 期面积" : "Sync S area",
    sub_g1_count: zh ? "Sub-G1 事件数" : "Sub-G1 events",
    super_g2_count: zh ? "Super-G2 事件数" : "Super-G2 events",
    s_shape: zh ? "S 期形状系数" : "S shape coefficients",
    shift1: zh ? "偏移 1" : "Shift 1",
    shift2: zh ? "偏移 2" : "Shift 2",
    areas: zh ? "各代面积" : "Areas by generation",
    spacing: zh ? "峰间距 (log₁₀)" : "Peak spacing (log₁₀)",
    means: zh ? "各代均值 (log₁₀)" : "Means by generation (log₁₀)",
    observed_cells: zh ? "拟合细胞总数" : "Total fitted cells",
    precursor_cells: zh ? "前体细胞数" : "Precursor cells",
    divided_precursors: zh ? "分裂前体细胞数" : "Divided precursors",
  };
  const fitted: Record<string, number | number[]> = {};
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "number" || Array.isArray(value)) fitted[key] = value;
    else if (key === "g1" || key === "g2") {
      for (const [part, v] of Object.entries(value ?? {}))
        if (typeof v === "number") fitted[key + "_" + part] = v;
    }
  }
  if (data.status === "ok" && isCycle(input)) {
    if (result.sync_s_peak) {
      for (const key of ["mean", "sd", "area"]) fitted["sync_s_" + key] = result.sync_s_peak[key];
    }
    if (result.tail_sd != null) {
      fitted.tail_sd = result.tail_sd;
      for (const key of ["sub_g1_count", "super_g2_count"])
        if (result[key] != null) fitted[key] = result[key];
    }
  }
  if (data.status === "ok" && data.kind === "proliferation" && result.converged) {
    // Standard stores the spacing in log units. Floating stores its means
    // as an array. Use the same fitted scalar values as the results table.
    for (const key of ["generations", "parent_mean", "ratio"]) {
      const value = fitMetricValue(data, key);
      if (value != null) fitted[key] = value;
    }
  }
  if (data.status === "ok" && result.indices) {
    for (const key of ["observed_cells", "precursor_cells", "divided_precursors"])
      fitted[key] = result.indices[key];
  }
  // A Floating fit has no common ratio parameter. Its internal fallback
  // estimate is not an initial constraint or a user-entered value.
  const initial = { ...data.initial };
  if (input.model === "floating" || data.initial.generations === 1) delete initial.ratio;
  const keys = [...new Set([...Object.keys(data.initial), ...Object.keys(fitted)])]
    .filter(key => initial[key] != null || fitted[key] != null);
  const formatted = (v: number | number[]) =>
    Array.isArray(v) ? v.map((item) => formatNumber(item, 4)).join(" · ") : formatNumber(v, 4);
  return (
    <details className="fit-details">
      <summary>{zh ? "查看初值和模型参数" : "Inspect initial values and model parameters"}</summary>
      <div className="fit-facts">
        <span>
          {zh ? "自由度" : "Degrees of freedom"} {formatNumber(result.degrees_of_freedom, 0)}
        </span>
        <span>
          {zh ? "加权残差平方和" : "Weighted sum of squares"} {formatNumber(result.weighted_sum_squares, 3)}
        </span>
        <span>
          {zh ? "分箱宽度" : "Bin width"} {formatNumber(data.bin_width, 4)}
        </span>
      </div>
      <table className="fit-parameters">
        <thead>
          <tr>
            <th>{zh ? "参数" : "Parameter"}</th>
            <th>{zh ? "初值" : "Initial"}</th>
            <th>{zh ? "模型输出" : "Model output"}</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => (
            <tr key={key} data-fit-parameter={key}>
              <th scope="row">
                {labels[key] ?? fitMetricLabel(key, zh, input.kind)}
                {(input.fixed?.includes(key) || (key === "generations" && input.generations != null)) &&
                  (zh ? " · 固定" : " · Fixed")}
              </th>
              <td title={String(initial[key] ?? "")}>{formatted(initial[key])}</td>
              <td title={gainTitle(fitted[key] == null ? undefined : gain, zh, String(fitted[key] ?? ""))}>
                {formatted(fitted[key])}{fitted[key] != null && gainStar(gain)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
