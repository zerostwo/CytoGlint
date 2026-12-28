import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ClipboardPaste, X, ArrowRight, ChevronRight } from "lucide-react";
import { useI18n } from "./i18n";
import { formatFieldValue } from "./display-number";
import {
  applyPlateTemplates,
  previewPlateTemplates,
  applySpecimenTemplates,
  previewSpecimenTemplates,
} from "./bridge";
import { copyPlateTemplates } from "./plate-template-api";
import type { PlannedWell, PlatePlans } from "./plate-plans";
import type { SpecimenPlan } from "./specimen-template";
import {
  platePayload,
  checkedPlateRows,
  plannedReplacement,
  importedPlatePlan,
  importedPlateRows,
  type PlatePlan,
  type PlateRow,
  type PlateSource,
} from "./plate-preview";
import { verifyPlateSources, type PlateMapping } from "./plate-template";
import type { PlateRun } from "./PlateWorkList";
import { mergeDestinations } from "./merge-target";
import { plateTemplateOwner } from "./plate-template-owner";
import type { Workspace } from "./types";
import "./styles/PlateTemplateDialog.css";

type Props = {
  portal?: Element | null;
  workspace: Workspace;
  sources: PlateSource[];
  sourceWells: PlateMapping[];
  targets: PlateMapping[];
  plans?: PlatePlans;
  labels?: ReadonlyMap<string,string>;
  numbers: ReadonlyMap<string,string>;
  onReplaced: (next: PlannedWell[]) => void;
  busy: boolean;
  run: PlateRun;
  close: () => void;
};

