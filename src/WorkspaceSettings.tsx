import {preferences as spacePreferences} from "./space-context.ts";
import { AuditLogButton } from "./AuditLog";
import AnalysisPreferences,{AbsolutePreferences,type SettingsChange,type TitleControls} from "./AnalysisPreferences";
import type {AnalysisOptions} from "./analysis-options";
import { PlotShortcuts } from "./PlotShortcuts";
import { copyHeaderLabel, statisticsCopyHint } from "./statistics-copy";
import { FormatEditor } from "./PlotFormat";
import { defaultFormat, plotFont, type PlotFormat } from "./plot-format";
import { axisMultiplier, formatAxisTick } from "./axis-ticks";
import { logicleScale, sourceLogicle } from "./axis-preview";
import { studioDots } from "./studio-density";
import { useEffect, useRef, useState } from "react";
import TablePreferences from "./TablePreferences";
import ReportPreferences from "./ReportPreferences";
import "./styles/Preferences.css";
import { cleanTableDefaults, type TableDefaults } from "./table-defaults";
import {
  ChartScatter, Check, ChevronLeft, Clock, FileText, Grid2X2, Keyboard,
  ListOrdered, Moon, Settings, Sun, Table2, X,
} from "lucide-react";
import {
  setStudioMode, setStudioPalette, studioModes, studioPalette, studioPalettes,
  useStudioMode, useStudioPalette, useStudioTheme, type StudioPalette,
} from "./studio-theme";
import { useI18n } from "./i18n";
import {LotSettings} from "./SampleLots";
import LanguageSelector from "./LanguageSelector";
import { cleanPrefix, prefixLimits, type NamePrefixes } from "./name-prefixes";
import type { NewPlotFamily } from "./new-plot-preferences";
import type { PlotKind } from "./types";

export function BrandMark() {
  return (
    <svg width="24" height="24" viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" rx="10" fill="#0867cc"/>
      <path fill="#fff" d="M24.7 7.6a13.4 13.4 0 1 0 7.5 19.8l-4.6-2.6a8.2 8.2 0 1 1-4.5-12.2Z"/>
      <path fill="#a1f5e9" d="M29 5c1.3 6.7 2.3 7.7 8 9-5.7 1.3-6.7 2.3-8 9-1.3-6.7-2.3-7.7-8-9 5.7-1.3 6.7-2.3 8-9Z"/>
      <circle cx="19" cy="21" r="2" fill="#a1f5e9"/>
    </svg>
  );
}

export function PlotGlyph({ kind }: { kind: PlotKind }) {
  return (
    <svg
      className="plot-glyph" data-glyph={kind}
      width="16"
      height="16"
      viewBox="0 0 18 18"
      aria-hidden="true"
      stroke="currentColor"
      strokeWidth="1.4"
      fill="none"
      strokeLinejoin="round"
    >
      <path d="M2 2v14h14" />
      {kind === "density" ? (
        <g fill="currentColor" stroke="none">
          <ellipse
            cx="9"
            cy="9"
            rx="7.8"
            ry="4.2"
            transform="rotate(-45 9 9)"
            opacity=".26"
          />
          <ellipse
            cx="9"
            cy="9"
            rx="5"
            ry="2.6"
            transform="rotate(-45 9 9)"
            opacity=".6"
          />
          <circle cx="9" cy="9" r="1.7" />
        </g>
      ) : kind === "contour" ? (
        <g transform="rotate(40 10 8)">
          <ellipse cx="10" cy="8" rx="4.8" ry="7" />
          <ellipse cx="10" cy="8" rx="2" ry="4" />
        </g>
      ) : kind === "histogram" ? (
        <path
          d="M4 15v-3h2V8h2V3h2v3h2v5h2v4"
          fill="currentColor"
          fillOpacity=".15"
        />
      ) : kind === "spectrum" ? (
        <path d="m3 12 3-5 2 3 4-7 3 8" />
      ) : (
        <path
          strokeWidth="2.4"
          strokeLinecap="round"
          d="M5 12h0M7 8h0M10 10h0M11 6h0M15 4h0M14 12h0"
        />
      )}
    </svg>
  );
}

