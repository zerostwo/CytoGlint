import { useEffect, useRef, useState } from "react";
import type { Acquisition, Snapshot } from "./ncf-data";
import { readTube } from "./library";
import {
  exportTemplate,
  previewTemplate,
  importTemplate,
  applyWellGroup,
  wellGateCount,
  wellHasQc,
  type WellInput,
} from "./bridge";
import { WellDialog } from "./WellDialog";
import type {
  TemplateAction,
  TemplatePlan,
  TemplatePreview,
} from "./template-file";
import type { Workspace, Sample } from "./types";
import { gateTemplate, groupTargets, specimenGateAction } from "./group-gates";
import { distributionIssue, matchesDistribution } from "./sample-distribution";

export type GroupDrop = { source: Acquisition; group: string; chooseScope?: boolean };

export async function wellInput(
  plate: Snapshot,
  local: File | undefined,
  revisions: Map<string, string>,
  cancel: AbortController,
  tube: Acquisition,
): Promise<WellInput> {
  if (!plate.library)
    return {
      tube,
      file: local,
      packed:
        tube.id === "1"
          ? (document.querySelector("#ncf-embedded")?.textContent ?? undefined)
          : undefined,
    };
  const { key, compute } = plate.library;
  if (compute)
    return {
      compute: {
        key,
        sha: plate.sha,
        sd: tube.id,
        revision: revisions.get(tube.id),
      },
    };
  const bytes = await readTube(
    { id: key, size: plate.size },
    tube,
    {
      cancel,
      name: tube.name,
      axes: tube.channels.slice(0, 2),
      events: tube.events,
      state: { received: 0, size: 0 },
    },
    plate.sha,
  );
  return { tube, bytes };
}

