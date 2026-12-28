import PlotOutputMenu from "./PlotOutputMenu";
import { copyPlotText, writePlotImage, writePlotTable, type CopyMode } from "./plot-clipboard";
import { StatisticsCopyHeader } from "./statistics-copy";
import { gainStar, gainTitle, postGainFactor } from "./gain-indicator";
import {analysisOptions} from "./analysis-options.ts";
import { useContext, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ChartNoAxesCombined,
  Check,
  Clipboard,
  ImageDown,
  LoaderCircle,
  MoreHorizontal,
  Play,
  Table2,
  X,
} from "lucide-react";
import { analyzePopulation } from "./bridge";
import type { Workspace } from "./types";
import { useI18n } from "./i18n";
import { useDisplayChannels } from "./AliasContext";
import { parameterChoices } from "./parameter-visibility";
import { formatNumber } from "./display-number";
import { formatAvailableNumber } from "./availability";
import NumberField from "./NumberField";
import { checkedFit, sourceForFit, type FitInput, type FitKind, type FitResult, type StoredFit } from "./fit-record";
import {
  asHistogram,
  cycleIssue,
  curves,
  fitDisplays,
  fitFamily,
  type Display,
  isCycle,
  isLog,
  fitDiagnostic,
  resetInput,
  reviewable,
} from "./fit-panel";
import { downloadBlob, fitReportScene, fitReportTable, metricHint, reportCells } from "./fit-report";
import FitChart from "./FitChart";
import { fitHistogram } from "./fit-appearance";
import { readFormat, type PlotFormat } from "./plot-format";
import FitSettings, { displayOptions, FitParameters } from "./FitSettings";
import "./styles/AdvancedAnalysis.css";
import "./styles/CycleSettings.css";
import "./styles/FitActions.css";

