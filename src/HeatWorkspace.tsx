import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { Columns2, Maximize2, Plus, X } from "lucide-react";
import BatchHeatMap from "./BatchHeatMap";
import { heatPlotNames } from "./heat-fits";
import { heatAssignments } from "./heat-assignments";
import { heatDuplicateName } from "./batch-heat";
import { useBatchStatistics } from "./BatchStatistics";
import { ViewScope } from "./BatchViews";
import { experimentScope, type View } from "./batch-views";
import type { ViewLink } from "./BatchTree";
import type { HeatSettings } from "./batch-settings";
import { liveSource, savedSource, type Label, type Metric } from "./batch-data";
import type { Snapshot } from "./ncf-data";
import type { Sample, Workspace } from "./types";
import type { FitRecord } from "./fit-record";
import type { AbsoluteSetting } from "./absolute-count";
import "./styles/HeatWorkspace.css";

type Pane = {
  id: number;
  saved: boolean;
  name?: string;
  opening?: ViewLink;
  seed?: HeatSettings;
  savedView?: Pick<View, "name" | "uid">;
};
type Inputs = {
  samples: Sample[];
  workspace?: Workspace;
  snapshot?: Snapshot;
  session: object;
  scope?: string;
  enabled: boolean;
  fitRecords?: readonly FitRecord[];
  fitViews?: import("./fit-views").ViewIndex;
  setting?: (id: string) => AbsoluteSetting | undefined;
  onShowFits?: () => void;
  initialPlate?: string;
  initialMetric?: Metric;
  initialGate?: string;
  l: Label;
};
export type HeatActions = { add: (link?: ViewLink) => void };
type Props = Inputs & {
  initialView?: ViewLink;
  initialSaved: boolean;
  actions: Ref<HeatActions>;
};

// Keep requests local. Two charts may request different percentiles for the same
// population, and each result is indexed by its own ordered list of percentiles.
function HeatWindow({
  pane,
  inputs,
  visible,
  current,
  multiple,
  names,
  solo,
  activate,
  change,
  spawn,
  focus,
  close,
}: {
  pane: Pane;
  inputs: Inputs;
  visible: boolean;
  current: boolean;
  multiple: boolean;
  names: string[];
  solo: boolean;
  activate: () => void;
  change: (patch: Partial<Pane>) => void;
  spawn: (next: Omit<Pane, "id">) => void;
  focus: () => void;
  close: () => void;
}) {
  const { l, samples, workspace, snapshot, fitRecords, setting, session } = inputs;
  const saved = pane.saved && !!snapshot;
  const live = visible && inputs.enabled && !saved;
  const channel = useBatchStatistics(samples, workspace, live, l);
  const source = useMemo(
    () =>
      saved && snapshot
        ? savedSource(snapshot)
        : liveSource(samples, workspace, channel.results, channel.cancelled, fitRecords, setting),
    [saved, snapshot, samples, workspace, channel.results, channel.cancelled, fitRecords, setting],
  );
  const assignments = useMemo(() => heatAssignments(source, session, samples), [source, session, samples]);
  const plots = useMemo(() => heatPlotNames(source, samples, inputs.fitViews), [source, samples, inputs.fitViews]);
  const base = l("Heat map ", "热图 ") + pane.id;
  const title = pane.name || base;
  const addView = (view: View) => {
    if (view.settings.type === "heat")
      spawn({
        saved,
        name: view.name,
        savedView: { name: view.name, uid: view.uid },
        seed: view.settings,
      });
  };
  return (
    <div
      className="hm-window"
      data-pane={pane.id}
      data-active={current}
      hidden={!visible}
      role="group"
      aria-label={title}
      onFocusCapture={activate}
      onPointerDownCapture={activate}
    >
      <div
        className="hm-caption bt-tools"
        onDoubleClick={(e) => {
          if (multiple && e.target instanceof Element && !e.target.closest("input,select,button")) focus();
        }}
      >
        {multiple && <strong aria-hidden="true">{pane.id} ·</strong>}
        <input
          className="bt-heat-name"
          type="text"
          maxLength={64}
          aria-label={l("Export name", "导出名称")}
          title={title + " · " + l("Rename heat map", "重命名热图")}
          value={pane.name ?? ""}
          placeholder={base}
          onChange={(e) => change({ name: e.target.value })}
        />
        {snapshot && (
          <select
            aria-label={l("Data source", "数据来源")}
            title={
              saved ? l("Saved counts only", "仅文件原值") : l("Loaded samples only", "仅工作区已加载的样本")
            }
            value={saved ? "saved" : "live"}
            onChange={(e) =>
              change({
                saved: e.target.value === "saved",
                name: undefined,
                seed: undefined,
                opening: undefined,
                savedView: undefined,
              })
            }
          >
            <option value="saved">
              {l("NCF · saved", "NCF · 文件原值")} ({snapshot.samples.length})
            </option>
            <option value="live">
              {l("Workspace · current", "工作区 · 当前值")} ({samples.length})
            </option>
          </select>
        )}
        <span className="bt-gap" />
        {multiple && (
          <>
            <button
              title={solo ? l("Tile heat maps", "并排显示热图") : l("Maximize heat map", "最大化热图")}
              aria-label={solo ? l("Tile heat maps", "并排显示热图") : l("Maximize heat map", "最大化热图")}
              onClick={focus}
            >
              {solo ? <Columns2 size={14} /> : <Maximize2 size={13} />}
            </button>
            <button
              title={l("Close heat map", "关闭热图")}
              aria-label={l("Close heat map", "关闭热图")}
              onClick={close}
            >
              <X size={14} />
            </button>
          </>
        )}
      </div>
      {live && channel.view}
      <ViewScope.Provider
        value={{
          session,
          scope: experimentScope(source, snapshot, inputs.scope),
          opening: pane.opening,
          done: () => change({ opening: undefined }),
          initialHeat: pane.savedView,
          openHeat: addView,
          heatName: (name) => change({ name }),
        }}
      >
        <BatchHeatMap
          key={source.id}
          source={source}
          assignments={assignments}
          plots={plots}
          request={live ? channel.controller : undefined}
          l={l}
          initialPlate={inputs.initialPlate}
          initialMetric={inputs.initialMetric}
          initialGate={inputs.initialGate}
          onShowFits={inputs.onShowFits}
          experimentName={snapshot?.name ?? workspace?.experiment_hierarchy?.name}
          blocked={!inputs.enabled}
          start={pane.seed}
          name={title}
          activate={activate}
          duplicate={(settings) =>
            spawn({
              saved,
              seed: structuredClone(settings),
              name: heatDuplicateName(title, l("copy", "副本"), names),
            })
          }
        />
      </ViewScope.Provider>
    </div>
  );
}

