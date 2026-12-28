import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, Download, GitMerge, ListTree, RotateCw, X } from "lucide-react";
import { useI18n } from "./i18n";
import { appendMergedFcs, exportEventSelection, importOrganized, sampleDetails } from "./bridge";
import { bindSubjects } from "./sample-details";
import { formatNumber } from "./display-number";
import { mergeFcs, mergeSources, type CheckedMergePlan } from "./fcs-merge";
import {
  initialMergeTarget,
  mergeDestinations,
  mergedName,
  mergePlacement,
  mergeSourceError,
  nextMergedName,
} from "./merge-target";
import { planWorkspaceMerge } from "./workspace-merge";
import { mergeSeconds } from "./MergeSeconds";
import MergeDestination from "./MergeDestination";
import type { Workspace } from "./types";
import "./styles/MergeWorkspace.css";

// Only ordinary browser workspaces are indexed. Keep sample IDs, not a copy
// of their keyword tables. Editing a gate never restarts the lookup.
export function useMergedIds(workspace: Workspace | null | undefined, session: object) {
  const [index, publish] = useState<{
    session: object;
    key: string;
    ids: Set<string>;
  }>();
  const key = workspace?.samples.length
    ? JSON.stringify(workspace.samples.map((s) => [s.id, s.sourceName ?? s.name, s.events]))
    : "";
  useEffect(() => {
    if (!workspace || !key) return;
    let active = true;
    const ids = workspace.samples.map((s) => s.id);
    async function read() {
      const found = new Set<string>();
      for (let i = 0; i < ids.length; i += 16) {
        if (!active) return;
        const batch = ids.slice(i, i + 16);
        const result = await sampleDetails(batch);
        if (!active) return;
        for (const { sample, record } of bindSubjects(workspace!, batch, result))
          if (record.merge_sources?.length) found.add(sample.id);
      }
      if (active) publish({ session, key, ids: found });
    }
    const handle = window.setTimeout(() => {
      void read().catch(() => {
        if (active) publish(undefined);
      });
    }, 0);
    return () => {
      active = false;
      clearTimeout(handle);
    };
  }, [session, key]);
  return index?.session === session && index.key === key ? index.ids : undefined;
}

type Props = {
  workspace: Workspace;
  ids: string[];
  close: () => void;
  run: (action: () => Promise<Workspace>) => Promise<boolean>;
  busy: boolean;
};
type Preparation = {
  key: string;
  plan?: CheckedMergePlan;
  error?: string;
  progress?: number;
};
type Result = Awaited<ReturnType<typeof mergeFcs>>;

