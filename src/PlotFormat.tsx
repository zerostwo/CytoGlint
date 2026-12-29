import { gateLabelView, resetPlotDisplay, type AnalysisOptions } from "./analysis-options";
import { histogramFills } from "./histogram-format";
import {preferences as spacePreferences} from "./space-context.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import FormatObjects from "./FormatObjects";
import { ListTree, Download, FolderOpen, PanelLeft, PanelRight, RotateCcw, SwatchBook, X } from "lucide-react";
import { useI18n } from "./i18n";
import { useChannelAliases } from "./AliasContext";
import { styleNumberOptions } from "./display-number";
import {
  defaultFormat,
  fontFamilies,
  formatKey,
  gradients,
  loadStyle,
  serializeStyle,
  plotFont,
  readFormat,
  type PlotFormat,
  type TextStyle,
  type TextTarget,
  textChildren,
  inheritTextStyle,
  textStyle,
  textKeys,
  setGroupVisibility,
  setAutomaticColor,
  updateTextStyle,
} from "./plot-format";
import type { Workspace } from "./types";
import {
  archiveAppearance, restoreAppearance, type PlotAppearance,
  changeTitleVisibility, titleVisibility, restoreWorkspaceTitle, type WorkspaceTitles,
} from "./style-archive";
import { useStyleMap } from "./use-style-map";
import { copyGateFormats, type AnalysisCopy } from "./replacement-presentation";
import {
  applyPlotFormat, preserveLinkedFormats, sameDefaults, formatSelection, formatOptions, namedFormats, formatTargets, type FormatChoice, type FormatPlan,
  type FormatScope, type PlotChoice, objectLeaves, type ObjectSelection,
} from "./plot-format-targets";
import { acceptsGraphic, graphics, graphicName, type GraphicObject } from "./plot-format-graphics";
import "./styles/PlotFormat.css";

// Switching to gray in Format should be reversible with the same
// Pseudocolor command as a switch made directly from the plot menu.
function rememberColor(old: PlotAppearance | undefined, format: PlotFormat, base: PlotFormat) {
  const prior = old?.format.gradient ?? base.gradient;
  const previous = prior === "gray" ? old?.previous : prior;
  return format.gradient === "gray" && previous ? { previous } : {};
}