const errors: Record<string, string> = {
  "Plate selection changed": "孔位或样本有变化，请重新选择。",
  "Plate preview does not match the selection": "预览与所选样本不一致，请重新粘贴。",
  "Select distinct source and target samples": "来源与目标不能重复。",
  "Plate templates require ordinary samples": "请选择普通样本。",
  "Select target samples in one specimen": "所有目标管须属于同一标本。",
  "Source analysis changed. Copy the templates again.": "来源分析已更改，请重新复制模板。",
  "Invalid plate template": "孔位模板无效。",
  "Unknown plate sample": "找不到所选样本。",
  "Cannot change analyses with live controls or spectrum plots": "包含关联对照或光谱图，无法替换分析。",
  "Cannot replace analyses with sample-specific quality gates": "含样本专属质控门，无法替换分析。",
};
const gain = (value: number, other?: number) => formatFieldValue(String(value), other == null ? undefined : String(other), 4);
export default function PlateTemplateDialog(props: Props) {
  const { locale, diagnostic } = useI18n(),
    zh = locale === "zh-CN";
  const l = (en: string, cn: string) => (zh ? cn : en);
  const { workspace, sources, sourceWells, targets, plans } = useRef(props).current;
  const pendingTargets = !!targets[0]?.planned;
  const pendingSources = sourceWells.some((w) => w.planned);
  const { busy, run, close } = props;
  const dialog = useRef<HTMLDialogElement>(null),
    committing = useRef(false);
  const [ready, show] = useState<{
    plan: PlatePlan;
    rows: PlateRow[];
    next?: PlannedWell[];
    imported?: SpecimenPlan;
  }>();
  const [failure, fail] = useState("");
  const [details, inspect] = useState<number>();
  const [ownerLabel] = useState(() => plateTemplateOwner(mergeDestinations(workspace), props.numbers));
  const [accepted, accept] = useState(false);
  const byId = new Map(workspace.samples.map((s) => [s.id, s]));
  const stale =
    props.workspace !== workspace ||
    ((pendingTargets || pendingSources) &&
      (props.plans?.rows !== plans?.rows || props.plans?.other !== plans?.other));
  const locked = busy || stale || !!failure;
  const asError = (err: unknown) => (err instanceof Error ? err.message : String(err));
  function issue(raw: string) {
    const match = /^(s\d+): (.+)$/.exec(raw);
    const text = match?.[2] ?? raw;
    const row = match && byId.get(match[1]);
    const prefix = row ? (row.location?.well || row.name) + " · " : "";
    return prefix + (zh ? (errors[text] ?? diagnostic(text)) : text);
  }
  useLayoutEffect(() => {
    const ref = dialog.current!;
    ref.showModal();
    return () => ref.close();
  }, []);
  useEffect(() => {
    let current = true;
    async function prepare() {
      const plan = platePayload(workspace, sources, sourceWells, targets, plans);
      if (pendingTargets || pendingSources) {
        // The native plate endpoint checks the copied analysis itself.
        // Recheck loaded sources for the two portable template paths too.
        await verifyPlateSources(sourceWells, sources, copyPlateTemplates);
        if (!current) return;
        if (pendingTargets) {
          if (!plans) throw Error("Plate selection changed");
          const result = plannedReplacement(plans, plan, targets);
          plans.validate?.(result.next);
          show({ plan, ...result });
        } else {
          const imported = importedPlatePlan(plan);
          const data = await previewSpecimenTemplates(imported);
          const rows = importedPlateRows(workspace, plan, data);
          if (current) show({ plan, rows, imported });
        }
      } else {
        const data = await previewPlateTemplates(plan);
        const rows = checkedPlateRows(workspace, plan, data);
        if (current) show({ plan, rows });
      }
    }
    void prepare().catch((e) => {
      if (current) fail(asError(e));
    });
    return () => {
      current = false;
    };
  }, [workspace, sources, sourceWells, targets, plans, pendingTargets, pendingSources]);
  function cancel() {
    if (!busy && !committing.current) close();
  }
  async function apply() {
    if (!ready || !accepted || locked || committing.current) return;
    committing.current = true;
    let message = "";
    try {
      if (ready.next) {
        try {
          if (!props.plans) throw Error("Plate selection changed");
          props.plans.validate?.(ready.next);
          props.plans.replace(ready.next);
          props.onReplaced(ready.next);
          close();
        } catch (e) {
          fail(asError(e));
        }
        return;
      }
      const ok = await run(async () => {
        try {
          if (ready.imported) return await applySpecimenTemplates(ready.imported);
          return await applyPlateTemplates(ready.plan);
        } catch (e) {
          message = asError(e);
          throw e;
        }
      });
      if (ok) close();
      else fail(message || l("Could not apply templates.", "无法套用模板。"));
    } finally {
      committing.current = false;
    }
  }
  const rows = ready?.rows;
  const changes = rows?.some((r) => r.gain_changes?.length || r.planned_gains?.length);
  const channels = rows?.some((r) => r.planned_channels?.length);
  const labels = rows?.some((r) => r.label_mismatches.length);
  const hasMultiplePlates = sourceWells[0]?.plate !== targets[0]?.plate;
  const caption = (plate: string) => props.labels?.get(plate) ?? plate;
  function well(w: PlateMapping) {
    const sample = byId.get(w.sample_id);
    const name = w.planned?.name || sample?.display_name || sample?.name || w.sample_id;
    const badge = w.planned ? l("Planned", "预排") : w.sample_id;
    const scope = ownerLabel(w.sample_id, w.planned);
    return (
      <span className="pt-sample" title={[caption(w.plate), w.well, name, badge, scope].filter(Boolean).join(" · ")}>
        <b>{w.well}</b>
        <span>{name}</span>
        <small>{badge}</small>
        {scope && <small className="pt-owner">{scope}</small>}
      </span>
    );
  }
  function compare(index: number) {
    const source = sourceWells[index % sources.length], target = targets[index];
    const prior = target.planned ? target.planned.template : byId.get(target.sample_id);
    const incoming = sources[index % sources.length].template;
    const list = (items?: { name: string }[]) => items?.map(s => s.name).join(" · ") || "—";
    return (
      <div id="pt-details" className="pt-details" role="region" aria-live="polite"
        aria-label={l("Analysis preview", "分析预览") + " · " + target.well}>
        <strong>{target.well}</strong>
        <b>{l("Current", "当前")}</b>
        <b>{l("Template", "模板")} · {source.well}</b>
        <b>{l("Plots", "图")}</b>
        <span>{list(prior?.plots)}</span>
        <span>{list(incoming.plots)}</span>
        <b>{l("Gates", "门")}</b>
        <span>{list(prior?.gates)}</span>
        <span>{list(incoming.gates)}</span>
      </div>
    );
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="ff-preferences plate-template-dialog"
      aria-labelledby="pt-title"
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (!e.nativeEvent.isComposing && !e.repeat && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          void apply();
        }
      }}
    >
      <header>
        <strong id="pt-title">
          <ClipboardPaste size={14} />
          {l("Paste analysis templates", "粘贴分析模板")}
        </strong>
        <span>
          {sources.length} {l(sources.length === 1 ? "template" : "templates", "份模板")} → {targets.length} {l(targets.length === 1 ? "well" : "wells", "个孔")}
        </span>
        <button onClick={cancel} disabled={busy} aria-label={l("Close", "关闭")}>
          <X size={14} />
        </button>
      </header>
      <div className="pt-info">
        <b>
          {hasMultiplePlates ? caption(sourceWells[0].plate) + " → " : ""}
          {targets[0] && caption(targets[0].plate)}
        </b>
        <span>
          {pendingTargets
            ? l(
                "Only planned analyses change. Check channels on import.",
                "仅更新预排分析，导入时核对通道。",
              )
            : l("Events, compensation and notes stay on each sample.", "各管的事件、补偿和备注保持不变。")}
        </span>
      </div>
      {rows && (
        <div className="pt-scroll">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>{l("Source", "来源")}</th>
                <th aria-hidden="true"></th>
                <th>{l("Target", "目标")}</th>
                <th>{l("Plots", "图")}</th>
                <th>{l("Gates", "门")}</th>
                {changes && <th>{l("Post gain", "后增益")}</th>}
                {channels && <th>{l("Template channels", "模板通道")}</th>}
                {labels && <th>{l("Marker differences", "标记差异")}</th>}
              </tr>
            </thead>
            <tbody className="pt-rows">
              {rows.map((r, i) => (
                <tr
                  key={r.sample_id}
                  data-sample-id={r.sample_id}
                  data-source-id={r.source_id}
                  className={
                    i > 0 && sources.length > 1 && i % sources.length === 0 ? "pt-cycle" : undefined
                  }
                >
                  <td>
                    <button className="pt-inspect" disabled={locked}
                      aria-expanded={details === i} aria-controls={details === i ? "pt-details" : undefined}
                      title={l("Preview plots and gates", "预览图和门") + " · " + targets[i].well}
                      aria-label={l("Preview plots and gates", "预览图和门") + " · " + targets[i].well}
                      onClick={() => inspect(details === i ? undefined : i)}>
                      <ChevronRight size={12} />{i + 1}
                    </button>
                  </td>
                  <td>{well(sourceWells[i % sources.length])}</td>
                  <td>
                    <ArrowRight size={12} />
                  </td>
                  <td>{well(targets[i])}</td>
                  <td>
                    {r.plots_before} → {r.plots_after}
                  </td>
                  <td>
                    {r.gates_before} → {r.gates_after}
                  </td>
                  {changes && (
                    <td className={r.gain_changes?.length || r.planned_gains?.length ? "pt-warn" : ""}>
                      {(r.planned_gains ?? r.gain_changes ?? []).map(({ channel, before, after }) => (
                        <div key={channel} title={channel + " · " + (before ?? "—") + " → " + (after ?? "—")}>
                          {channel} {before == null ? "—" : "×" + gain(before, after)} → {after == null ? l("Remove", "移除") : "×" + gain(after, before)}
                        </div>
                      ))}
                      {!r.planned_gains?.length && !r.gain_changes?.length && "—"}
                    </td>
                  )}
                  {channels && (
                    <td className={r.planned_channels?.length ? "pt-warn" : ""}>
                      {r.planned_channels?.length ? r.planned_channels.map(v =>
                        <div key={v.channel}>{v.added ? "+ " : "− "}{v.channel}</div>) : "—"}
                    </td>
                  )}
                  {labels && (
                    <td className={r.label_mismatches.length ? "pt-warn" : ""}>
                      {r.label_mismatches.length
                        ? r.label_mismatches.map((v) => (
                            <div key={v.channel}>
                              {v.channel} · {v.source_label || "—"} ≠ {v.target_label || "—"}
                            </div>
                          ))
                        : "—"}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows && details !== undefined && !stale && compare(details)}
      {failure || stale ? (
        <div role="alert">{issue(stale ? "Plate selection changed" : failure)}</div>
      ) : !rows ? (
        <div role="status">{l("Checking templates…", "核对模板…")}</div>
      ) : (
        <label className="pt-confirm">
          <input
            type="checkbox"
            checked={accepted}
            disabled={locked}
            onChange={(e) => accept(e.target.checked)}
          />
          <span>{[
            l("Replace plots and gates on all targets.", "替换全部目标样本的图和门。"),
            changes && (pendingTargets
              ? l("Update planned gains as shown.", "按上表更新预排后增益。")
              : l("Apply the listed gains to the entire sample.", "所列后增益将作用于整管。")),
            (labels || channels) && l("I checked the differences.", "已核对差异。"),
          ].filter(Boolean).join(zh ? "" : " ")}</span>
        </label>
      )}
      <footer>
        <small>
          {pendingTargets
            ? l("Undo in Plate Manager", "可在孔板管理中撤销")
            : l("Undo per sample", "可按样本撤销")}
        </small>
        <button className="pt-cancel" disabled={busy} onClick={cancel}>
          {l("Cancel", "取消")}
        </button>
        <button className="pt-apply" disabled={!ready || !accepted || locked} onClick={() => void apply()}>
          {l("Apply templates", "套用模板")}
        </button>
      </footer>
    </dialog>,
    props.portal ?? document.body,
  );
}