type Props = {
  format?: PlotFormat;
  copyBorder?: boolean;
  workspace: Workspace;
  placement?: {
    mode: import("./fit-views").FitPlacement;
    display?: Display;
    existing?: StoredFit;
    commit: (row: StoredFit, display: Display, keepOpen: boolean) => void;
    busy:boolean; error?:string;
  };
  initialKind?: FitKind;
  initialInput?: FitInput;
  onFit: (input: FitInput, result: FitResult) => StoredFit | undefined;
  onShowFits?: () => void;
  onClose: () => void;
};
type Inquiry = { input: FitInput; delay: number };
type Response = { request: Inquiry; signature: string; result?: FitResult; error?: string };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function AdvancedAnalysis({
  format = readFormat(),
  copyBorder = false,
  workspace,
  placement,
  initialKind = "histogram",
  initialInput,
  onClose,
  onFit,
  onShowFits,
}: Props) {
  const { t, locale, diagnostic } = useI18n(),
    zh = locale === "zh-CN";
  const sample = workspace.samples.find((s) => s.id === workspace.active_id)!;
  const [request, send] = useState<Inquiry>(() => ({
    input:
      initialInput ??
      resetInput({
        kind: initialKind,
        channel: workspace.settings.x,
        sample_id: sample.id,
        gate_id: workspace.selected_gate ?? null,
        bins: 128,
      }),
    delay: 0,
  }));
  const opening = useRef(request);
  const { input } = request,
    { kind, channel, gate_id } = input;
  const gate = workspace.gates.find((g) => g.id === gate_id);
  const channels = useDisplayChannels(sample);
  const signal = channels[channel];
  const source = gate?.name ?? t("app.allEvents");
  const gain = postGainFactor(sample, channel);
  const label = (signal?.name ?? "") + gainStar(gain) +
    (signal?.label && signal.label !== signal.name ? " · " + signal.label : "");
  const cycle = isCycle(input),
    division = kind === "proliferation",
    histogram = kind === "histogram";
  const title = histogram
    ? t("analysis.histogram")
    : cycle
      ? zh
        ? "细胞周期"
        : "Cell cycle"
      : zh
        ? "细胞增殖"
        : "Proliferation";
  const model = cycle
    ? kind === "djf"
      ? "Dean–Jett–Fox" + (input.synchronous_s ? (zh ? " · 同步 S" : " · Sync S") : "")
      : "Watson"
    : division
      ? input.model === "floating"
        ? zh
          ? "浮动"
          : "Floating"
        : zh
          ? "标准"
          : "Standard"
      : "";
  const [settled, settle] = useState<Response>();
  const [displays, setDisplays] = useState(() => fitDisplays(kind, analysisOptions(), placement?.display));
  const family = fitFamily(kind);
  const display = displays[family];
  const [notice, notify] = useState("");
  const show = (next: Display) => {
    notify("");
    setDisplays(old => ({ ...old, [family]: next }));
  };
  const withHeader = useContext(StatisticsCopyHeader);
  const menuSource = useRef<HTMLElement | null>(null);
  const [menu, openMenu] = useState<{ x: number; y: number } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null),
    svg = useRef<SVGSVGElement>(null);
  const [applied, remember] = useState<{ result: FitResult; display: Display }>();
  const fitSource = useMemo(() => sourceForFit(sample, input), [sample, input]);
  const unavailable = !fitSource;
  const invalid = unavailable
    ? t("availability.unavailable")
    : !Number.isInteger(input.bins ?? 128) || (input.bins ?? 128) < 16 || (input.bins ?? 128) > 512
      ? t("analysis.invalidBins")
      : input.max_iterations != null &&
          (!Number.isInteger(input.max_iterations) || input.max_iterations < 1 || input.max_iterations > 200)
        ? zh
          ? "迭代上限须为 1–200 的整数。"
          : "Use a whole number from 1 to 200 for the iteration limit."
        : input.generations != null &&
            (!Number.isInteger(input.generations) || input.generations < 1 || input.generations > 16)
          ? zh
            ? "含亲代的峰数须为 1–16 的整数。"
            : "Use a whole number from 1 to 16 for peaks including the parent."
          : input.min != null && input.max != null && input.min >= input.max
            ? t("analysis.invalidRange")
            : cycleIssue(input, zh);
  const current = settled?.request === request && settled.signature === fitSource?.signature && !invalid;
  const busy = !invalid && !current;
  const error = invalid || (current && settled?.error ? diagnostic(fitDiagnostic(settled.error, zh)) : "");
  const last = settled?.request.input;
  // Keep the chart steady during a local adjustment, never across populations, models or units.
  const sameSource =
    last &&
    settled?.signature === fitSource?.signature &&
    last.sample_id === input.sample_id &&
    last.channel === channel &&
    last.gate_id === gate_id &&
    last.kind === kind &&
    last.model === input.model &&
    last.s_shape === input.s_shape &&
    last.synchronous_s === input.synchronous_s &&
    last.tail_sd === input.tail_sd &&
    last.g1_min === input.g1_min && last.g1_max === input.g1_max &&
    last.g2_min === input.g2_min && last.g2_max === input.g2_max &&
    isLog(last) === isLog(input);
  const result = sameSource && !invalid ? settled?.result : undefined;
  const final = current && !error ? result : undefined;
  const series = result ? curves(result, display, zh) : [];
  const palette = [
    { id: "observed", color: fitHistogram(format, display).color, label: zh ? "观测值" : "Observed" },
    ...series,
  ];
  // Retain the previous table height while recomputing a drag. Its text is hidden and exports stay disabled.
  const cells = result && display.stats ? reportCells(result, zh, gain) : [];
  const state = !final
    ? ""
    : histogram
      ? ""
      : reviewable(final)
        ? zh
          ? "已收敛"
          : "Converged"
        : final.status === "invalid_fit"
          ? zh
            ? "拟合无效"
            : "Invalid fit"
          : zh
            ? "未收敛"
            : "Not converged";
  const adjust = (next: FitInput, delay = 240) => {
    notify("");
    send({ input: next, delay });
  };

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (invalid || !fitSource) return;
    let canceled = false;
    const run = async () => {
      const read = async (query: FitInput) => {
        const data = await analyzePopulation(query);
        return checkedFit(query, data, fitSource);
      };
      let next: FitResult;
      try {
        next = await read(input);
      } catch (e) {
        if (canceled) return;
        // A rejected model can still have a full-event histogram. Do not save the fallback as a fit.
        const preview = histogram ? undefined : await read(asHistogram(input)).catch(() => undefined);
        if (!canceled) {
          settle({ request, signature: fitSource.signature, error: message(e), result: preview });
        }
        return;
      }
      if (canceled) return;
      settle({ request, signature: fitSource.signature, result: next });
    };
    const timer = setTimeout(() => void run(), request.delay);
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [request, invalid, fitSource?.signature]);
  useLayoutEffect(() => {
    const panel = dialog.current?.querySelector<HTMLElement>(".fit-menu");
    if (!menu || !panel) return;
    const close = (e: Event) => {
      if (!(e.target instanceof Node && panel.contains(e.target))) openMenu(null);
    };
    const { width, height } = panel.getBoundingClientRect();
    panel.style.left = Math.max(4, Math.min(menu.x, innerWidth - width - 4)) + "px";
    panel.style.top = Math.max(4, Math.min(menu.y, innerHeight - height - 4)) + "px";
    panel.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    window.addEventListener("focusin", close, true);
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("focusin", close, true);
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [menu]);

  const outputId = useRef(0);
  useLayoutEffect(() => () => { outputId.current++; }, [request, final, display, format, label, zh, copyBorder]);
  const exportData = async (action: CopyMode | "json", invert = false) => {
    if (!final || !svg.current || svg.current.dataset.adjusting || action === "channels") return;
    const id = ++outputId.current;
    const unchanged = () => id === outputId.current;
    notify("");
    try {
      const stem = "CytoGlint-" + kind + "-analysis";
      if (action === "json") {
        const payload = {
          ...final,
          sample: sample.name,
          population_id: gate_id,
          population: source,
          channel_index: channel,
          channel: signal.name,
          compensated: sample.compensated,
          experimental: true,
          request: input,
          note: "Independent implementation. Equivalence to NovoExpress outputs has not been validated.",
        };
        downloadBlob(
          new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
          stem + ".json",
        );
        return;
      }
      const combined = action === "with-stats" || action === "pptx-stats";
      const caption = [sample.display_name || sample.name, title, source, label, model];
      const table = !histogram && reviewable(final) && (combined || action === "text")
        ? fitReportTable(final, caption, zh, gain) : undefined;
      if (action === "text") {
        if (!table) return;
        const message = await copyPlotText(table.text(invert ? !withHeader : withHeader),
          stem, zh ? "已复制拟合统计" : "Fit statistics copied", zh, unchanged);
        if (unchanged()) notify(message);
        return;
      }
      const legend = palette.filter(
        (s) => s.id === "observed" || (s.id === "total" ? display.sum : display.components),
      );
      // Snapshot the preview, never the underlying workspace tile. Explicit
      // table actions add one full table even when preview statistics are hidden.
      const scene = fitReportScene(
        svg.current,
        [sample.name, source, title, state, zh ? "实验性" : "Experimental"].filter(Boolean).join(" · "),
        legend, combined || action === "pptx" ? [] : cells, format,
      );
      const message = combined
        ? await writePlotTable(scene, action, stem, caption, zh, format, copyBorder, async () => table?.image, unchanged)
        : await writePlotImage(scene, action, stem, zh, copyBorder ? format : undefined, unchanged);
      if (unchanged()) notify(message);
    } catch {
      if (unchanged()) notify(zh ? "无法复制或导出，请检查浏览器权限。" : "Copy or export failed. Check browser permissions.");
    }
  };
  const menuAt = (x: number, y: number) => openMenu({ x, y });
  const dismiss = () => {
    openMenu(null);
    menuSource.current?.focus({ preventScroll: true });
  };
  const opts = displayOptions(zh);
  const copy = zh ? "复制图像" : "Copy image",
    save = zh ? "下载图像" : "Save image",
    settings = zh ? title + "设置" : title + " settings";
  const included = result
    ? t("analysis.includedExcluded", {
        included: formatNumber(result.included, 0),
        excluded: formatNumber(result.excluded, 0),
      })
    : "";
  const validFit = final && reviewable(final);
  const update = placement?.mode === "update";
  const appliedHere = final && applied?.result === final && (!update || applied.display === display);
  // Preview is disposable, including changes made by dragging handles or
  // switching models. Save only the settled, converged request on explicit
  // action. Applying to an existing plot updates its display in place.
  const accept = (close: boolean) => {
    if (!final || !validFit || placement?.busy || svg.current?.dataset.adjusting) return;
    // A display-only edit should not fork the fit or invalidate peak undo.
    // An explicit refit always issues a new request, even on the same input.
    const prior = placement?.existing;
    const displayOnly = update && request === opening.current && prior?.linkId &&
      prior.status === "ok" && prior.source.signature === fitSource?.signature &&
      JSON.stringify(prior.input) === JSON.stringify(input);
    const row = displayOnly ? prior : onFit(input, final);
    if (!row) {
      notify(zh ? "无法保存，请检查群体并重新拟合。" : "Cannot save. Check the population and refit.");
      return;
    }
    if (placement && (close || update)) placement.commit(row, display, !close);
    if (close) {
      if (!placement) onClose();
      return;
    }
    remember({ result: final, display });
    notify(update ? (zh ? "已应用至图" : "Plot updated") : (zh ? "结果已保存" : "Fit saved"));
  };
  const chartStatus = [model, included, error ? (zh ? "仅直方图" : "Histogram only") : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <dialog
      className="modal analysis-modal ff-fit"
      data-placement={placement?.mode}
      data-cycle={cycle || undefined}
      inert={placement?.busy}
      ref={dialog}
      aria-labelledby="analysis-title"
      onCancel={(e) => {
        e.preventDefault();
        if (menu) openMenu(null);
        else onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const box = e.currentTarget.getBoundingClientRect();
          if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
            onClose();
        }
      }}
    >
      <div className="modal-heading">
        <h2 id="analysis-title">
          <ChartNoAxesCombined size={16} />
          {title}
        </h2>
        <div className="fit-sample" title={sample.name}>
          {sample.name}
        </div>
        <span>
          {formatAvailableNumber(gate ? gate.count : sample.events, unavailable ? false : gate?.available, 0)}{" "}
          {zh ? "个事件" : "events"}
        </span>
        <button className="icon-button" aria-label={t("analysis.close")} onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <div className="fit-source">
        <label>
          {t("analysis.type")}
          <select
            aria-label={t("analysis.typeLabel")}
            value={cycle ? "djf" : kind}
            onChange={(e) => adjust(resetInput(input, { kind: e.target.value as FitKind, log10: false }), 0)}
          >
            <option value="histogram">{t("analysis.histogram")}</option>
            <option value="djf">{zh ? "细胞周期" : "Cell cycle"}</option>
            <option value="proliferation">{zh ? "细胞增殖" : "Proliferation"}</option>
          </select>
        </label>
        <label>
          {zh ? "群体" : "Population"}
          <select
            aria-label={zh ? "分析群体" : "Analysis population"}
            value={gate_id ?? ""}
            onChange={(e) => adjust(resetInput(input, { gate_id: e.target.value || null }), 0)}
          >
            <option value="">{t("app.allEvents")}</option>
            {workspace.gates.map((g) => (
              <option value={g.id} key={g.id} disabled={g.available === false}>
                {g.name}
                {g.available === false ? " · " + t("availability.unavailable") : ""}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("analysis.channel")}
          <select
            aria-label={t("analysis.channelLabel")}
            value={channel}
            onChange={(e) => adjust(resetInput(input, { channel: Number(e.target.value) }), 0)}
          >
            {parameterChoices({ ...sample, channels }, [channel]).map(({ channel: c, index: i, visible }) => (
              <option key={i} value={i} disabled={!!sample.unavailable_channels?.[i]}>
                {c.name}{gainStar(postGainFactor(sample, i))}
                {!visible ? " · " + t("visibility.hidden") : ""}
                {sample.unavailable_channels?.[i] ? " · " + t("availability.unavailable") : ""}
                {c.label && c.label !== c.name ? " · " + c.label : ""}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("analysis.bins")}
          <NumberField
            type="number"
            min="16"
            max="512"
            precision={0}
            aria-label={t("analysis.binsLabel")}
            value={Number.isNaN(input.bins) ? "" : (input.bins ?? 128)}
            onChange={(e) => adjust({ ...input, bins: e.target.value === "" ? NaN : Number(e.target.value) })}
          />
        </label>
        {(["min", "max"] as const).map((key) => (
          <label key={key}>
            {key === "min" ? t("analysis.min") : t("analysis.max")}
            <NumberField
              type="number"
              step="any"
              precision={4}
              aria-label={t("analysis.parameterLabel", { parameter: key })}
              value={input[key] ?? ""}
              placeholder={result ? formatNumber(result[key], 3) : zh ? "自动" : "Auto"}
              peer={String(input[key === "min" ? "max" : "min"] ?? "")}
              onChange={(e) =>
                adjust({ ...input, [key]: e.target.value === "" ? undefined : Number(e.target.value) })
              }
            />
          </label>
        ))}
      </div>
      <div className="fit-layout">
        <div className="fit-main" aria-busy={busy}>
          <div className="fit-status" role="status">
            {busy ? (
              <>
                <LoaderCircle size={13} className="spin" />
                {t("analysis.computing")}
              </>
            ) : error ? (
              <span className="fit-alert">{error}</span>
            ) : final?.result ? (
              <>
                <b className={"fit-state " + (validFit ? "converged" : "unconverged")}>{state}</b>
                <span title={metricHint("rms", zh)}>RMS {formatNumber(final.result.rms, 3)}</span>
                <span>{t("analysis.iterations", { count: formatNumber(final.result.iterations, 0) })}</span>
                {!validFit && (
                  <strong className="fit-alert">
                    {zh ? "仅供检查，不报告指标" : "Review only · metrics withheld"}
                  </strong>
                )}
              </>
            ) : (
              <b>{t("analysis.fullHistogram")}</b>
            )}
            <button
              className="icon-button"
              aria-label={settings}
              aria-haspopup="menu"
              aria-expanded={!!menu}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                menuSource.current = e.currentTarget;
                menuAt(r.right - 228, r.bottom + 2);
              }}
            >
              <MoreHorizontal size={17} />
            </button>
          </div>
          {result ? (
            <div
              className="fit-plot"
              tabIndex={0}
              role="group"
              aria-label={title + " · " + label}
              aria-keyshortcuts="Control+c Meta+c Shift+F10 ContextMenu"
              aria-haspopup="menu"
              onPointerDown={e => {
                if (!(e.target as Element).closest("svg [tabindex]"))
                  e.currentTarget.focus({preventScroll:true});
              }}
              onKeyDown={e => {
                if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey) return;
                if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                  e.preventDefault();
                  e.stopPropagation();
                  if (svg.current?.dataset.adjusting) return;
                  const box = e.currentTarget.getBoundingClientRect();
                  menuSource.current = e.currentTarget;
                  menuAt(box.left + 12, box.top + 12);
                } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "c") {
                  if (window.getSelection()?.isCollapsed === false) return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (final && !e.repeat && !svg.current?.dataset.adjusting) void exportData("image");
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                if (svg.current?.dataset.adjusting) return;
                menuSource.current = e.currentTarget;
                menuAt(e.clientX, e.clientY);
              }}
            >
              <FitChart
                format={format}
                key={[channel, gate_id, kind].join("-")}
                input={input}
                result={result}
                series={series}
                display={display}
                svg={svg}
                channel={label}
                status={chartStatus}
                disabled={busy}
                pending={busy}
                onEdit={(next) => adjust(next, 0)}
              />
            </div>
          ) : (
            <div className="fit-empty">
              <ChartNoAxesCombined size={28} />
              {busy
                ? t("analysis.computing")
                : zh
                  ? "请检查通道、群体和范围"
                  : "Check the channel, population and range"}
            </div>
          )}
          {result?.result?.warnings?.map((s: string, i: number) => (
            <p key={i} className="fit-alert">
              {diagnostic(fitDiagnostic(s, zh))}
            </p>
          ))}
          {cells.length > 0 && (
            <table className="fit-data" aria-label={zh ? "拟合结果" : "Fitting results"}>
              <tbody>
                {Array.from({ length: Math.ceil(cells.length / 3) }, (_, i) => (
                  <tr key={i}>
                    {cells.slice(i * 3, i * 3 + 3).flatMap((cell) => [
                      <th title={cell.hint} key={cell.key}>
                        {cell.label}
                      </th>,
                      <td key={cell.key + "-v"} title={gainTitle(cell.raw == null ? undefined : gain, zh, String(cell.raw ?? ""))}>
                        {cell.value}
                      </td>,
                    ])}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {result?.result && <FitParameters data={result} input={input} gain={gain} />}
        </div>
        <FitSettings
          input={input}
          result={result}
          display={display}
          onEdit={adjust}
          onShow={show}
          palette={palette}
        />
      </div>
      <p className="fit-caution">
        {zh
          ? "实验性模型，尚未与 NovoExpress 输出对照。合成示例仅供测试。"
          : "Experimental · NovoExpress equivalence unverified. Synthetic examples are for testing."}
      </p>
      <footer className="modal-footer">
        {onShowFits && (
          <button className="button" disabled={busy} onClick={onShowFits}>
            <Table2 size={14} />
            {zh ? "结果管理" : "Manage results"}
          </button>
        )}
        <span role="status" className={placement?.error?"fit-place-error":undefined}>{placement?.error??notice}</span>
        <button className="button" disabled={!final} title={copy + " · Ctrl / ⌘ + C"} onClick={() => void exportData("image")}>
          <Clipboard size={14} />
          {copy}
        </button>
        <button className="button" disabled={!final} title={save} onClick={() => void exportData("png")}>
          <ImageDown size={14} />
          PNG
        </button>
        <button
          className="button"
          disabled={!final}
          aria-label={t("analysis.export")}
          title={t("analysis.export")}
          onClick={() => void exportData("json")}
        >
          <ArrowDownToLine size={14} />
          JSON
        </button>
        <button
          className={histogram ? "button primary" : "button"}
          disabled={busy || !!invalid}
          aria-label={histogram ? t("analysis.calculate") : t("analysis.runFit")}
          onClick={() => adjust(input, 0)}
        >
          <Play size={13} />
          {histogram ? t("analysis.calculate") : zh ? "重新拟合" : "Refit"}
        </button>
        {!histogram && <button className="button" data-fit-apply=""
          disabled={!validFit || !!appliedHere || placement?.busy}
          title={update
            ? (zh ? "应用拟合与显示，继续编辑" : "Update the fit and display, then continue editing")
            : (zh ? "仅保存至拟合结果，继续编辑" : "Save the fit to results and continue editing")}
          onClick={() => accept(false)}>
          {update ? (zh ? "应用" : "Apply") : (zh ? "保存结果" : "Save fit")}
        </button>}
        {!histogram && !placement && <button className="button primary" data-fit-ok=""
          disabled={!validFit} onClick={() => accept(true)}>
          {zh ? "确定" : "OK"}
        </button>}
        {placement&&!histogram&&<button className="button primary fit-place" data-fit-place={placement.mode}
          disabled={!validFit||placement.busy}
          title={!validFit?(zh?"拟合收敛后可放入工作区":"A converged fit is required"):placement.mode!=="create"?(zh?"保留原图与门，可随时还原":"Preserve the original plot and gates for restoration"):undefined}
          onClick={() => accept(true)}>
          {placement.mode==="create"?(zh?"新建图":"Create plot"):placement.mode==="update"?(zh?"更新此图":"Update plot"):(zh?"转换当前图":<>Convert <span className="fit-current">current </span>plot</>)}
        </button>}
        {!histogram && <button className="button" data-fit-cancel="" onClick={onClose}
          title={zh ? "放弃未应用的更改" : "Discard unapplied changes"}>
          {zh ? "取消" : "Cancel"}
        </button>}
      </footer>
      {menu && (
        <div
          role="menu"
          className="fit-menu plot-menu plot-commands"
          aria-label={settings}
          aria-keyshortcuts="Control+C Meta+C"
          onContextMenu={e => e.preventDefault()}
          onKeyDownCapture={e => {
            if (e.nativeEvent.isComposing || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "c") return;
            e.stopPropagation();
            e.preventDefault();
            if (!e.repeat && final) {
              dismiss();
              void exportData("image");
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              dismiss();
              return;
            }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
            e.preventDefault();
            const list = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled:not(.plot-output-menu *)"));
            list[e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 :
              (list.indexOf(document.activeElement as HTMLButtonElement) +
                (e.key === "ArrowDown" ? 1 : -1) +
                list.length) %
                list.length
            ]?.focus();
          }}
        >
          <button
            role="menuitem"
            onClick={() => {
              openMenu(null);
              dialog.current?.querySelector<HTMLSelectElement>(".fit-settings select")?.focus();
            }}
          >
            {settings}
          </button>
          {!histogram &&
            (Object.keys(opts) as (keyof typeof opts)[]).map((key) => (
              <button
                role="menuitemcheckbox"
                key={key}
                aria-checked={display[key]}
                disabled={key === "fill" && !display.components}
                onClick={() => {
                  show({ ...display, [key]: !display[key] });
                  openMenu(null);
                }}
              >
                {opts[key]}
                {display[key] && <Check size={14} />}
              </button>
            ))}
          <hr />
          <button
            role="menuitem"
            disabled={busy}
            onClick={() => {
              adjust(resetInput(input), 0);
              openMenu(null);
            }}
          >
            {zh ? "重置约束与范围" : "Reset constraints and bounds"}
          </button>
          <PlotOutputMenu shortcut zh={zh} fit image={!!final} stats={!histogram && !!validFit}
            imageOnly={histogram || !validFit} close={dismiss}
            share={(mode, invert) => void exportData(mode, invert)}
          />
        </div>
      )}
    </dialog>
  );
}