export function useAppearance(
  plots: PlotChoice[],
  workspace: Workspace | null | undefined,
  well: string | undefined,
  options: AnalysisOptions,
) {
  const view = useMemo(() => gateLabelView(options.showGateNames, options.showGatePercent),
    [options.showGateNames, options.showGatePercent]);
  const [defaults, saveBase] = useState(readFormat);
  const [titles, setTitles] = useState<WorkspaceTitles>(() => new Map());
  const workspaceTitle = titles.get(well);
  // Keep the remaining format linked to preferences, even for future plots.
  const base = useMemo(() => workspaceTitle === undefined || workspaceTitle === titleVisibility(defaults)
    ? defaults : setGroupVisibility(defaults, "title", workspaceTitle), [workspaceTitle, defaults]);
  const state = useStyleMap<PlotAppearance>(well);
  const { values: custom, update: setCustom } = state;
  const [dialog, select] = useState<{ id: string; well?: string; part?: TextTarget }>();
  const editing = dialog?.well === well ? dialog?.id : undefined;
  const [preview, peek] = useState<FormatPlan>();
  const edit = (id?: string, part?: TextTarget) => {
    peek(undefined);
    select(id ? { id, well, part } : undefined);
  };
  useEffect(() => {
    if (dialog && dialog.well !== well) edit(undefined);
  }, [dialog, well]);
  const persist = (format: PlotFormat) => {
    saveBase(format);
    try {
      spacePreferences.setItem(formatKey, JSON.stringify(format));
    } catch {
      /* Session only */
    }
  };
  const previewStyles = useMemo(() => {
    if (!editing || !preview) return;
    const next = new Map<string, PlotFormat>();
    for (const id of preview.targets)
      next.set(id, applyPlotFormat(custom.get(id)?.format ?? base, preview, id));
    return next;
  }, [editing, preview, custom, base]);
  const get = (id: string) =>
    previewStyles?.get(id) ?? custom.get(id)?.format ?? base;
  const change = (id: string, patch: Partial<PlotFormat>) =>
    setCustom((old) => {
      const next = new Map(old);
      const prior = old.get(id);
      const format = { ...(prior?.format ?? base), ...patch };
      next.set(id, { ...rememberColor(prior, format, base), format });
      return next;
    });
  const editor = editing && (
    <FormatDialog
      key={editing}
      choices={plots}
      workspace={workspace}
      current={editing}
      linked={!custom.has(editing)}
      initial={custom.get(editing)?.format ?? base}
      part={dialog?.part}
      base={base}
      preview={peek}
      close={() => edit(undefined)}
      save={(plan, asDefault, useDefaults) => {
        // An object-only default must not import unrelated plot-local colors,
        // visibility, or the current workspace's temporary title preference.
        if (asDefault) persist(applyPlotFormat(defaults, plan));
        setCustom((old) => {
          const next = new Map(old);
          for (const { id } of plots) {
            if (plan.targets.has(id)) {
              const prior = old.get(id);
              const previous = prior?.format ?? base;
              const format = applyPlotFormat(previous, plan, id);
              if (useDefaults) next.delete(id);
              else if ((!plan.object && !plan.graphic) || asDefault || !sameDefaults(previous, format))
                next.set(id, { ...rememberColor(prior, format, base), format });
            } else if (asDefault && !old.has(id)) next.set(id, { format: base });
          }
          return next;
        });
      }}
    />
  );
  return {
    base: defaults,
    workspaceTitle,
    titleState(): boolean | "mixed" {
      const first = plots.length ? titleVisibility(get(plots[0].id)) : titleVisibility(base);
      return plots.some(p => titleVisibility(get(p.id)) !== first) ? "mixed" : first;
    },
    showTitles(visible: boolean, asDefault = false, resetDisplay = false) {
      // The ribbon affects the current workspace. Settings also changes
      // the linked default without replacing the other per-plot styles.
      const next = resetDisplay ? resetPlotDisplay(defaults) : defaults;
      if (asDefault) persist(setGroupVisibility(next, "title", visible));
      setTitles(old => restoreWorkspaceTitle(old, well, plots.length ? visible : undefined));
      setCustom(old => changeTitleVisibility(
        resetDisplay && !sameDefaults(next, defaults) ? preserveLinkedFormats(old, plots, base, next) : old,
        visible,
      ));
    },
    get: (id: string) => view(get(id)),
    edit,
    editor,
    change,
    togglePseudocolor(id: string) {
      setCustom((old) => {
        const prior = old.get(id);
        const current = prior?.format ?? base;
        const gradient = current.gradient;
        return new Map(old).set(
          id,
          gradient === "gray"
            ? { format: { ...current, gradient: prior?.previous ?? "spectral" } }
            : { format: { ...current, gradient: "gray" }, previous: gradient },
        );
      });
    },
    copyAnalysis: (replacement: AnalysisCopy) => setCustom(old => copyGateFormats(old, replacement, base)),
    archive: () => archiveAppearance(workspace, custom),
    restore(raw: unknown, workspace: Workspace, destination?: string, title?: unknown) {
      const { custom, invalid } = restoreAppearance(raw, workspace);
      state.restore(destination, custom);
      setTitles(old => restoreWorkspaceTitle(old, destination, title));
      edit(undefined);
      return invalid + Number(title !== undefined && typeof title !== "boolean");
    },
    reset: () => {
      state.reset();
      setTitles(new Map());
      edit(undefined);
    },
    defaults: (f: PlotFormat, includeCustom: boolean | "new" = false) => {
      if (includeCustom === "new") {
        if (sameDefaults(f, defaults)) return;
        setCustom(old => preserveLinkedFormats(old, plots, base, f));
      }
      persist(f);
      if (includeCustom === true || titleVisibility(f) !== titleVisibility(defaults))
        setTitles(old => restoreWorkspaceTitle(old, well, undefined));
      // Applying user defaults affects the visible workspace only. Other wells
      // keep their explicit plot formats, even when their plot IDs coincide.
      if (includeCustom === true) state.restore(well, new Map());
    },
  };
}