export function WellGroupDialog({
  drop,
  plate,
  zh,
  local,
  revisions,
  close,
  run,
  done,
  refit,
}: {
  drop: GroupDrop;
  plate: Snapshot;
  zh: boolean;
  local?: File;
  revisions: Map<string, string>;
  close: () => void;
  run: (operation: () => Promise<Workspace | void>) => Promise<boolean>;
  done: (n: number) => void;
  refit: (ids: string[]) => void;
}) {
  const [progress, status] = useState("");
  const [error, fail] = useState("");
  const job = useRef<AbortController | null>(null);
  const { source, group, chooseScope } = drop;
  const [scope, scopeTo] = useState<string | undefined>(chooseScope ? undefined : group);
  const groupWells = scope === undefined
    ? plate.samples.filter(t => t.id !== source.id) : groupTargets(plate.samples, scope, source.id);
  const [confirmed, confirm] = useState(false);
  const [checked, select] = useState(
    () => new Set(chooseScope ? [] : groupWells.map((t) => t.id)),
  );
  function choose(ids: Set<string>) {
    select(ids);
    confirm(false);
    fail("");
  }
  const targets = groupWells.filter((t) => checked.has(t.id));
  const fixedBlocked = wellHasQc(source.id);
  const l = (en: string, cn: string) => (zh ? cn : en);
  async function apply() {
    if (job.current || (chooseScope && !confirmed) || fixedBlocked || !targets.length) return;
    const cancel = (job.current = new AbortController());
    const input = (tube: Acquisition) =>
      wellInput(plate, local, revisions, cancel, tube);
    fail("");
    status(l("Checking gates…", "正在核对门…"));
    let success = false;
    try {
      const ok = await run(async () => {
        try {
          const next = await applyWellGroup(
            source,
            targets,
            input,
            (well, i) => status(well + " · " + i + " / " + targets.length),
            cancel.signal,
            zh,
          );
          success = true;
          return next;
        } catch (e) {
          if (!cancel.signal.aborted)
            fail(e instanceof Error ? e.message : String(e));
        }
      });
      if (ok && success) {
        done(targets.length);
        close();
      } else if (cancel.signal.aborted) close();
      else if (!ok) fail(l("Workspace busy. Try again.", "工作区忙，请重试。"));
    } finally {
      job.current = null;
      status("");
    }
  }
  return (
    <WellDialog
      title={chooseScope ? l("Apply plots and gates to other wells", "将图和门应用到其他孔") : l("Apply gates to group", "将圈门应用到组")}
      zh={zh}
      label={chooseScope ? l("Check and apply", "核对并应用") : l("Apply to group", "应用到组")}
      apply={() => void apply()}
      busy={!!progress}
      disabled={fixedBlocked || !targets.length || (!!chooseScope && !confirmed)}
      cancel={close}
    >
      <strong>
        {source.well} · {source.displayName || source.name} → {scope === undefined
          ? l("This file", "当前文件") : scope || l("Ungrouped", "未分组")}
      </strong>
      {chooseScope && <div className="well-distribution">
        <select aria-label={l("Target scope", "目标范围")} disabled={!!progress}
          value={scope === undefined ? "" : "group:" + scope}
          onChange={e=>{scopeTo(e.target.value ? e.target.value.slice(6) : undefined);choose(new Set());}}>
          <option value="">{l("All groups in file", "文件内所有组")}</option>
          {[...new Set(plate.samples.map(t=>t.group))].map(name=>
            <option key={name} value={"group:"+name}>{name || l("Ungrouped", "未分组")}</option>)}
        </select>
        <button className="button" disabled={!!progress || !groupWells.length}
          onClick={()=>choose(new Set(groupWells.map(t=>t.id)))}>{l("All in scope", "范围内全选")}</button>
        <button className="button" disabled={!!progress || !checked.size} onClick={()=>choose(new Set())}>
          {l("Clear", "清空")}</button>
      </div>}
      <p>
        {wellGateCount(source)} {l(wellGateCount(source) === 1 ? "gate" : "gates", "个门")} · {targets.length}{" "}
        {l(targets.length === 1 ? "target well" : "target wells", "个目标孔")}
      </p>
      <ul>
        {groupWells.map((t) => (
          <li key={t.id}>
            <label>
              <input
                type="checkbox"
                disabled={!!progress}
                checked={checked.has(t.id)}
                onChange={() => {
                  const ids = new Set(checked);
                  if (ids.has(t.id)) ids.delete(t.id);
                  else ids.add(t.id);
                  choose(ids);
                }}
              />{" "}
              {t.well} · {t.displayName || t.name} · SD {t.id}
              {chooseScope && <> · {t.group || l("Ungrouped", "未分组")} · {l("Gates", "门")} {wellGateCount(t)}
                {checked.has(t.id) && " → " + wellGateCount(source)}</>}
            </label>
          </li>
        ))}
      </ul>
      <p>
        {fixedBlocked
          ? l(
              "QC belongs to the source well. Use individual refitting below.",
              "来源孔包含专属质控门，不能复制。请用下方逐孔拟合。",
            )
          : l(
              "Replace plots and gates in this tab only. Compensation and original events stay unchanged. Save each well before reloading.",
              "仅在本页替换目标孔的图和门，保留各孔补偿和原始事件。刷新前请逐孔保存。",
            )}
      </p>
      {chooseScope && !fixedBlocked && <>
        <p>{l("No NCF write, signature or audit transfer. Undo the last batch from Gate with no target open, edited or saved.",
          "不写回 NCF，不继承签名或审计记录。目标孔未编辑、未保存时，可返回来源孔从“门”菜单撤销最近一批。")}</p>
        <label><input type="checkbox" disabled={!!progress || !targets.length} checked={confirmed}
          onChange={e=>confirm(e.target.checked)}/>
          {l("Check channels and markers, then replace plots and gates on selected wells",
            "核对通道和标记后，替换已选孔的图和门")} ({targets.length})
        </label>
      </>}
      {(!chooseScope || fixedBlocked) && <><button
        className="button well-refit"
        disabled={!!progress || !targets.length}
        onClick={() => {
          close();
          refit(targets.map((t) => t.id));
        }}
      >
        {l("Refit CD45 per target…", "按各孔背景重新拟合 CD45…")}
      </button>
      <p>
        {l(
          "For tumor screens, recalculate QC and gates on each target. No template replacement.",
          "肿瘤免疫提取请用逐孔拟合，各孔独立质控，保留原门。",
        )}
      </p>
      </>}
      {progress && (
        <p role="status">
          {progress}{" "}
          <button onClick={() => job.current?.abort()}>
            {l("Stop", "停止")}
          </button>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </WellDialog>
  );
}

// Ordinary experiments already have an atomic multi-sample operation.
export function WorkspaceGroupDialog({
  action,
  samples,
  hierarchy,
  zh,
  run,
  close,
  busy,
  error,
}: {
  action: TemplateAction;
  samples: Sample[];
  hierarchy?: Workspace["experiment_hierarchy"];
  zh: boolean;
  run: (f: () => Promise<Workspace>) => Promise<boolean>;
  close?: () => void;
  busy: boolean;
  error: string;
}) {
  const [replace, choose] = useState(false);
  const [problem, fail] = useState("");
  const [review, show] = useState<{
    plan: TemplatePlan;
    preview: TemplatePreview;
  }>();
  const initial = useRef(samples);
  const byId = new Map(samples.map(s => [s.id, s]));
  const source = byId.get(action.source);
  const counts = new Map<string,number>();
  for (const sample of samples) counts.set(sample.name,(counts.get(sample.name) ?? 0) + 1);
  const label = (s:Sample) => counts.get(s.name)! > 1
    ? [s.name,s.location?.well,s.id].filter(Boolean).join(" · ") : s.name;
  const ids = action.targets ?? [];
  const specimen = action.specimenId !== undefined;
  const current = specimen && source && specimenGateAction(hierarchy,samples,source,action.specimenId);
  const stale =
    (specimen && (!current || current.group !== action.group || current.targets.length !== ids.length ||
      current.targets.some((id,i)=>id!==ids[i]))) ||
    initial.current !== samples ||
    !source ||
    !ids.length ||
    ids.includes(action.source);
  const l = (en: string, cn: string) => (zh ? cn : en);
  useEffect(() => {
    if (stale) return;
    let valid = true;
    fail("");
    show(undefined);
    void (async () => {
      const template = gateTemplate(await exportTemplate(action.source), zh);
      if (!valid) return;
      const plan: TemplatePlan = {
        template,
        targets: action.targets!,
        mode: replace ? "replace" : "append",
      };
      if (specimen) for (const id of ids) {
        const target = byId.get(id)!;
        const issue = distributionIssue(template, target, zh);
        if (issue) throw Error(label(target)+" · "+issue);
      }
      const preview = await previewTemplate(plan);
      if (!source || !matchesDistribution(plan, preview, source, byId))
        throw Error(zh ? "门或标记不匹配" : "Gate or marker mismatch");
      if (valid) show({ plan, preview });
    })().catch((e) => {
      if (valid) fail(String(e));
    });
    return () => {
      valid = false;
    };
  }, [action, replace, stale, zh]);
  return (
    <WellDialog
      title={specimen ? l("Apply gates to specimen", "将圈门应用到标本") : l("Apply gates to group", "将圈门应用到组")}
      zh={zh}
      busy={busy}
      cancel={() => close?.()}
      label={specimen ? l("Apply to specimen", "应用到标本") : l("Apply to group", "应用到组")}
      disabled={stale || !review || !!problem}
      apply={() => {
        if (review && !stale)
          void run(() => importTemplate(review.plan)).then((ok) => {
            if (ok) close?.();
          });
      }}
    >
      <strong>
        {source && label(source)} → {action.group} · {ids.length} {l(ids.length===1 ? "sample" : "samples", "个样本")}
      </strong>
      <p>
        {l(
          "Transfer plots and gates only. Each sample keeps its events, compensation and post gain.",
          "只套用图和门，保留各样本的事件、补偿和后增益。",
        )}
        {specimen && l(" Undo one target at a time.", "可按目标样本逐个撤销。")}
      </p>
      <label>
        <input
          type="checkbox"
          checked={replace}
          disabled={busy}
          onChange={(e) => {
            show(undefined);
            choose(e.target.checked);
          }}
        />
        {l(
          "Replace existing plots and gates instead of appending",
          "替换已有图和门（默认追加）",
        )}
      </label>
      {review && (
        <ul>
          {review.preview.targets.map((t) => (
            <li key={t.sample_id}>
              {byId.has(t.sample_id) && label(byId.get(t.sample_id)!)} ·{" "}
              {l("Gates", "门")} {t.gates_before} → {t.gates_after}
            </li>
          ))}
        </ul>
      )}
      {action.sampleTemplate && (
        <button
          className="secondary"
          disabled={busy || stale || (!problem && !review)}
          onClick={() => {
            close?.();
            action.sampleTemplate?.();
          }}
        >
          {l("Use full sample template…", "改用完整样本模板…")}
        </button>
      )}
      {stale || problem || error ? (
        <p role="alert">
          {stale
            ? l("Workspace changed. Drag again.", "工作区已变化，请重新拖入。")
            : problem || error}
        </p>
      ) : (
        !review && <p role="status">{l("Checking…", "核对中…")}</p>
      )}
    </WellDialog>
  );
}