export default function HeatWorkspace({ initialView, initialSaved, actions, ...inputs }: Props) {
  const { l } = inputs;
  const next = useRef(2);
  const [panes, setPanes] = useState<Pane[]>([
    {
      id: 1,
      saved: initialSaved,
      opening: initialView?.name ? initialView : undefined,
      name: initialView?.name,
    },
  ]);
  const [selected, select] = useState(1);
  const [solo, maximize] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const scroll = useRef(false);
  const current = panes.find((p) => p.id === selected) ?? panes[0];
  const names = panes.map((p) => p.name || l("Heat map ", "热图 ") + p.id);
  const spawn = (pane: Omit<Pane, "id">) => {
    const id = next.current++;
    setPanes((all) => [...all, { ...pane, id }]);
    maximize(false);
    select(id);
    scroll.current = true;
  };
  useLayoutEffect(() => {
    if (!scroll.current) return;
    scroll.current = false;
    container.current
      ?.querySelector('[data-active="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [panes.length, selected, solo]);
  const add = (link?: ViewLink) =>
    spawn({
      saved: link?.saved ?? current.saved,
      opening: link?.name ? link : undefined,
      name: link?.name,
    });
  useImperativeHandle(actions, () => ({ add }));
  return (
    <>
      <div className="bt-tools hm-switch">
        <button onClick={() => add()}>
          <Plus size={14} />
          {l("New heat map", "新建热图")}
        </button>
        {panes.length > 1 && (
          <>
            <button onClick={() => maximize(false)} aria-pressed={!solo}>
              <Columns2 size={14} />
              {l("Tile", "并排")}
            </button>
            {panes.map((p) => (
              <button
                key={p.id}
                aria-pressed={p.id === selected}
                title={p.name || l("Heat map ", "热图 ") + p.id}
                onClick={() => {
                  scroll.current = true;
                  select(p.id);
                  maximize(true);
                }}
              >
                {p.id}
                {p.name ? " · " + p.name : ""}
              </button>
            ))}
          </>
        )}
      </div>
      <div ref={container} className="hm-windows" data-tiled={panes.length > 1 && !solo}>
        {panes.map((p, i) => (
          <HeatWindow
            key={p.id}
            pane={p}
            inputs={inputs}
            visible={!solo || current === p}
            multiple={panes.length > 1}
            names={names}
            current={current === p}
            solo={solo}
            change={(patch) =>
              setPanes((all) => all.map((item) => (item.id === p.id ? { ...item, ...patch } : item)))
            }
            activate={() => select(p.id)}
            spawn={spawn}
            focus={() => {
              select(p.id);
              maximize(!solo);
            }}
            close={() => {
              const remaining = panes.filter((item) => item !== p);
              setPanes(remaining);
              select(remaining[Math.min(i, remaining.length - 1)].id);
              if (remaining.length === 1) maximize(false);
            }}
          />
        ))}
      </div>
    </>
  );
}
