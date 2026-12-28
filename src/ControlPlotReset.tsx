import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { Sample, Workspace } from "./types";
import type { ControlGateGroup, ControlGateProposal } from "./control-gate-types";
import { applyControlGates, proposeControlGates } from "./bridge";
import { useI18n } from "./i18n";
import { formatFieldValue, formatNumber } from "./display-number";
import { HistogramPreview, ScatterPreview } from "./ControlGateGenerator";
import { ordinaryPlotGroups, preferredPlotGroup, resetIssue, resetRequest } from "./control-plot-reset";
import "./styles/ControlPlotReset.css";

type Run = (action: () => Promise<Workspace>) => Promise<boolean>;
type Opening = { workspace: Workspace; sample: Sample; groups: ControlGateGroup[] };

export function useControlPlotReset(workspace: Workspace, busy: boolean, onRun: Run) {
  const [opening, setOpening] = useState<Opening>();
  useEffect(() => {
    if (opening && workspace !== opening.workspace) setOpening(undefined);
  }, [workspace, opening]);
  return {
    canOpen: (s: Sample) => !!ordinaryPlotGroups(s).length,
    open(sample: Sample) {
      const groups = ordinaryPlotGroups(sample);
      if (!busy && groups.length && workspace.samples.includes(sample))
        setOpening({ workspace, sample, groups });
    },
    dialog: opening?.workspace === workspace && (
      <ControlPlotReset {...opening} busy={busy} run={onRun} close={() => setOpening(undefined)} />
    ),
  };
}