const count = (n: number) => formatNumber(n, 0);
function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export default function MergeWorkspace({ workspace, ids, run, busy, close }: Props) {
  const { locale, diagnostic } = useI18n();
  const l = useCallback((en: string, cn: string) => (locale === "zh-CN" ? cn : en), [locale]);
  const [source] = useState(workspace);
  const [name, rename] = useState(() => nextMergedName(source.samples, l));
  const [target, change] = useState(() => initialMergeTarget(source, ids, l));
  const [checked, select] = useState(() => new Set(ids));
  const [attempt, retry] = useState(0);
  const [preparation, report] = useState<Preparation>();
  const [failure, fail] = useState("");
  const [result, finish] = useState<Result>();
  const [details, showDetails] = useState(false);
  const [progress, tick] = useState<number>();
  const dialog = useRef<HTMLDialogElement>(null),
    all = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null),
    committing = useRef(false);
  const members = useMemo(() => {
    const byId = new Map(source.samples.map((s) => [s.id, s]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }, [source, ids]);
  const selection = useMemo(() => ids.filter((id) => checked.has(id)), [ids, checked]);
  const key = JSON.stringify([selection, attempt]);
  const active = preparation?.key === key ? preparation : undefined;
  const plan = active?.plan;
  const inputs = result?.info.inputs ?? (plan ? mergeSources(plan) : []);
  const parts = new Map(plan?.parts.map((p, i) => [p.sampleId, { part: inputs[i], order: i + 1, span: plan.timeline[i], step: p.step }]));
  const rows = plan
    ? [...members].sort(
        (a, b) => (parts.get(a.id)?.order ?? Infinity) - (parts.get(b.id)?.order ?? Infinity),
      )
    : members;
  const specimenNames = useMemo(() => {
    const paths = new Map<string, string>();
    for (const { node, path } of mergeDestinations(source).specimens)
      for (const id of node.sample_ids) paths.set(id, path);
    return paths;
  }, [source]);
  const complete = !!result;
  const stale = !complete && workspace !== source;
  const locked = busy || progress != null || complete || stale;
  const sourceProblem = mergeSourceError(source, selection, l);
  const filename = mergedName(name, source.samples, l);
  const targetProblem = mergePlacement(source, target, l).error;
  const waiting = !sourceProblem && !plan && !active?.error && !complete && !stale;
  const error = stale
    ? l("Workspace changed. Reopen Merge.", "工作区已变化，请重新打开合并窗口。")
    : failure || sourceProblem || active?.error || filename.error || targetProblem;
  const canRun = !!plan && !locked && !error;
  const title = l("Merge as new sample", "合并为新样本");
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      pending.current?.abort();
      node.close();
    };
  }, []);
  useLayoutEffect(() => {
    if (all.current) all.current.indeterminate = checked.size > 0 && checked.size < ids.length;
  }, [checked, ids]);
  useEffect(() => {
    if (sourceProblem || stale || complete) return;
    const check = new AbortController();
    const timer = window.setTimeout(() => {
      planWorkspaceMerge(source, selection, l, {
        details: sampleDetails,
        read: exportEventSelection,
        signal: check.signal,
        progress: (index) => {
          if (!check.signal.aborted) report({ key, progress: index });
        },
      })
        .then((plan) => {
          if (check.signal.aborted) return;
          const found = new Set(plan.parts.map((p) => p.sampleId));
          if (
            found.size !== selection.length ||
            plan.parts.length !== selection.length ||
            selection.some((id) => !found.has(id))
          )
            throw Error(l("Incomplete source list.", "合并来源不完整。"));
          report({ key, plan });
        })
        .catch((e) => {
          if (!check.signal.aborted) report({ key, error: e instanceof Error ? e.message : String(e) });
        });
    }, 100);
    return () => {
      check.abort();
      clearTimeout(timer);
    };
  }, [source, selection, sourceProblem, key, l, stale, complete]);
  useLayoutEffect(() => {
    if (stale && !committing.current) pending.current?.abort();
  }, [stale]);
  const cancel = () => {
    if (committing.current) return;
    pending.current?.abort();
    close();
  };
  function update(next: Set<string>) {
    if (locked) return;
    fail("");
    report(undefined);
    select(next);
  }
  function toggle(id: string) {
    const next = new Set(checked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    update(next);
  }
  async function submit() {
    if (!canRun || !plan || pending.current) return;
    const abort = new AbortController();
    pending.current = abort;
    tick(0);
    fail("");
    try {
      const generated = await mergeFcs(plan, filename.file, l, (n) => {
        abort.signal.throwIfAborted();
        tick(n);
      });
      abort.signal.throwIfAborted();
      const placement = mergePlacement(source, target, l, generated.file);
      if (!placement.flat && !placement.input) throw Error(placement.error);
      // One atomic import, after all event and metadata checks succeeded.
      committing.current = true;
      let cause = "";
      const ok = await run(async () => {
        try {
          return placement.flat
            ? await appendMergedFcs(generated.file)
            : await importOrganized(placement.input!);
        } catch (e) {
          cause = e instanceof Error ? e.message : String(e);
          throw e;
        }
      });
      if (!ok) throw Error(cause || l("Could not add the sample.", "无法追加新样本。"));
      finish(generated);
    } catch (e) {
      if (!abort.signal.aborted) fail(e instanceof Error ? e.message : String(e));
    } finally {
      committing.current = false;
      pending.current = null;
      if (!abort.signal.aborted) tick(undefined);
    }
  }
  const total = members.reduce((sum, s) => sum + (checked.has(s.id) ? s.events : 0), 0);
  return (
    <dialog
      ref={dialog}
      className="ff-preferences merge-workspace"
      data-details={details}
      data-complete={complete}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (!e.nativeEvent.isComposing && !e.repeat && (e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          void submit();
        }
      }}
    >
      <header>
        <strong>
          <GitMerge size={14} />
          {title}
        </strong>
        <span>
          {selection.length} / {ids.length} · {count(total)} {l("events", "个事件")}
        </span>
        <button disabled={busy} aria-label={l("Close", "关闭")} onClick={cancel}>
          <X size={14} />
        </button>
      </header>
      <fieldset disabled={locked}>
        <div className="mw-entry">
          <label>
            {l("New sample", "新样本")}
            <input
              className="mw-name"
              maxLength={110}
              value={name}
              onChange={(e) => {
                rename(e.target.value);
                fail("");
              }}
            />
          </label>
          <MergeDestination
            workspace={source}
            l={l}
            target={target}
            disabled={locked}
            change={(next) => {
              change(next);
              fail("");
            }}
          />
        </div>
      </fieldset>
      <div className="mw-meta">
        <span
          title={l(
            "All original events in the workspace, before compensation, gates and post gain. Values are stored as 32-bit floats.",
            "使用工作区中补偿、圈门和后增益前的全部原始事件，以 32 位浮点数保存。",
          )}
        >
          {l("Raw events", "原始事件")} · Float32 · FCS 3.1{plan && " · " + l("30 s gap", "间隔 30 秒")}
        </span>
        {plan && (
          <span>
            {plan.parts[0].model} · {plan.parts[0].serial} · {l("Absolute count", "绝对计数")}{" "}
            {plan.parts[0].absolute ? l("On", "开") : l("Off", "关")}
          </span>
        )}
      </div>
      <div className="mw-scroll" tabIndex={0} role="region" aria-label={l("Merge sources", "合并来源")}>
        <table>
          <thead>
            <tr>
              <th>
                <input
                  ref={all}
                  type="checkbox"
                  aria-label={l("Select all", "全选")}
                  disabled={locked}
                  checked={checked.size === ids.length}
                  onChange={(e) => update(new Set(e.target.checked ? ids : []))}
                />
              </th>
              <th>#</th>
              <th>{l("Sample", "样本")}</th>
              <th>{l("Specimen", "标本")}</th>
              {details && <th>{l("Source file", "源文件")}</th>}
              <th>{l("Acquisition time", "采集时间")}</th>
              <th>{l("Events", "事件数")}</th>
              {plan && <th>{complete ? l("Event range", "事件编号") : l("Planned range", "预计事件编号")}</th>}
              {details && <th>{l("Original (s)", "原始时间 (秒)")}</th>}
              {details && <th>{l("Shift (s)", "偏移 (秒)")}</th>}
              {plan && <th>{complete ? l("Merged (s)", "合并时间 (秒)") : l("Planned (s)", "预计时间 (秒)")}</th>}
            </tr>
          </thead>
          <tbody className="mw-rows">
            {rows.map((s) => {
              const record = parts.get(s.id),
                i = record?.order;
              const range = record?.part;
              if (complete && !record) return null;
              const specimen = specimenNames.get(s.id) ?? range?.specimen ?? "—";
              const display = [s.id, s.location?.well, range?.sample ?? s.display_name ?? s.name].filter(Boolean).join(" · ");
              return (
                <tr
                  key={s.id}
                  data-sample-id={s.id}
                  aria-selected={checked.has(s.id)}
                  onClick={() => toggle(s.id)}
                >
                  <td>
                    <input
                      type="checkbox"
                      aria-label={display}
                      checked={checked.has(s.id)}
                      disabled={locked}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggle(s.id)}
                    />
                  </td>
                  <td>{i ?? "—"}</td>
                  <td title={display}>{display}</td>
                  <td title={specimen}>{specimen}</td>
                  {details && <td title={range?.file}>{range?.file}</td>}
                  <td>{record ? record.part.date + " " + record.part.time : "—"}</td>
                  <td>{count(s.events)}</td>
                  {plan && <td>{range ? count(range.start) + "–" + count(range.end) : "—"}</td>}
                  {details && record && <>
                    <td className="mw-original">{mergeSeconds(record.span.originalFirst, record.span.originalLast, record.step)}</td>
                    <td className="mw-shift">{formatNumber(record.span.offsetTicks * record.step, 3)}</td>
                  </>}
                  {plan && <td className="mw-time">{record ? mergeSeconds(record.span.firstTick, record.span.lastTick, record.step) : "—"}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <footer>
        {result ? (
          <>
            <span className="mw-success" role="status">
              <Check size={14} />
              {l("Sample added", "已追加新样本")} · {result.file.name}
            </span>
            <button
              className="secondary mw-details"
              aria-pressed={details}
              onClick={() => showDetails(!details)}
            >
              <ListTree size={13} />
              {l("Merge information", "合并来源")}
            </button>
            <button
              className="secondary"
              aria-label={l("Download merge information JSON", "下载合并来源 JSON")}
              onClick={() =>
                save(
                  new Blob([JSON.stringify(result.info, null, 2)], {
                    type: "application/json",
                  }),
                  "merge-info.json",
                )
              }
            >
              <Download size={13} />
              JSON
            </button>
            <button className="secondary mw-download" onClick={() => save(result.file, result.file.name)}>
              <Download size={13} />
              FCS
            </button>
          </>
        ) : (
          <>
            <span role={error ? "alert" : "status"}>
              {error ? (
                diagnostic(error)
              ) : progress != null ? (
                <>
                  {l("Merging", "正在合并")} <progress max={plan?.events ?? 1} value={progress} />
                </>
              ) : waiting ? (
                l("Checking sources…", "核对来源…") +
                " " +
                (active?.progress ?? 0) +
                " / " +
                selection.length
              ) : (
                l("Acquisition order", "按采集时间排序")
              )}
            </span>
            {(active?.error || failure) && !stale && (
              <button
                className="secondary"
                disabled={locked}
                onClick={() => {
                  fail("");
                  retry((v) => v + 1);
                }}
              >
                <RotateCw size={12} />
                {l("Retry", "重试")}
              </button>
            )}
          </>
        )}
        <button disabled={busy} className="mw-cancel secondary" onClick={cancel}>
          {complete ? l("Close", "关闭") : l("Cancel", "取消")}
        </button>
        {!complete && (
          <button className="mw-start" disabled={!canRun} onClick={() => void submit()}>
            <GitMerge size={13} />
            {l("Merge and add", "合并并追加")}
          </button>
        )}
      </footer>
    </dialog>
  );
}
