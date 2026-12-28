import { useState } from "react";
import { CheckCheck, CopyCheck, History, RotateCcw, Save, X } from "lucide-react";
import type { Sample, Workspace } from "./types";
import type { ScopeOptions } from "./scope-layout";
import { defaultReportPlotOptions, type ReportPlotOptions } from "./report-plot-options";
import type { AuditColumn } from "./file-audit";
import { AuditColumns } from "./AuditTable";
import { FileTableControls } from "./FileReportTable";
import type { Registry } from "./ReportTables";
import ReportSelection from "./ReportSelection";
import "./styles/ReportOptions.css";

type Props = {
  kind: "file" | "specimen" | "sample";
  manual: boolean;
  zh: boolean;
  fileTables?: Registry;
  auditDefaults?: AuditColumn[];
  value: ScopeOptions;
  change: (value: ScopeOptions) => void;
} & ({
  w: Workspace;
  samples: Sample[];
  onSaveDefault: () => void;
  onRestoreDefault: () => void;
  onFactory?: () => void;
  onApplyAll: () => void;
} | {
  w?: undefined;
  samples?: never;
  onSaveDefault?: never;
  onRestoreDefault?: never;
  onFactory?: never;
  onApplyAll?: never;
});

const pages = [
  ["layout", "Auto layout", "自动排版"],
  ["appearance", "Plot options", "图设置"],
  ["selection", "Plots & statistics", "图与统计"],
] as const;
type Page = (typeof pages)[number][0];