function ControlPlotReset({
  sample,
  groups,
  busy,
  run,
  close,
}: Opening & { busy: boolean; run: Run; close: () => void }) {
  const { locale, t, diagnostic } = useI18n();
  const l = (en: string, cn: string) => (locale === "zh-CN" ? cn : en);
  const [group, selectGroup] = useState(() => preferredPlotGroup(sample, groups));
  const [proposal, setProposal] = useState<ControlGateProposal>();
  const [failure, fail] = useState("");
  const [applying, setApplying] = useState(false);
  const [attempt, retry] = useState(0);
  const pending = useRef(false);
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = box.current!;
    d.showModal();
    d.querySelector("select")?.focus();
    return () => d.close();
  }, []);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const result = await proposeControlGates(resetRequest(group));
        if (current) setProposal(result);
      } catch (error) {
        if (current) fail(String(error instanceof Error ? error.message : error));
      }
    }, 0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [group, attempt]);

  const locked = busy || applying;
  const issue = proposal && resetIssue(sample, group, proposal);
  const report = issue === "mismatch" ? undefined : proposal;
  const waiting = !proposal && !failure;
  const ready = !locked && !!report && !issue && !failure;
  const warnings = report
    ? [
        ...new Set(
          [...report.warnings, report.main.error, report.stain.error].filter((w): w is string => !!w),
        ),
      ]
    : [];
  const title = l("Reset plots", "重置图");
  const mode = (item: ControlGateGroup) =>
    item.input.source_parameter +
    " · " +
    t(item.input.mode === "height" ? "paired.height" : "paired.area") +
    " · " +
    t(item.manual_gate_ids.length ? "controlGates.manual" : "controlGates.automatic");

  const current = (id: string | null) => {
    const gate = sample.gates.find((g) => g.id === id);
    return formatNumber(gate?.available === false ? null : gate?.count, 0);
  };
  const bounds = (r: [number, number] | null) =>
    r?.map((v, i, pair) => formatFieldValue(String(v), String(pair[1 - i]))).join(" – ") ?? "—";
  async function apply() {
    if (!ready || pending.current) return;
    pending.current = true;
    setApplying(true);
    // Pass the exact reviewed group identity. The engine recomputes the fit,
    // commits the group and its dependent compensation, and records one edit.
    let message = "";
    try {
      const ok = await run(async () => {
        try {
          return await applyControlGates(resetRequest(group));
        } catch (e) {
          message = e instanceof Error ? e.message : String(e);
          throw e;
        }
      });
      if (ok) close();
      else fail(message || l("Preview again to retry.", "请重新预览后再试。"));
    } finally {
      pending.current = false;
      setApplying(false);
    }
  }

  return createPortal(
    <dialog
      ref={box}
      className="tree-command-dialog control-reset"
      aria-label={title}
      aria-busy={waiting || applying}
      onCancel={(e) => {
        e.preventDefault();
        if (!pending.current) close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void apply();
        }}
      >
        <header>
          <strong>
            {title} · {sample.name}
          </strong>
          <button type="button" disabled={applying} aria-label={l("Close", "关闭")} onClick={close}>
            <X size={14} />
          </button>
        </header>
        <div>
          <div className="control-reset-set">
            {groups.length > 1 ? (
              <select
                aria-label={t("controlGates.existing")}
                value={group.id}
                disabled={locked}
                onChange={(e) => {
                  const next = groups.find((g) => g.id === e.target.value);
                  if (!next || next === group) return;
                  setProposal(undefined);
                  fail("");
                  selectGroup(next);
                }}
              >
                {groups.map((item, i) => (
                  <option key={item.id} value={item.id}>
                    {i + 1} · {mode(item)}
                  </option>
                ))}
              </select>
            ) : (
              <strong>{mode(group)}</strong>
            )}
            <span>
              {group.plot_ids.length} {l("plots", "张图")} · {formatNumber(sample.events, 0)}{" "}
              {l("events", "个事件")}
            </span>
          </div>
          {waiting && <p role="status">{t("controlGates.previewing")}</p>}
          {report && (
            <>
              <div className="control-reset-preview">
                {report.scatter_channels && (
                  <ScatterPreview proposal={report} label={t("controlGates.scatter")} />
                )}
                <HistogramPreview proposal={report} label={t("controlGates.stain")} />
              </div>
              <table aria-label={t("controlGates.results")}>
                <thead>
                  <tr>
                    <th>{l("Gate", "门")}</th>
                    <th>{l("Current", "当前")}</th>
                    <th>{l("Preview", "预览")}</th>
                    <th>
                      {l("Preview range", "预览区间")} · {report.resolved_source}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.scatter_channels && (
                    <tr>
                      <th>Main</th>
                      <td>{current(group.main_gate_id)}</td>
                      <td>{formatNumber(report.parent_events, 0)}</td>
                      <td>{report.scatter_channels.join(" × ")}</td>
                    </tr>
                  )}
                  <tr>
                    <th>{l("Negative", "阴性")}</th>
                    <td>{current(group.negative_gate_id)}</td>
                    <td>{formatNumber(report.negative_events, 0)}</td>
                    <td>{bounds(report.stain.negative)}</td>
                  </tr>
                  <tr>
                    <th>{l("Positive", "阳性")}</th>
                    <td>{current(group.positive_gate_id)}</td>
                    <td>{formatNumber(report.positive_events, 0)}</td>
                    <td>{bounds(report.stain.positive)}</td>
                  </tr>
                </tbody>
              </table>
              {!issue && (
                <p>
                  {l(
                    "Reset this set only. Manual edits will be replaced and linked compensation recalculated.",
                    "仅重置本组图和门。会替换手动调整，并重算关联补偿。",
                  )}
                </p>
              )}
              {!issue && (!report.positive_events || !report.negative_events) && (
                <p role="alert">
                  {l(
                    "Empty population in preview. Review the compensation controls.",
                    "预览中有空群体，请核对补偿对照。",
                  )}
                </p>
              )}
              {warnings.length > 0 && (
                <details>
                  <summary>
                    {l("Fit notes", "拟合提示")} ({warnings.length})
                  </summary>
                  {warnings.map((w) => (
                    <p key={w}>{diagnostic(w)}</p>
                  ))}
                </details>
              )}
            </>
          )}
          {issue && (
            <p role="alert">
              {issue === "mismatch"
                ? l("Preview does not match this set.", "预览与当前门组不符。")
                : issue === "scatter"
                  ? l("Main could not be refitted. No plots changed.", "主群体无法重新拟合，未修改图。")
                  : l(
                      "The stain populations could not be refitted. No plots changed.",
                      "阴阳性群体无法重新拟合，未修改图。",
                    )}
            </p>
          )}
          {failure && <p role="alert">{diagnostic(failure)}</p>}
        </div>
        <footer>
          <button type="button" disabled={applying} onClick={close}>
            {l("Cancel", "取消")}
          </button>
          {(failure || issue === "mismatch") && (
            <button
              type="button"
              disabled={locked}
              onClick={() => {
                setProposal(undefined);
                fail("");
                retry((n) => n + 1);
              }}
            >
              {l("Retry", "重试")}
            </button>
          )}
          <button type="submit" disabled={!ready}>
            {applying ? t("controlGates.applying") : title}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  );
}