type Display = NamePrefixes & { traditionalIcons?: boolean; tableDefaults?: TableDefaults; columns: number; comfortable: boolean; hints: boolean; copyBorder: boolean; colorNewGates: boolean };
const key = "flowforge.web.display.v1";
function readDisplay(): Display {
  const defaults = { columns: 0, comfortable: false, hints: false, copyBorder: false, colorNewGates: true };
  if (
    typeof document !== "undefined" &&
    document.querySelector('meta[name="flow-review"]')
  )
    return defaults;
  try {
    const v = JSON.parse(spacePreferences.getItem(key) || "{}");
    return {
      columns: [1, 2, 3, 4, 5].includes(v.columns) ? v.columns : 0,
      comfortable: v.comfortable === true,
      traditionalIcons: v.traditionalIcons === true,
      hints: v.hints === true,
      copyBorder: v.copyBorder === true,
      colorNewGates: v.colorNewGates !== false,
      tableDefaults: cleanTableDefaults(v.tableDefaults),
      samplePrefix: cleanPrefix(v.samplePrefix, "samplePrefix"),
      specimenPrefix: cleanPrefix(v.specimenPrefix, "specimenPrefix"),
    };
  } catch {
    return defaults;
  }
}

export function useDisplay(
  hosted: boolean,
  hideTree: boolean,
  inspector: boolean,
  size: number,
) {
  const [display, setDisplay] = useState<Display>(() =>
    hosted ? readDisplay() : { columns: 2, comfortable: false, hints: false, copyBorder: false, colorNewGates: true },
  );
  const [width, resize] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );
  useEffect(() => {
    const measure = () => resize(window.innerWidth);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const update = (patch: Partial<Display>) => {
    const next = { ...display, ...patch };
    setDisplay(next);
    if (hosted && !document.querySelector('meta[name="flow-review"]'))
      try {
        spacePreferences.setItem(key, JSON.stringify(next));
      } catch {
        /* Session only. */
      }
  };
  const usable =
    width -
    (!hideTree && width >= 1000 ? 246 : 0) -
    (inspector && width >= 1000 ? 272 : 0);
  const auto = Math.max(
    1,
    Math.min(
      4,
      Math.floor(
        (usable - 3) / (size ? size + 3 : display.comfortable ? 350 : 250),
      ),
    ),
  );
  return { display, update, auto };
}

// Draw the same illustrative point cloud in each preview. No experiment data is read.
function DensityPreview({palette, dark, zh}: {palette: StudioPalette; dark: boolean; zh: boolean}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const title = dark ? (zh ? "深色" : "Dark") : (zh ? "浅色" : "Light");
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const colors = studioPalette(palette, dark);
    const ink = dark ? "#e3e9ee" : defaultFormat.text;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.clearRect(0, 0, 320, 314);
    ctx.translate(44, 12);
    ctx.strokeStyle = dark ? "#adb5be" : "#414750";
    ctx.fillStyle = ink;
    ctx.lineWidth = 0.85;
    ctx.strokeRect(0, 0, 250, 250);
    ctx.font = plotFont(defaultFormat);
    const vertical = axisMultiplier([0, 250000], true);
    const horizontal = logicleScale(sourceLogicle(262144, 50));
    ctx.textAlign = "right";
    for (let tick = 0; tick <= 5; tick++) {
      const y = 250 - tick * 50;
      ctx.fillRect(-4, y, 4, 0.8);
      ctx.fillText(formatAxisTick(tick * 50000 / vertical.factor), -6, y + 4);
    }
    ctx.textAlign = "center";
    for (const tick of [-100, 0, 100, 1000, 10000, 100000]) {
      const x = horizontal.forward(tick) * 250;
      ctx.fillRect(x, 250, 0.8, 4);
      ctx.fillText(formatAxisTick(tick, 3, true), x, 265);
    }
    ctx.fillText("CD45 · APC-A", 125, 285);
    ctx.save();
    ctx.rotate(-Math.PI / 2);
    ctx.fillText("SSC-A " + vertical.caption, -125, -31);
    ctx.restore();

    // Density is computed per bin, then painted from sparse to dense.
    let seed = 11;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const cell = defaultFormat.binSize;
    const columns = Math.ceil(250 / cell) + 1;
    const bins = new Uint32Array(columns * columns);
    const clusters = [
      [132, 84, 14, 29, .31, 2850],
      [164, 148, 15, 21, .43, 7800],
      [193, 200, 12, 14, .38, 11300],
      [47, 215, 16, 13, -.15, 2020],
      [125, 145, 50, 70, .36, 1280],
    ];
    const dots = studioDots(clusters.reduce((sum, c) => sum + c[5], 0));
    let peak = 1;
    for (const [cx, cy, rx, ry, tilt, count] of clusters) {
      for (let i = 0; i < count; i++) {
        const radius = Math.sqrt(-2 * Math.log(random()));
        const angle = random() * 2 * Math.PI;
        const dy = radius * Math.sin(angle) * ry;
        const x = cx + radius * Math.cos(angle) * rx + tilt * dy;
        const y = cy + dy;
        if (x < 1 || y < 1 || x >= 249 || y >= 249) continue;
        const bin = Math.floor(x / cell) + columns * Math.floor(y / cell);
        peak = Math.max(peak, ++bins[bin]);
        dots.add(x, y, bin);
      }
    }
    ctx.save();
    dots.paint(ctx, bins, peak, colors, 250, dark);
    ctx.restore();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(102, 41);
    ctx.lineTo(156, 16);
    ctx.lineTo(234, 160);
    ctx.lineTo(229, 235);
    ctx.lineTo(137, 238);
    ctx.lineTo(99, 210);
    ctx.closePath();
    ctx.stroke();
  }, [palette, dark]);
  return <figure data-preview={dark ? "dark" : "light"}>
    <figcaption>{title}</figcaption>
    <canvas ref={canvas} width={640} height={628} role="img"
      aria-label={zh ? palette + " 模拟密度预览" : palette + " sample density preview"}/>
    <div className="studio-density-key">
      {zh ? "低" : "Low"}
      <i style={{background: "linear-gradient(to right," + studioPalette(palette, dark).join(",") + ")"}} />
      {zh ? "高" : "High"}
    </div>
  </figure>;
}

