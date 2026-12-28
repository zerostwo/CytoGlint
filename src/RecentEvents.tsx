import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EventWindowDialog, EventWindowRow } from "./EventWindowDialog";
import type { Workspace, PlotView, PlotData } from "./types";
import { recentPlot } from "./bridge";
import {
  windowTargets, windowJobs, updateWindows, percentInput, replaceWindows, type WellWindows,
  type WindowTarget as Target, type WindowJobs as Batch, type WindowPreview as Preview,
  latestSize,
  parseWindow,
  validWindow,
  type EventWindow,
  type WindowMode,
} from "./recent-events";
import "./styles/RecentEvents.css";

type Read = {
  workspace: Workspace;
  key: string;
  data: Map<string, PlotData>;
  failed: Set<string>;
};
export function useRecentEvents(
  workspace: Workspace | undefined | null,
  openPlots: PlotView[],
  visible: PlotView[],
  zh: boolean,
  well: string | undefined,
  overlaid?: Parameters<typeof windowTargets>[2],
) {
  // NCF wells can reuse the same plot ids. A warm switch selects its own
  // settings. A cold load replaces those settings, even for an empty project.
  const [byWell, setByWell] = useState<WellWindows>(() => new Map());
  const limits = byWell.get(well) ?? new Map<string, EventWindow>();
  const [target, edit] = useState<Target>();
  const [preview, peek] = useState<Preview>();
  const [result, setResult] = useState<Read>();
  const [attempt, retry] = useState(0);
  const reset = () => {
    edit(undefined);
    peek(undefined);
    setByWell(new Map());
  };
  const targets = windowTargets(workspace, openPlots, overlaid);
  const jobs = windowJobs(targets, visible, limits, preview);
  const key = jobs.length ? JSON.stringify(jobs) : "";
  const cache = useRef<
    | {
        workspace: Workspace;
        data: Map<string, { key: string; data: PlotData }>;
      }
    | undefined
  >(undefined);
  // The worker owns one immutable committed view per operation. Never mix
  // indices from another well, from an earlier gate edit or from a preview.
  useEffect(() => {
    if (!workspace || !key) {
      cache.current = undefined;
      setResult(undefined);
      return;
    }
    let cancelled = false;
    if (cache.current?.workspace !== workspace)
      cache.current = { workspace, data: new Map() };
    const records = cache.current.data;
    const load = async () => {
      const data = new Map<string, PlotData>(),
        failed = new Set<string>();
      for (const [id, win] of JSON.parse(key) as Batch) {
        if (cancelled) return;
        const view = workspace.plot_views.find((v) => v.id === id)!;
        const stamp = JSON.stringify(win);
        const cached = records.get(id);
        try {
          const payload =
            cached?.key === stamp
              ? cached.data
              : await recentPlot(view.sample_id, id, win);
          if (cancelled) return;
          if (!validWindow(view, win, payload))
            throw Error("Invalid plot window");
          data.set(id, payload);
          records.set(id, { key: stamp, data: payload });
        } catch {
          failed.add(id);
        }
      }
      if (!cancelled) setResult({ workspace, key, data, failed });
    };
    const timer = window.setTimeout(() => void load(), preview ? 180 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [workspace, key, attempt, !!preview]);
  const match =
    workspace && key && result?.workspace === workspace && result.key === key
      ? result
      : undefined;
  const rendered = useMemo(
    () =>
      match
        ? {
            ...match.workspace,
            plot_views: match.workspace.plot_views.map((v) => {
              const data = match.data.get(v.id);
              return data ? { ...v, data } : v;
            }),
          }
        : workspace,
    [workspace, match],
  );
  const close = () => {
    peek(undefined);
    edit(undefined);
  };
  const open = (id: string) => edit(targets.find((t) => t.plot === id));
  const failed = !!match?.failed.size;
  const pending = !!key && !match;
  const again = () => {
    setResult(undefined);
    retry((n) => n + 1);
  };
  const dialog = target && createPortal(
    <EventsDialog
      key={target.plot}
      target={target}
      zh={zh}
      base={limits.get(target.plot)}
      count={targets.length}
      matching={targets.filter(t=>t.kind===target.kind).length}
      close={close}
      peek={peek}
      failed={!!preview && targets.some(t => match?.failed.has(t.plot) &&
        (preview.scope === "all" || (preview.scope === "same" ? t.kind === target.kind : t.plot === target.plot)))}
      pending={pending}
      current={preview}
      retry={again}
      save={(win, scope) => {
        setByWell(old => replaceWindows(old, well,
          updateWindows(old.get(well) ?? new Map(), targets, target, win, scope)));
        close();
      }}
    />, document.body,
  );
  return {
    rendered,
    open,
    reset,
    dialog,
    pending,
    failed,
    again,
    limits,
    restore: (saved: Map<string, EventWindow>, destination?: string) => {
      close();
      setByWell(old => replaceWindows(old, destination, saved));
    },
    unavailable: (id: string) => pending
      ? jobs.some(([plot]) => plot === id)
      : !!match?.failed.has(id),
    limited: (id: string) => limits.has(id),
    windowFor: (id: string) => limits.get(id),
    active: (id: string) => targets.some((t) => t.plot === id),
  };
}

type Scope = NonNullable<Preview["scope"]>;

function EventsDialog({
  target,
  zh,
  base,
  count,
  matching,
  close,
  peek,
  save,
  failed,
  pending,
  current,
  retry,
}: {
  target: Target;
  zh: boolean;
  base?: EventWindow;
  count: number;
  matching: number;
  close: () => void;
  peek: (p: Preview | undefined) => void;
  save: (win: EventWindow | null, scope: Scope) => void;
  current?: Preview;
  failed: boolean;
  pending: boolean;
  retry: () => void;
}) {
  const [mode, setMode] = useState<WindowMode>(
    !base ? "all" : "count" in base ? "count" : "percent",
  );
  const [n, setN] = useState(
    String(base && "count" in base ? base.count : 10000),
  );
  const [percent, setPercent] = useState(
    percentInput(base && "percent" in base ? base.percent : 100),
  );
  const [scope, setScope] = useState<Scope>("current");
  const [live, setLive] = useState(true);
  const win = useMemo(
    () => parseWindow(mode, mode === "count" ? n : percent),
    [mode, n, percent],
  );
  useEffect(() => {
    peek(live && win !== undefined ? { id: target.plot, win, target, scope } : undefined);
  }, [live, win, target, peek, scope]);
  const waiting = live && !!win && (pending || current?.win !== win || current.scope !== scope);
  const error = live && !!win && !waiting && failed;
  const title = zh ? "最近事件" : "Recent events";
  return (
    <EventWindowDialog zh={zh} title={title} target={target} name={target.name} close={close}
      live={live} setLive={setLive} disabled={win === undefined || waiting || error}
      apply={() => win !== undefined && save(win, scope)}>
      <label>
        <input type="radio" name="recent-mode" value="all" checked={mode === "all"}
          onChange={() => setMode("all")} />
        {zh ? "全部事件" : "All events"}
      </label>
      <EventWindowRow zh={zh} unit="count" value={n} selected={mode === "count"}
        invalid={win === undefined} set={value => { setMode("count"); setN(value) }} />
      <EventWindowRow zh={zh} unit="percent" value={percent} selected={mode === "percent"}
        invalid={win === undefined} set={value => { setMode("percent"); setPercent(value) }} />
      {count > 1 && (
        <div className="event-scope" role="radiogroup" aria-label={zh ? "应用于" : "Apply to"}>
          {([
            ["current", zh ? "当前图" : "Current", 1, target.name],
            ["same", zh ? "同类图" : "Same type", matching, zh ? "已打开的同类图" : "Open plots of this type"],
            ["all", zh ? "所有适用图" : "All open", count,
              zh ? "已打开的散点、密度和等高线图" : "Open scatter, density and contour plots"],
          ] as const).map(([key, label, affected, title]) => (
            <label key={key} title={title}>
              <input type="radio" name="scope" value={key} checked={scope === key}
                disabled={key === "same" && matching < 2} onChange={() => setScope(key)} />
              <span>{label}{key !== "current" && <b>{affected}</b>}</span>
            </label>
          ))}
        </div>
      )}
      <output title={zh ? "按采集顺序显示" : "Shown in acquisition order"} aria-live="polite" aria-busy={waiting} data-invalid={win === undefined || undefined}>
        {win === undefined
          ? mode === "count"
            ? zh ? "请输入 1–4,294,967,295 的整数" : "Enter an integer from 1 to 4,294,967,295"
            : zh ? "请输入大于 0 且不超过 100 的比例" : "Enter a percentage above 0 and up to 100"
          : (win ? latestSize(target.total, win) : target.total).toLocaleString() +
            " / " + target.total.toLocaleString()}
        {waiting ? " …" : null}
      </output>
      <small>{zh ? "统计与事件导出使用完整群体" : "Full population for stats and event exports"}</small>
      {error && <button className="layout-reset" onClick={retry}>
        {zh ? "载入失败 · 重试" : "Load failed · Retry"}
      </button>}
    </EventWindowDialog>
  );
}