function FormatDialog({
  choices,
  workspace,
  current,
  initial,
  part,
  linked,
  base,
  save,
  close,
  preview,
}: {
  choices: PlotChoice[];
  workspace?: Workspace | null;
  current: string;
  preview: (plan?: FormatPlan) => void;
  initial: PlotFormat;
  part?: TextTarget;
  linked: boolean;
  base: PlotFormat;
  save: (plan: FormatPlan, asDefault: boolean, useDefaults: boolean) => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const zh = useI18n().locale === "zh-CN";
  const aliases = useChannelAliases();
  // Snapshot eligible plots once. The toolbar passes a fresh flattened
  // array on each preview, and the modal blocks edits to the workspace.
  const [plots] = useState(() => formatOptions(choices, workspace, aliases));
  const named = useMemo(() => namedFormats(plots, current), [plots, current]);
  const [draft, change] = useState(initial),
    [following, follow] = useState(linked),
    [all, applyAll] = useState<FormatScope>("one"),
    [asDefault, remember] = useState(false);
  const [live, setLive] = useState(true);
  const [side, dock] = useState<"left" | "right" | "center">();
  const single = named.find(plot => plot.value === all);
  const [object, targetObject] = useState<ObjectSelection>(part ?? "all");
  const [objectOnly, limit] = useState(false);
  const [group, selectGroup] = useState<GraphicObject | "text">("text");
  const graphic = objectOnly && group !== "text" ? group : undefined;
  const [selected, choose] = useState<ReadonlySet<string>>(() => new Set([current]));
  const source = plots.find(p => p.id === current);
  const value = following ? base : draft;
  const spectrumPlots = useMemo(() => new Set(plots.filter(p => p.kind === "spectrum").map(p => p.id)), [plots]);
  const requested = useMemo(() => formatTargets(plots, current, all, selected),
    [plots, current, all, selected]);
  const targets = useMemo(() => graphic ? formatTargets(plots, current, all, selected, graphic) : requested,
    [plots, current, all, selected, graphic, requested]);
  const previewPlot = single?.id ?? (targets.has(current) ? current : targets.values().next().value ?? current);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    if (side) return;
    // Place the preview beside the plot if there is room. Keep the workspace
    // unchanged and respect any explicit dock or center choice thereafter.
    const place = () => {
      const tile = Array.from(document.querySelectorAll<HTMLElement>(".plot-tile[data-plot-id]"))
        .find(node => node.dataset.plotId === previewPlot && node.offsetWidth);
      const box = tile?.getBoundingClientRect();
      const width = dialog.offsetWidth;
      const left = box && box.left - width - 8;
      const right = box && box.right + 8;
      // When neither side fits, expose as much of the destination as possible.
      // This matters for a target near the edge of a narrow multi-plot grid.
      const x = right !== undefined && right + width <= innerWidth - 8 ? right
        : left !== undefined && left >= 8 ? left
        : box && innerWidth > width + 32
          ? (box.left > innerWidth - box.right ? 8 : innerWidth - width - 8)
          : undefined;
      dialog.style.marginLeft = x === undefined ? "" : x + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(dialog);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      dialog.style.marginLeft = "";
    };
  }, [previewPlot, side]);
  const spectrumOnly = targets.size > 0 && [...targets].every(id => spectrumPlots.has(id));
  const unavailable = !graphic && spectrumOnly && objectOnly && !objectLeaves(object, true).length;
  useEffect(() => {
    if (graphic || !spectrumOnly || unavailable) return;
    const rows = typeof object === "string" ? [object] : object;
    const valid = rows.filter(key => key !== "gateLabel" && key !== "xLabel");
    if (valid.length === rows.length) return;
    if (objectOnly) remember(false);
    targetObject(valid.length > 1 ? valid : valid[0] ?? "all");
  }, [spectrumOnly, object, objectOnly, unavailable, graphic]);
  const mask = objectOnly && !graphic ? object : undefined;
  const plan = useMemo(() => ({ value, targets, object: mask, graphic, spectrumOnly, spectrumPlots }),
    [value, targets, mask, graphic, spectrumOnly, spectrumPlots]);
  useEffect(() => preview(live ? plan : undefined), [plan, live, preview]);
  const apply = () => save(plan, !following && asDefault, !objectOnly && following);
  const title = zh ? "图形格式" : "Plot format";
  return (
    <dialog
      className="ff-preferences ff-format-dialog"
      ref={ref}
      aria-label={title}
      data-side={side}
      data-preview={live}
      onCancel={e => { if (e.target === e.currentTarget) close(); }}
    >
      <header>
        <strong>{title} · {source?.name}</strong>
        {(["left", "right"] as const).map(where => {
          const label = where === "left"
            ? zh ? "靠左显示" : "Dock left"
            : zh ? "靠右显示" : "Dock right";
          return <button key={where} aria-label={label} title={label}
            aria-pressed={side === where} onClick={() => dock(side === where ? "center" : where)}>
            {where === "left" ? <PanelLeft size={14}/> : <PanelRight size={14}/>}
          </button>;
        })}
        <button aria-label={zh ? "关闭" : "Close"} onClick={close}>
          <X size={16} />
        </button>
      </header>
      {unavailable && <span className="format-unavailable" role="alert">
        {zh ? "光谱图没有所选对象，请改选其他对象。" : "These objects are unavailable on spectra. Select another object."}
      </span>}
      {graphic && targets.size !== requested.size &&
        <span className="format-unavailable" data-format-count={targets.size} role={targets.size ? "status" : "alert"}>
          {targets.size
            ? (zh ? "仅应用到兼容图" : "Compatible plots only")+" · "+targets.size+" / "+requested.size
            : (zh ? "目标图不含此对象，请更换对象或目标图。" : "No matching plots. Choose another object or target.")}
          {!!targets.size && <button type="button" data-format-compatible=""
            onClick={() => { choose(new Set(targets)); applyAll("selected"); }}>
            {zh ? "仅保留兼容图" : "Keep compatible"}
          </button>}
        </span>}
      <FormatEditor
        graphic={graphic}
        spectrum={spectrumOnly && !unavailable}
        target={object}
        onTarget={next => {
          if (objectOnly && next !== object) remember(false);
          targetObject(next);
        }}
        objectOnly={objectOnly}
        value={value}
        change={next => { follow(false); change(next); }}
        defaultLink={
          <label className="format-check">
            <input type="checkbox" name="useDefaults" checked={following}
              onChange={e => { follow(e.target.checked); remember(false); }} />
            {zh ? "使用默认格式" : "Use default format"}
          </label>
        }
      />
      <div className="format-scope">
        <label>
          <input
            type="checkbox"
            checked={live}
            onChange={(e) => setLive(e.target.checked)}
          />
          {zh ? "预览" : "Preview"}
        </label>
        <label>
          {zh ? "应用到" : "Apply to"}
          <select
            name="formatTarget"
            title={single?.hint}
            value={all}
            onChange={(e) => applyAll(e.target.value as FormatScope)}
          >
            {named.length ? <optgroup label={zh ? "当前样本中的图" : "Plots in current sample"}>
              {named.map(item => <option key={item.id} value={item.value} title={item.hint}>
                {item.label}{item.id === current ? (zh ? " · 当前" : " · Current") : ""}
              </option>)}
            </optgroup> : <option value="one">{zh ? "当前图" : "Current plot"}</option>}
            {source?.sample && <option value="sample">
              {zh ? "当前样本" : "Current sample"} ({plots.filter(p => p.sample === source.sample).length})
            </option>}
            <option value="same">
              {zh ? "同类型图" : "Same type"} ({plots.filter(p => p.kind === source?.kind).length})
            </option>
            <option value="all">
              {zh ? "所有图" : "All plots"} ({plots.length})
            </option>
            <option value="selected">{zh ? "选择图…" : "Choose plots…"}</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            disabled={following}
            checked={!following && asDefault}
            title={objectOnly ? (zh ? "仅设为选中对象的默认格式" : "Set defaults only for the selected object") : undefined}
            onChange={(e) => remember(e.target.checked)}
          />
          {zh ? "设为默认" : "Set as default"}
        </label>
      </div>
      {all === "selected" && <FormatPicker graphic={graphic} plots={plots} current={current}
        selected={selected} choose={choose} zh={zh}/>}
      <footer>
        <div className="format-only">
          <label title={zh ? "仅应用所选文字、网格、散点或其他对象" : "Limit to selected text, grid, dots or other objects"}>
            <input type="checkbox" name="objectOnly" checked={objectOnly}
              aria-label={zh ? "仅选中对象" : typeof object === "string" ? "Selected object only" : "Selected objects only"}
              onChange={e => { limit(e.target.checked); remember(false); }} />
            {objectOnly ? zh ? "仅应用" : "Only" : zh ? "仅选中对象" : "Selected objects only"}
          </label>
          {objectOnly && <select name="formatGroup" aria-label={zh?"格式对象":"Format object"} value={group}
            onChange={e=>{ selectGroup(e.target.value as GraphicObject | "text"); remember(false); }}>
            <option value="text">{zh?"所选文字与轴":"Text & axes"}</option>
            {graphics.map(key=><option key={key} value={key}>{graphicName(key,zh)}</option>)}
          </select>}
        </div>
        <button className="secondary" onClick={close}>
          {zh ? "取消" : "Cancel"}
        </button>
        <button
          className="secondary"
          disabled={!targets.size || unavailable}
          onClick={apply}
        >
          {zh ? "应用" : "Apply"}
        </button>
        <button
          disabled={!targets.size || unavailable}
          onClick={() => {
            apply();
            close();
          }}
        >
          {zh ? "确定" : "OK"}
        </button>
      </footer>
    </dialog>
  );
}