function StudioAppearance({zh, dark}: {zh: boolean; dark: boolean}) {
  const mode = useStudioMode();
  const palette = useStudioPalette();
  const labels = {Auto: "自动", Light: "浅色", Dark: "深色"};
  return <section className="studio-appearance">
    <h2>{zh ? "外观" : "Appearance"}</h2>
    <div className="studio-mode">
      <div role="group" aria-label={zh ? "主题" : "Theme"}>
        {studioModes.map(name => {
          const Icon = {Auto: Clock, Light: Sun, Dark: Moon}[name];
          return <button type="button" key={name} aria-pressed={name === mode} onClick={() => setStudioMode(name)}>
            <Icon size={14}/>{zh ? labels[name] : name}
          </button>;
        })}
      </div>
      <small>{zh ? "自动 · 本地时间 07:00 至 19:00 使用浅色" : "Auto · Light from 07:00 to 19:00 local time"}</small>
    </div>
    <h3>{zh ? "密度配色" : "Density palette"}
      <small>{zh ? "Spectral 渐变 · 仅屏幕显示" : "Spectral gradient · Display only"}</small>
    </h3>
    <div className="studio-palettes" role="group" aria-label={zh ? "密度配色" : "Density palette"}>
      {studioPalettes.map(name =>
        <button type="button" key={name} aria-pressed={palette === name} onClick={() => setStudioPalette(name)}>
          {name}{palette === name && <Check size={13}/>}
          <i style={{background: "linear-gradient(to right," + studioPalette(name, dark).join(",") + ")"}}/>
        </button>)}
    </div>
    <h3>{zh ? "密度预览" : "Density preview"}<small>{zh ? "模拟数据" : "Sample data"}</small></h3>
    <div className="studio-previews">
      <DensityPreview palette={palette} dark={false} zh={zh}/>
      <DensityPreview palette={palette} dark={true} zh={zh}/>
    </div>
  </section>;
}