export default function ReportOptions({
  w,
  samples,
  kind,
  manual,
  zh,
  value,
  fileTables,
  auditDefaults,
  change,
  onSaveDefault,
  onRestoreDefault,
  onFactory,
  onApplyAll,
}: Props) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const [columns, chooseColumns]=useState(false);
  const [page, setPage] = useState<Page>("layout");
  // Never activate an automatic setting just because a manual editor opened.
  const active = manual ? "appearance" : page;
  const manualHint =
    kind === "sample"
      ? l("Choose Auto to change layout and content.", "切换为自动模式后，可设置版式和内容。")
      : l(
          "Switch to Auto on the toolbar for layout and content options.",
          "在工具栏切换为自动模式后，可设置排版和内容。",
        );
  const switches = [
    ["landscape", "Landscape", "横向"],
    [
      "pageBreak",
      kind === "file" ? "Break by specimen" : "Break by sample",
      kind === "file" ? "按标本分页" : "按样本分页",
    ],
    ["plots", "Plots", "图"],
    ["stats", "Plot statistics", "图统计"],
    ["gates", "Gate statistics", "门统计"],
    ["flatGates", "Flat gate list", "平铺门列表"],
    ["matrix", "Sample compensation", "样本补偿"],
    ["autoMatrix", "Auto compensation", "自动补偿"],
    ["gains", "Detector gains", "检测器增益"],
    ["runInfo", "Run, instrument & software", "采集时间、仪器与软件"],
    ["acquisition", value.runInfo ? "File & operator" : "Acquisition", value.runInfo ? "文件与操作员" : "采集信息"],
    ["templateInfo", "Experiment template", "实验模板"],
    ["signatureInfo", "Signature information", "签名信息"],
    ["plateInfo", "Plate information", "孔板信息"],
  ] as const;
  // Legacy specimen and file captions already identify the owning sample.
  const appearance = value.appearance ?? { ...defaultReportPlotOptions, sample: kind !== "sample" };
  const toggle = (key: keyof ReportPlotOptions, en: string, cn: string, disabled = false) => (
    <label>
      <input
        type="checkbox"
        data-option={key}
        disabled={disabled}
        checked={appearance[key]}
        onChange={(e) => change({ ...value, appearance: { ...appearance, [key]: e.target.checked } })}
      />
      {l(en, cn)}
    </label>
  );
  const setAll = (checked: boolean) => {
    const next = { ...appearance };
    for (const key of Object.keys(defaultReportPlotOptions) as (keyof ReportPlotOptions)[])
      next[key] = checked;
    change({ ...value, appearance: next });
  };
  const restoreSource = () => {
    const { appearance: _, ...rest } = value;
    change(rest);
  };

  return (
    <section
      className="report-options report-actions"
      data-kind={kind}
      aria-label={l("Report options", "报告选项")}
    >
      <div className="ro-toolbar">
        <div className="ro-pages" role="group" aria-label={l("Option groups", "选项分组")}>
          {pages.map(([id, en, cn]) => {
            const disabled = manual && id !== "appearance";
            return (
              <button
                key={id}
                type="button"
                data-options-tab={id}
                aria-pressed={active === id}
                title={disabled ? manualHint : undefined}
                disabled={disabled}
                onClick={() => setPage(id)}
              >
                {l(en, cn)}
              </button>
            );
          })}
        </div>
        {w && <div className="ro-defaults">
          <button
            type="button"
            className="ro-save-default"
            onClick={onSaveDefault}
            title={l("Use for new reports", "新报告使用这些设置")}
            aria-label={l("Set as default", "设为默认")}
          >
            <Save size={14} aria-hidden />
            <span>{l("Set as default", "设为默认")}</span>
          </button>
          <button
            type="button"
            className="ro-restore-default"
            onClick={onRestoreDefault}
            title={l("Restore default", "恢复默认")}
            aria-label={l("Restore default", "恢复默认")}
          >
            <RotateCcw size={14} aria-hidden />
            <span>{l("Restore default", "恢复默认")}</span>
          </button>
          {onFactory && (
            <button
              type="button"
              className="ro-factory"
              onClick={onFactory}
              title={l(
                "Clear saved defaults and restore factory settings",
                "清除已保存的默认选项并恢复出厂设置",
              )}
              aria-label={l("Factory defaults", "恢复出厂设置")}
            >
              <History size={14} aria-hidden />
              <span>{l("Factory defaults", "恢复出厂设置")}</span>
            </button>
          )}
          {!auditDefaults && <button
            type="button"
            className="ro-apply-all"
            onClick={onApplyAll}
            title={l("Apply to all reports in this experiment", "应用到本实验的所有报告")}
            aria-label={l("Apply to all", "应用到全部")}
          >
            <CopyCheck size={14} aria-hidden />
            <span>{l("Apply to all", "应用到全部")}</span>
          </button>}
        </div>}
      </div>
      {active === "layout" && (
        <section className="sr-rules report-actions" aria-label={l("Auto layout", "自动排版")}>
          {switches.map(([key, en, cn]) =>
            (key === "pageBreak" && kind === "sample") || (key === "autoMatrix" && kind !== "file") ? null : (
              <label key={key}>
                <input
                  type="checkbox"
                  data-option={key}
                  checked={!!value[key]}
                  disabled={(key === "stats" && !value.plots) || (key === "flatGates" && !value.gates)}
                  onChange={(e) => change({ ...value, [key]: e.target.checked })}
                />
                {l(en, cn)}
              </label>
            ),
          )}
          <label>
            {l("Columns", "列数")}
            <select
              value={value.perRow}
              data-option="perRow"
              disabled={!value.plots}
              onChange={(e) => change({ ...value, perRow: Number(e.target.value) })}
            >
              {[1, 2, 3, 4].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          {kind==="file" && (auditDefaults || value.audit) && (<div className="ro-audit">
            <label>
              <input type="checkbox" data-option="audit" checked={!!value.audit}
                disabled={!value.audit && !auditDefaults?.length}
                onChange={event=>{
                  const next={...value};
                  if(event.target.checked && auditDefaults?.length) next.audit=[...auditDefaults];
                  else delete next.audit;
                  change(next);
                }}/>
              {l("File audit trail","文件审计轨迹")}
            </label>
            <button className="ro-audit-columns" type="button" disabled={!value.audit || !auditDefaults?.length}
              onClick={()=>chooseColumns(true)}>{l("Filter columns…","筛选列…")}</button>
            {columns && value.audit && <AuditColumns value={value.audit} close={()=>chooseColumns(false)}
              onChange={audit=>{chooseColumns(false);change({...value,audit})}}/>}
          </div>)}
          {kind==="file" && (fileTables || !w) && (
            <FileTableControls {...(fileTables ? {registry:fileTables} : {zh})} value={value.statTable}
              change={statTable=>{
                const next={...value};
                if (statTable) next.statTable=statTable;
                else delete next.statTable;
                change(next);
              }}/>
          )}
          <section>
            {(["header", "footer"] as const).map((k) => (
              <label key={k}>
                {k === "header" ? l("Header", "页眉") : l("Footer", "页脚")}
                <input
                  value={value[k]}
                  data-option={k}
                  maxLength={300}
                  onChange={(e) => change({ ...value, [k]: e.target.value })}
                />
              </label>
            ))}
          </section>
        </section>
      )}
      {active === "appearance" && (
        <div className="ro-appearance">
          <div className="ro-fields" role="group" aria-label={l("Gate label", "门标签")}>
            <b>{l("Gate label", "门标签")}</b>
            {toggle("gateName", "Gate name", "门名")}
            {toggle("gatePercent", "Population %", "群体百分比")}
            <div className="ro-bulk">
              <button
                type="button"
                className="ro-source"
                aria-pressed={!value.appearance}
                onClick={restoreSource}
              >
                {l("Match source", "沿用原图")}
              </button>
              <button type="button" className="ro-all" onClick={() => setAll(true)}>
                <CheckCheck size={14} aria-hidden />
                {l("Select all", "全选")}
              </button>
              <button type="button" className="ro-none" onClick={() => setAll(false)}>
                <X size={14} aria-hidden />
                {l("Clear all", "全不选")}
              </button>
            </div>
          </div>
          <div className="ro-fields" role="group" aria-label={l("Plot title", "图标题")}>
            <b>{l("Plot title", "图标题")}</b>
            {toggle("title", "Show plot title", "显示图标题")}
            {toggle("sample", "Sample name", "样本名", !appearance.title)}
            {toggle("specimen", "Specimen name", "标本名", !appearance.title)}
            {toggle("gating", "Gating name", "门名称", !appearance.title)}
            {toggle("hierarchy", "Gating hierarchy", "门层级", !appearance.title)}
          </div>
          {manual && <small className="ro-manual-hint">{manualHint}</small>}
        </div>
      )}
      {active === "selection" && (
        <div className="ro-selection">
          <ReportSelection
            w={w}
            samples={samples ?? []}
            sampleOnly={kind === "sample"}
            zh={zh}
            value={value.selection}
            onChange={(selection) => {
              const { selection: _, ...rest } = value;
              change(selection ? { ...rest, selection } : rest);
            }}
          />
        </div>
      )}
    </section>
  );
}