export function FormatEditor({
  value: f,
  change,
  defaultLink,
  target, onTarget, objectOnly, spectrum, graphic,
}: {
  value: PlotFormat;
  change: (f: PlotFormat) => void;
  defaultLink?: React.ReactNode;
  target?: ObjectSelection;
  onTarget?: (target: ObjectSelection) => void;
  objectOnly?: boolean;
  graphic?: GraphicObject;
  spectrum?: boolean;
}) {
  const zh = useI18n().locale === "zh-CN";
  const label = (en: string, cn: string) => (zh ? cn : en);
  const [showObjects, expandObjects] = useState(() =>
    window.matchMedia("(min-width: 960px) and (min-height: 600px)").matches);
  const [local, chooseLocal] = useState<ObjectSelection>("all");
  const part = target ?? local;
  const choosePart = onTarget ?? chooseLocal;
  const { ids, styles, weights, current, mixed } = formatSelection(f, part, spectrum, objectOnly);
  const changeParts = (edit: (style: PlotFormat, key: TextTarget) => PlotFormat, selection = part) => {
    // Global changes still set defaults. Constrained branches only own the
    // visible leaves, never an unrelated frame or a hidden spectrum label.
    if (selection === "all" && !objectOnly) change(edit(f, "all"));
    else change(objectLeaves(selection, spectrum).reduce<PlotFormat>(edit, f));
  };
  const linkedInk = ids.filter(id => id === "title" || id === "gateLabel").length;
  const auto = styles.every(s => s.autoColor);
  const anyAuto = styles.some(s => s.autoColor);
  const visibility = (k: keyof PlotFormat) => {
    const children = k === "labels" ? textChildren("labels") :
      k === "numbers" ? textChildren("ticks") :
      k === "title" ? textChildren("title") : undefined;
    return children?.filter(id => !spectrum || id !== "xLabel").map(id => textStyle(f, id).visible);
  };
  const mixedLabel = label("Mixed", "混合");
  const options: [TextTarget, string, string, string][] = [
    ["all", "", "All text", "全部文字"],
    ["title", "├ ", "Plot title", "图标题"],
    ["axes", "├ ", "Both axes", "全部坐标轴"],
    ["xAxis", "│　├ ", "X axis", "X 轴"],
    ["xLabel", "│　│　├ ", "X axis title", "X 轴标题"],
    ["xTicks", "│　│　└ ", "X tick values", "X 轴刻度"],
    ["yAxis", "│　└ ", "Y axis", "Y 轴"],
    ["yLabel", "│　　　├ ", "Y axis title", "Y 轴标题"],
    ["yTicks", "│　　　└ ", "Y tick values", "Y 轴刻度"],
    ["gateLabel", "└ ", "Gate label", "门标签"],
    ["labels", "", "X + Y titles", "X + Y 轴标题"],
    ["ticks", "", "X + Y ticks", "X + Y 轴刻度"],
  ];
  const update = (k: keyof PlotFormat, v: string | number | boolean) => {
    if (k === "weight" || textKeys.some((key) => key === k))
      changeParts((style, key) => updateTextStyle(style, key, k as Exclude<keyof TextStyle, "autoColor">, v));
    else if (k === "labels" || k === "title" || k === "numbers")
      change(setGroupVisibility(f, k, Boolean(v)));
    else change({ ...f, [k]: v });
  };
  const check = (k: keyof PlotFormat, en: string, cn: string) => {
    const states = visibility(k);
    const partial = states ? states.some(v => v !== states[0]) : mixed(k);
    return (
      <label className="format-check">
        <input
          type="checkbox"
          name={k}
          checked={!partial && (states?.[0] ?? !!current[k])}
          ref={(el) => { if (el) el.indeterminate = partial; }}
          onChange={(e) => update(k, e.target.checked)}
        />
        {label(en, cn)}
      </label>
    );
  };
  const typeToggle = (key: "bold" | "italic", glyph: string, title: string) => (
    <label className="format-type-switch" title={title}>
      <input type="checkbox" name={key} aria-label={title}
        checked={!mixed(key) && current[key]}
        ref={el => { if (el) el.indeterminate = mixed(key); }}
        onChange={e => update(key, e.target.checked)} />
      <span aria-hidden="true">{glyph}</span>
    </label>
  );
  const color = (k: keyof PlotFormat, en: string, cn: string) => (
    <label className="format-color">
      {label(en, cn)}
      <input
        type="color"
        name={k}
        value={String(current[k])}
        disabled={k === "text" && auto}
        data-mixed={mixed(k) || (k === "text" && anyAuto && !auto)}
        title={mixed(k) ? mixedLabel : String(current[k])}
        onChange={(e) => update(k, e.target.value)}
      />
    </label>
  );
  const select = (
    k: keyof PlotFormat,
    en: string,
    cn: string,
    values: readonly string[] | readonly number[],
    names?: string[],
  ) => {
    const value = current[k];
    const choices = typeof value === "number"
      ? styleNumberOptions(values as readonly number[], value, k === "size" ? " pt" : k === "opacity" ? "%" : "")
      : values.map((v, i) => ({ value: v, label: names?.[i] ?? v, title: undefined }));
    const isMixed = mixed(k);
    return (
      <label className="format-select">
        {label(en, cn)}
        <select
          name={k}
          disabled={k === "weight" && !weights.length}
          value={isMixed ? "" : String(value)}
          title={isMixed ? undefined : choices.find(choice => choice.value === value)?.title}
          onChange={(e) => update(k, typeof value === "number" ? Number(e.target.value) : e.target.value)}
        >
          {isMixed && <option disabled value="">{mixedLabel}</option>}
          {choices.map(choice => (
            <option value={choice.value} key={choice.value} title={choice.title}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
    );
  };
  const picker = useRef<HTMLInputElement>(null);
  const [invalid, fail] = useState(false);
  const saveFile = () => {
    const url = URL.createObjectURL(
      new Blob([serializeStyle(f)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "CytoGlint.plot-style.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  const ramp =
    spectrum && f.gradient === "spectral" ? ["#0d0df2","#0df2f2","#0df20d","#f2f20d","#f20d0d"] :
    f.gradient === "custom" ? [f.cold, f.hot] : gradients[f.gradient];
  const full = !objectOnly && !spectrum;
  const dots = full || graphic === "dots";
  const palette = !objectOnly || graphic === "palette";
  const cells = full || graphic === "density";
  const histogram = full || graphic === "histogram";
  const contour = full || graphic === "contour";
  const gateLines = full || graphic === "gates";
  const gateValues = full || graphic === "values";
  return (
    <section className="format-editor" data-graphic={graphic} data-tree={(!graphic && showObjects) || undefined}>
      <div className="format-heading">
        <strong>
          <SwatchBook size={14} />
          {label("Plot appearance", "绘图样式")}
        </strong>
        <input
          type="file"
          hidden
          ref={picker}
          accept=".json"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            try {
              if (file.size > 16384) throw Error();
              change(loadStyle(await file.text()));
              fail(false);
            } catch {
              fail(true);
            }
          }}
        />
        <button
          type="button"
          title={label("Load style", "读取样式")}
          aria-label={label("Load style", "读取样式")}
          onClick={() => picker.current?.click()}
        >
          <FolderOpen size={14} />
        </button>
        <button
          type="button"
          title={label("Save style", "保存样式")}
          aria-label={label("Save style", "保存样式")}
          onClick={saveFile}
        >
          <Download size={14} />
        </button>
        {defaultLink ?? (
          <button type="button" onClick={() => change(defaultFormat)}>
            <RotateCcw size={13} />
            {label("Restore defaults", "恢复默认")}
          </button>
        )}
      </div>
      {invalid && (
        <span role="alert">
          {zh
            ? "请选择有效的 CytoGlint 图形样式文件"
            : "Choose a valid CytoGlint plot style file"}
        </span>
      )}
      {!graphic && showObjects && <FormatObjects spectrum={spectrum} zh={zh} value={f} selected={part} choose={choosePart}
          visibility={(selection, visible) => changeParts((style, key) =>
            updateTextStyle(style, key, "visible", visible), selection)}
          labels={new Map(options.map(([key, , en, cn])=>[key,label(en,cn)]))}/>}
      {!graphic && <fieldset className="format-type">
        <legend>{label("Text & axes", "文字与坐标轴")}</legend>
        <div className="format-row text-part">
          <button type="button" className="fo-switch" aria-expanded={showObjects}
            title={showObjects ? label("Hide object tree","隐藏对象树") : label("Show object tree","显示对象树")} aria-label={label("Object tree","对象树")}
            onClick={()=>expandObjects(!showObjects)}>
            <ListTree size={14}/>
          </button>
          <label>
            {label("Object", "对象")}
            <select
              name="part"
              value={typeof part === "string" ? part : ""}
              onChange={(e) => choosePart(e.target.value as TextTarget)}
            >
              {typeof part !== "string" && <option disabled value="">
                {zh ? `已选 ${ids.length} 个对象` : `${ids.length} objects`}
              </option>}
              {options.filter(([key]) => !spectrum || (key !== "gateLabel" && key !== "xLabel"))
                .map(([key, prefix, en, cn]) => (
                <option key={key} value={key} aria-label={label(en,cn)}>
                  {prefix}{label(en,cn)}
                  {key !== "all" && textChildren(key).some(id => f.objects?.[id]) ? " •" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="format-check">
            <input
              name="part-visible"
              type="checkbox"
              checked={!mixed("visible") && styles[0].visible}
              ref={(el) => { if (el) el.indeterminate = mixed("visible"); }}
              onChange={e => changeParts((style, key) =>
                updateTextStyle(style, key, "visible", e.target.checked))}
            />
            {label("Visible", "显示")}
          </label>
          {part !== "all" && <button
            type="button"
            disabled={!ids.some(id => f.objects?.[id])}
            onClick={() => changeParts(inheritTextStyle)}
          >
            {label("Inherit", "继承默认")}
          </button>}

        </div>
        {select("font", "Font", "字体", fontFamilies)}
        {select(
          "size",
          "Size",
          "字号",
          [6, 7, 8, 8.25, 9, 10, 11, 12, 14, 16, 18, 20],
        )}
        <div className="format-text-color">
          {color("text", "Text", "文字")}
          <label className="format-check" title={label(
            "Gate labels and plot titles follow the gate. Other text uses black.",
            "门标签和图标题跟随门色，其他文字用黑色。"
          )}>
            <input type="checkbox" name="autoColor" checked={auto}
              ref={el => { if (el) el.indeterminate = anyAuto && !auto; }}
              onChange={e => changeParts((style, key) => setAutomaticColor(style, key, e.target.checked))}/>
            {linkedInk === ids.length
              ? label("Gate color", "跟随门色")
              : linkedInk ? label("Default", "默认颜色") : label("Black", "默认黑色")}
          </label>
        </div>
        {!objectOnly && color("background", "Background", "背景")}
        <div className="format-row">
          <div className="format-type-switches">
            {typeToggle("bold", "B", label("Bold", "加粗"))}
            {typeToggle("italic", "I", label("Italic", "斜体"))}
          </div>
          {part === "all" && check("labels", "Axis labels", "轴标题")}
          {part === "all" && check("numbers", "Ticks", "刻度值")}
          {!objectOnly && check("frame", "Frame", "边框")}
          {part === "all" && check("title", "Plot title", "图标题")}
        </div>
        {(!objectOnly || weights.length > 0) && <div className="format-row">
          {!objectOnly && check("grid", "Grid", "网格")}
          {!objectOnly && color("gridColor", "Grid color", "网格颜色")}
          {select("weight", part === "all" && !objectOnly ? "Line width" : "Axis width",
            part === "all" && !objectOnly ? "线宽" : "轴线宽",
            [0.5, 1, 1.5, 2, 2.5, 3, 4])}
        </div>}
        <output
          style={{
            font: plotFont(current),
            color: current.text,
            backgroundColor: f.background,
            backgroundImage: !objectOnly && f.grid
              ? "linear-gradient(" +
                f.gridColor +
                " 1px, transparent 1px),linear-gradient(90deg," +
                f.gridColor +
                " 1px, transparent 1px)"
              : "none",
          }}
        >
          {textKeys.some(key => key !== "visible" && mixed(key))
            ? ids.map((id, i) => <span key={id}
                style={{ font: plotFont(styles[i]), color: styles[i].text }}
                title={options.find(([key])=>key===id)?.[zh ? 3 : 2]}>
                {({ title: label("Plot", "图"), xLabel: "X", xTicks: "10³",
                  yLabel: "Y", yTicks: "10⁴", gateLabel: "P1" })[id]}
              </span>)
            : "CD45　0　10³　10⁴　10⁵"}
        </output>
      </fieldset>}
      {(graphic==="page" || graphic==="grid") && <fieldset>
        <legend>{graphicName(graphic,zh)}</legend>
        {graphic==="grid" ? <>
          {check("grid","Grid","网格")}{color("gridColor","Grid color","网格颜色")}
        </> : <>
          {color("background","Background","背景")}{check("frame","Frame","边框")}
        </>}
      </fieldset>}
      {(dots || palette || cells) &&
        <fieldset className="format-points">
          <legend>{graphic ? graphicName(graphic,zh) : spectrum ? label("Spectrum", "光谱图") : label("Scatter & density", "散点与密度")}</legend>
          {dots && <>
          {color("point", "Dot color", "点颜色")}
          {color("outside", "Outside gate", "门外颜色")}
          {select(
            "dotSize",
            "Dot size",
            "点大小",
            [0.5, 1, 1.5, 1.8, 2, 2.5, 3, 4, 5, 6],
          )}
          {select(
            "opacity",
            "Opacity",
            "不透明度",
            [10, 20, 30, 40, 50, 55, 60, 70, 80, 90, 100],
          )}
          {select(
            "pointShape",
            "Shape",
            "点形状",
            ["square", "circle"],
            zh ? ["方形", "圆形"] : ["Square", "Circle"],
          )}
          </>}
          {palette && <>
          {select(
            "gradient",
            "Density",
            "密度色带",
            Object.keys(gradients),
            zh
              ? ["光谱", "Viridis", "Inferno", "灰度", "自定义"]
              : ["Spectral", "Viridis", "Inferno", "Grayscale", "Custom"],
          )}
          {f.gradient === "custom" && (
            <>
              {color("cold", "Low", "低密度")}
              {color("hot", "High", "高密度")}
            </>
          )}
          <i
            style={{
              background: "linear-gradient(to right," + ramp.join(",") + ")",
            }}
          />
          </>}
          {cells && select("binSize", "Cell size", "色块大小", [1, 2, 3, 4, 5, 6, 8, 10])}
          {cells && check("smoothDensity", "Smooth density", "平滑密度")}
        </fieldset>}
        {(histogram || contour || gateLines || gateValues) && <div className="format-other">
        {(histogram || contour) && <fieldset>
          <legend>{graphic ? graphicName(graphic,zh) : label("Histogram & contour", "直方图与等高线")}</legend>
          {histogram && color("histogram", "Histogram", "直方图")}
          {contour && color("contour", "Contour", "等高线")}
          {histogram && select(
            "fill",
            "Fill",
            "填充",
            histogramFills.map(choice => choice.plot),
            histogramFills.map(choice => zh ? choice.zh : choice.en),
          )}
          {histogram && check("smoothHistogram", "Smooth histogram", "平滑直方图")}
        </fieldset>}
        {(gateLines || gateValues) && <fieldset>
          <legend>{graphic ? graphicName(graphic,zh) : label("Gates", "门")}</legend>
          {gateLines && select("gateWidth", "Line width", "线宽", [0.5, 1, 1.5, 2, 2.5, 3, 4])}
          {gateLines && color("gateColor", "Gate color", "门颜色")}
          <div className="format-row">
            {gateLines && check("sourceColors", "Gate palette", "门配色")}
            {gateLines && check("colorEvents", "Color events", "门内着色")}
            {gateValues && check("gateName", "Name", "名称")}
            {gateValues && check("percent", "Percentage", "百分比")}
            {gateValues && select("digits", "Decimals", "小数位", [0, 1, 2, 3, 4])}
          </div>
        </fieldset>}
        </div>}
    </section>
  );
}

function FormatPicker({ plots, current, selected, choose, zh, graphic }: {
  graphic?: GraphicObject;
  plots: FormatChoice[];
  current: string;
  selected: ReadonlySet<string>;
  choose: (next: ReadonlySet<string>) => void;
  zh: boolean;
}) {
  const [query, search] = useState("");
  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = new Map<string | undefined, FormatChoice[]>();
    for (const plot of plots) {
      if (needle && ![plot.owner, plot.axes, plot.channels, plot.name, plot.id]
        .some(value => value?.toLowerCase().includes(needle))) continue;
      const group = matches.get(plot.sample);
      if (group) group.push(plot);
      else matches.set(plot.sample, [plot]);
    }
    return matches;
  }, [plots, query]);
  const toggle = (items: FormatChoice[], checked: boolean) => {
    const next = new Set(selected);
    for (const { id } of items) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    choose(next);
  };
  const matches = [...groups.values()].flat();
  const outside = selected.size - matches.filter(plot => selected.has(plot.id)).length;
  const searchField = useRef<HTMLInputElement>(null);
  const anchor = useRef<string | null>(null);
  const selectRange = (plot: FormatChoice, on: boolean, extend: boolean) => {
    const from = extend ? matches.findIndex(p => p.id === anchor.current) : -1;
    const to = matches.indexOf(plot);
    if (from < 0) {
      anchor.current = plot.id;
      toggle([plot], on);
    } else toggle(matches.slice(Math.min(from, to), Math.max(from, to) + 1), on);
  };
  const filter = zh ? "样本、图或通道" : "Sample, plot or channel";
  return (
    <section className="format-picker" aria-label={zh ? "选择图" : "Choose plots"}>
      <div>
        <input ref={searchField} type="search" aria-label={filter} placeholder={filter}
          value={query} onChange={e => { anchor.current = null; search(e.target.value); }}/>
        <span role="status">{selected.size} / {plots.length}</span>
        {outside > 0 && <span className="format-outside" role="status">
          {zh ? "筛选外已选" : "Selected outside filter"} {outside}
        </span>}
        {outside > 0 && !!matches.length && <button className="only-matches" onClick={() => {
          anchor.current = null;
          choose(new Set(matches.map(plot => plot.id)));
          searchField.current?.focus();
        }}>{zh ? "仅选筛选结果" : "Only matches"} ({matches.length})</button>}
        <button onClick={() => { anchor.current = null; toggle(matches, true); }} disabled={!groups.size}>
          {query.trim() ? zh ? "选中结果" : "Select matches" : zh ? "全选" : "Select all"}
        </button>
        <button onClick={() => { anchor.current = null; choose(new Set()); }} disabled={!selected.size}>
          {zh ? "清空" : "Clear"}
        </button>
      </div>
      <section>
        {!groups.size && <span>{zh ? "没有匹配的图" : "No matching plots"}</span>}
        {[...groups].map(([id, rows]) => {
          const count = rows.filter(p => selected.has(p.id)).length;
          return <section key={id ?? ""}>
            <label className="format-owner">
              <input type="checkbox" checked={count === rows.length}
                ref={el => { if (el) el.indeterminate = count > 0 && count < rows.length; }}
                onChange={e => { anchor.current = null; toggle(rows, e.target.checked); }}/>
              <strong title={rows[0].owner}>{rows[0].owner || (zh ? "样本" : "Sample")}</strong>
              <small>{count} / {rows.length}</small>
            </label>
            {rows.map(plot => {
              const skipped = graphic && !acceptsGraphic(graphic,plot.kind);
              const note = skipped ? zh ? "不适用" : "Not applicable" : undefined;
              return <label key={plot.id} data-format-skipped={skipped || undefined}
                onMouseDown={e => { if (e.shiftKey) e.preventDefault(); }}
                onClick={e => {
                  if (!e.shiftKey || e.target instanceof HTMLInputElement) return;
                  e.preventDefault();
                  selectRange(plot, !selected.has(plot.id), true);
                }}
                title={[plot.owner, plot.name, plot.axes, plot.id].filter(Boolean).join(" · ")}>
                <input type="checkbox" value={plot.id} checked={selected.has(plot.id)}
                  onChange={e => selectRange(plot, e.target.checked, (e.nativeEvent as MouseEvent).shiftKey)}/>
                <span>{plot.name}</span>
                {plot.id === current && <b>{zh ? "当前" : "Current"}</b>}
                <small>{note ?? plot.axes}</small>
              </label>;
            })}
          </section>;
        })}
      </section>
    </section>
  );
}