export function WorkspaceSettings({
  studio = false,
  returnToLibrary = false,
  display,
  update,
  family,
  onFamily,
  busy,
  appearance,
  onAppearance,
  withHeader, setWithHeader, options, changeOptions, onAbsolute, plotTitles,
  onResetLayout,
}: {
  studio?: boolean;
  returnToLibrary?: boolean;
  appearance?: PlotFormat;
  onAppearance?: (style: PlotFormat, includeCustom?: boolean | "new") => void;
  plotTitles: () => TitleControls;
  options?: AnalysisOptions;
  changeOptions?: SettingsChange;
  onAbsolute?: () => void;
  withHeader?:boolean;
  setWithHeader?:(value:boolean)=>void;
  onResetLayout?: () => void;
  display: Display;
  update: (patch: Partial<Display>) => void;
  family: NewPlotFamily;
  onFamily: (next: NewPlotFamily) => void;
  busy: boolean;
}) {
  const theme = useStudioTheme(studio);
  const [section, show] = useState<"appearance" | "layout" | "plots" | "shortcuts" | "analysis" | "absolute" | "columns" | "report">("layout");
  const plots = section === "plots";
  const [columnDraft, editColumns] = useState<TableDefaults>();
  const checked = columnDraft && cleanTableDefaults(columnDraft);
  const invalidColumns = !!columnDraft && !checked;
  const [includeCustom, overwrite] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const { locale, t } = useI18n();
  const zh = locale === "zh-CN";
  const title = zh ? "设置" : "Settings";
  const [draft, setDraft] = useState<NamePrefixes>({});
  const invalid = (field: keyof NamePrefixes) =>
    !!draft[field]?.trim() && !cleanPrefix(draft[field], field);
  const prefixField = (field: keyof NamePrefixes, label: string, placeholder: string) => (
    <label>
      {label}
      <input type="text" name={field} autoComplete="off" spellCheck={false}
        placeholder={placeholder} value={draft[field] ?? display[field] ?? ""}
        aria-invalid={invalid(field)} onFocus={e=>e.target.select()}
        onChange={e=>setDraft({...draft, [field]:e.target.value})}
        onKeyDown={e=>{
          if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
        }}
        onBlur={()=>{
          if (draft[field] === undefined || invalid(field)) return;
          update({ [field]: cleanPrefix(draft[field], field) });
          setDraft({ ...draft, [field]: undefined });
        }}/>
    </label>
  );
  const issue = invalid("samplePrefix") ? "samplePrefix" : invalid("specimenPrefix") ? "specimenPrefix" : null;
  const cannotFinish = (section === "layout" && !!issue) || (section === "columns" && invalidColumns);
  const parameter = <>
    <label>
      {zh ? "首选参数" : "Preferred parameter"}
      <select
        name="newPlotFamily" disabled={busy}
        aria-label={zh ? "首选参数" : "Preferred parameter"} value={family}
        onChange={(e) => onFamily(e.target.value as NewPlotFamily)}
      >
        <option value="height">{t("plots.heightPreferred")}</option>
        <option value="area">{t("plots.areaPreferred")}</option>
      </select>
    </label>
    {display.hints && <p>{t("plots.newParametersHelp")}</p>}
  </>;
  const gateColor = (
    <label title={zh ? "关闭后新建的门为黑色，已有门保持原色" : "When off, new gates are black. Existing gates keep their colors."}>
      {zh ? "新建门显示颜色" : "Show color for new gates"}
      <input name="colorNewGates" type="checkbox" checked={display.colorNewGates}
        onChange={(e) => update({ colorNewGates: e.target.checked })} />
    </label>
  );
  function finish() {
    if (checked) update({tableDefaults:Object.keys(checked).length ? checked : undefined});
    dialog.current?.close();
  }
  return (
    <>
      <button
        className={studio ? "ff-settings studio-brand" : "ff-settings"}
        aria-label={studio ? title : undefined}
        title={title}
        onClick={() => {
          overwrite(false);
          show(studio && onAppearance ? "appearance" : "layout");
          dialog.current?.showModal();
        }}
        aria-haspopup="dialog"
      >
        {studio ? <><BrandMark/>CytoGlint<Settings aria-hidden="true" className="studio-gear" size={14}/></> : <><Settings size={15} />{title}</>}
      </button>
      <dialog
        className={
          section !== "layout"
            ? "ff-preferences ff-format-dialog"
            : "ff-preferences"
        }
        ref={dialog}
        data-studio-settings={(studio && !!onAppearance) || undefined}
        data-theme={studio ? theme : undefined}
        data-preferences={section}
        data-icons={display.traditionalIcons ? "traditional" : "standard"}
        aria-label={title}
        onClose={()=>{setDraft({});editColumns(undefined);}}
      >
        <header>
          {studio && onAppearance && <button className="studio-settings-back" disabled={cannotFinish} onClick={finish}>
            <ChevronLeft size={15}/>{returnToLibrary ? (zh ? "返回文件库" : "Back to library") : (zh ? "返回分析" : "Back to analysis")}
          </button>}
          <strong>{title}</strong>
          {(!studio || !onAppearance) && <button
            aria-label={zh ? "关闭" : "Close"}
            onClick={() => dialog.current?.close()}
          >
            <X size={17} />
          </button>}
        </header>
        {onAppearance && (
          <nav className="settings-tabs" aria-label={zh?"设置分类":"Settings categories"}
            onKeyDown={event=>{
              if(event.ctrlKey || event.altKey || event.metaKey) return;
              const entries = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
              const index = entries.indexOf(event.target as HTMLButtonElement);
              if(index < 0) return;
              const next = { ArrowDown: index+1, ArrowRight: index+1, ArrowUp: index-1, ArrowLeft: index-1,
                Home: 0, End: entries.length-1 }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              const target = entries[(next+entries.length)%entries.length];
              target.focus();
              target.click();
            }}>
            {studio && <button aria-pressed={section === "appearance"} onClick={() => show("appearance")}>
              <Sun size={15}/>{zh ? "外观" : "Appearance"}
            </button>}
            <button
              aria-pressed={section === "layout"}
              onClick={() => show("layout")}
            >
              <Grid2X2 size={14} />
              {zh ? "工作区" : "Workspace"}
            </button>
            <button
              aria-pressed={section === "shortcuts"}
              onClick={() => show("shortcuts")}
            >
              <Keyboard size={14} />
              {zh ? "快捷键" : "Shortcuts"}
            </button>
            {options&&changeOptions&&<button aria-pressed={section==="analysis"} onClick={()=>show("analysis")}>
              <Settings size={14}/>{zh?"分析":"Analysis"}</button>}
            <button aria-pressed={plots} onClick={() => show("plots")}>
              <ChartScatter size={14} />
              {zh ? "图形" : "Plots"}
            </button>
            {options && changeOptions && (
              <button aria-pressed={section === "absolute"} onClick={() => show("absolute")}>
                <ListOrdered size={14} />
                {zh ? "绝对计数" : "Absolute count"}
              </button>
            )}
            <button data-table-preferences aria-pressed={section === "columns"} onClick={() => show("columns")}>
              <Table2 size={14} />{zh ? "统计表" : "Statistics table"}
            </button>
            <button data-report-preferences aria-pressed={section === "report"} onClick={()=>show("report")}>
              <FileText size={14}/>{zh ? "报告" : "Report"}
            </button>
          </nav>
        )}
        {section === "appearance" ? (
          <StudioAppearance zh={zh} dark={theme === "dark"}/>
        ) : section === "report" ? (
          <ReportPreferences zh={zh}/>
        ) : section === "columns" ? (
          <TablePreferences zh={zh} value={columnDraft ?? display.tableDefaults ?? {}}
            change={editColumns} invalid={invalidColumns}/>
        ) : section === "absolute" && options && changeOptions ? (
          <AbsolutePreferences
            options={options}
            patch={changeOptions}
            zh={zh}
            onOpen={onAbsolute && (() => {dialog.current?.close(); onAbsolute();})}
          />
        ) : section === "analysis" && options && changeOptions ? (
          <AnalysisPreferences titles={plotTitles()} options={options} patch={changeOptions} zh={zh}
            parameter={parameter} gateColor={gateColor} busy={busy}
            resetDisplay={() => { onFamily("height"); update({ colorNewGates: true }); }}
            defaults={appearance && onAppearance ? { value: appearance, save: f => onAppearance(f, "new") } : undefined}/>
        ) : section === "shortcuts" ? (
          <PlotShortcuts />
        ) : plots && appearance && onAppearance ? (
          <FormatEditor value={appearance} change={style => onAppearance(style, includeCustom)} />
        ) : (
          <div className="workspace-preferences">
            {studio && <h3><Grid2X2 size={15}/>{zh ? "工作区" : "Workspace"}</h3>}
            <LanguageSelector />
            <label className="pref-icon-style">
              <span>{zh ? "使用传统图标" : "Use traditional icons"}
                <span aria-hidden="true"><PlotGlyph kind="scatter"/><PlotGlyph kind="histogram"/><Table2 size={14} /></span>
              </span>
              <input name="traditionalIcons" type="checkbox" checked={!!display.traditionalIcons}
                onChange={e=>update({traditionalIcons:e.target.checked})}/>
            </label>
            <label>
              {zh ? "界面密度" : "Display density"}
              <select
                value={display.comfortable ? "comfortable" : "compact"}
                onChange={(e) =>
                  update({ comfortable: e.target.value === "comfortable" })
                }
              >
                <option value="compact">{zh ? "紧凑" : "Compact"}</option>
                <option value="comfortable">
                  {zh ? "宽松" : "Comfortable"}
                </option>
              </select>
            </label>
            <label>
              {zh ? "每行图数" : "Plots per row"}
              <select
                value={display.columns}
                onChange={(e) => update({ columns: Number(e.target.value) })}
              >
                <option value={0}>{zh ? "自适应" : "Auto"}</option>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <label>
              {zh ? "显示操作提示" : "Show tool hints"}
              <input
                type="checkbox"
                checked={display.hints}
                onChange={(e) => update({ hints: e.target.checked })}
              />
            </label>
            <label>
              {zh ? "复制图像时添加虚线边框" : "Copy plots with a dotted border"}
              <input
                name="copyBorder"
                type="checkbox"
                checked={display.copyBorder}
                onChange={(e) => update({ copyBorder: e.target.checked })}
              />
            </label>
            {setWithHeader && (
              <label title={statisticsCopyHint(zh, withHeader ?? true).title}>
                {copyHeaderLabel(zh)}
                <input
                  name="copyHeaders"
                  type="checkbox"
                  checked={withHeader ?? true}
                  onChange={(e) => setWithHeader(e.target.checked)}
                />
              </label>
            )}
            <div className="lot-settings-row">
              <span>{zh ? "实验" : "Experiment"}</span>
              <AuditLogButton/>
              <LotSettings zh={zh}/>
            </div>
            <h3><ListOrdered size={15}/>{zh ? "默认名称" : "Default names"}</h3>
            {prefixField("samplePrefix", zh ? "样本前缀" : "Sample prefix", zh ? "样本" : "Sample")}
            {prefixField("specimenPrefix", zh ? "标本前缀" : "Specimen prefix", zh ? "标本" : "Specimen")}
            {issue && <p role="alert">{zh
              ? "请输入有效名称前缀，最多 " + prefixLimits[issue] + " 个字符。请勿使用路径、特殊符号或公式。"
              : "Use a name prefix of up to " + prefixLimits[issue] + " characters without paths, reserved symbols or formulas."}</p>}
            {!(options && changeOptions) && <>
              <h3><ChartScatter size={15} />{zh ? "新图" : "New plots"}</h3>
              {parameter}
              {gateColor}
            </>}
            {onResetLayout && (
              <button className="layout-reset" onClick={onResetLayout}>
                {zh ? "恢复默认布局" : "Reset layout"}
              </button>
            )}
          </div>
        )}
        <footer>
          <span>
            {section === "shortcuts"
              ? zh
                ? "部分按键可能由浏览器占用"
                : "Some shortcuts are reserved by the browser"
              : plots
                ? <label className="format-default-scope">
                    {zh ? "更改应用到" : "Apply edits to"}
                    <select name="defaultScope" value={includeCustom ? "all" : "defaults"}
                      onChange={e => overwrite(e.target.value === "all")}>
                      <option value="defaults">{zh ? "默认格式的图与新图" : "Linked and new plots"}</option>
                      <option value="all">{zh ? "全部图（覆盖自定义）" : "All (replace custom styles)"}</option>
                    </select>
                  </label>
                : section === "report" ? (zh?"新报告默认值":"Defaults for new reports")
                : zh
                  ? "仅应用于此浏览器"
                  : "Applies to this browser"}
          </span>
          <button type="button" disabled={cannotFinish} onClick={finish}>
            {zh ? "完成" : "Done"}
          </button>
        </footer>
      </dialog>
    </>
  );
}
