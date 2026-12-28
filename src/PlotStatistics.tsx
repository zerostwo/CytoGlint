import {preferences as spacePreferences} from "./space-context.ts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PlotState, PlotView, Sample, Workspace } from "./types";
import { useI18n } from "./i18n";
import { overlayQuery, populationStatistics } from "./bridge";
import { analysisOptions } from "./analysis-options";
import type { OverlayGate } from "./overlay-query";
import type { AbsoluteSetting } from "./absolute-count";
import { absoluteLayouts, type Visibility } from "./absolute-settings";
import type { Label } from "./batch-data";
import { ChevronDown, ChevronUp } from "lucide-react";
import {
  imageTable,
  layoutFields,
  makeReader,
  readPlotTable,
  tableText,
  type HiddenStatistics,
  type Source,
} from "./PlotStatisticsData";
import PlotStatisticsGrid from "./PlotStatisticsGrid";
import { archiveTables, restoreTables, tableKey } from "./style-archive";
import { columnChange, type Layout } from "./PlotStatisticsScope";
import { useStyleMap } from "./use-style-map";
import "./styles/PlotStatistics.css";

const defaultKey = "flowforge.plot-statistics.fields.v1";
const headerKey = "flowforge.plot-statistics.header.v1";
function remember(key: string, value: unknown) {
  try {
    spacePreferences.setItem(key, JSON.stringify(value));
  } catch {
    /* Session-only preference. */
  }
}
function load(key: string) {
  try {
    return JSON.parse(spacePreferences.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
export function usePlotStatistics(
  workspace: Workspace | null | undefined,
  well?: string,
  preferNcf = false,
  setting?: (id: string) => AbsoluteSetting | undefined,
  openSetting?: (id: string) => void,
  dataBasis = workspace,
) {
  const zh = useI18n().locale === "zh-CN";
  const l: Label = (en, cn) => (zh ? cn : en);
  const [defaults, setDefaults] = useState<string[]>(() => layoutFields(load(defaultKey)));
  const [withHeader, header] = useState<boolean>(() => load(headerKey) !== false);
  const state = useStyleMap<Layout>(well);
  const { values: layouts, update: setLayouts } = state;
  const [epoch, bump] = useState(0);
  const revision = useMemo(() => ({}), [dataBasis, well, epoch]);
  const current = useRef<object | null>(revision);
  useLayoutEffect(() => {
    current.current = revision;
    return () => {
      current.current = null;
    };
  }, [revision]);
  const read = useMemo(
    () => makeReader(populationStatistics, () => current.current === revision, overlayQuery),
    [revision],
  );
  const key = (s: Sample, p: PlotState, overlay = false) => tableKey(s.id, p.id, overlay);
  const get = (s: Sample, p: PlotState, overlay = false): Layout =>
    layouts.get(key(s, p, overlay)) ?? { open: false, fields: defaults };
  const change = (s: Sample, p: PlotState, overlay: boolean, patch: Partial<Layout>) => {
    const id = key(s, p, overlay);
    setLayouts((old) =>
      new Map(old).set(id, { ...(old.get(id) ?? { open: false, fields: defaults }), ...patch }),
    );
  };
  // Stamp every existing plot before the user changes the default. Only plots
  // created afterwards inherit the new settings, including currently hidden plots.
  const setDefault = (fields: string[]) => {
    setLayouts((old) => {
      const next = new Map(old);
      for (const s of workspace?.samples ?? [])
        for (const p of s.plots)
          for (const overlay of [false, true]) {
            const id = key(s, p, overlay);
            if (!next.has(id)) next.set(id, { open: false, fields: defaults });
          }
      return next;
    });
    setDefaults(fields);
    remember(defaultKey, fields);
  };
  const applyAll = (s: Sample, fields: string[], source: PlotState, layers: boolean) => {
    const change = columnChange(layouts, s, fields, source, layers);
    if (!change) return;
    setLayouts(change.apply);
    return () => setLayouts(change.undo);
  };
  const plotView = (s: Sample, p: PlotState) =>
    workspace?.plot_views.find((v) => v.sample_id === s.id && v.id === p.id);
  const readTable = (
    s: Sample,
    p: PlotState,
    layers?: Source[],
    guides?: OverlayGate[],
    stillActive = () => true,
  ) => readPlotTable(
    { sample: s, plot: p, view: plotView(s, p), guides },
    get(s, p, !!layers).fields, read,
    () => current.current === revision && stillActive(), preferNcf, l, setting, layers,
  );
  const tableImage = async (
    s: Sample, p: PlotState, layers: Source[] | undefined, guides: OverlayGate[] | undefined,
    stillActive: () => boolean,
  ) => {
    const result = await readTable(s, p, layers, guides, stillActive);
    if (result && current.current === revision && stillActive())
      return imageTable(result.cols, result.grid, result.sources, analysisOptions().decimals);
  };
  const copy = async (
    s: Sample,
    p: PlotState,
    layers?: Source[],
    includeHeader = withHeader,
    guides?: OverlayGate[],
    stillActive?: () => boolean,
  ) => {
    const result = await readTable(s, p, layers, guides, stillActive);
    if (!result || current.current !== revision || (stillActive && !stillActive())) return false;
    const text = tableText(result.cols, result.grid, "\t", includeHeader);
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };
  return {
    l,
    preferNcf,
    setting,
    openSetting,
    withHeader,
    defaults,
    read,
    plotView,
    revision,
    copy,
    tableImage,
    isOpen: (s: Sample, p: PlotState, overlay = false) => get(s, p, overlay).open,
    toggle: (s: Sample, p: PlotState, overlay = false) =>
      change(s, p, overlay, { open: !get(s, p, overlay).open }),
    fields: (s: Sample, p: PlotState, overlay = false) => get(s, p, overlay).fields,
    hidden: (s: Sample, p: PlotState, overlay: boolean) => get(s, p, overlay).hidden,
    setFields: (s: Sample, p: PlotState, overlay: boolean, fields: string[], hidden?: HiddenStatistics) =>
      change(s, p, overlay, { fields, hidden }),
    setWithHeader: (value: boolean) => {
      header(value);
      remember(headerKey, value);
    },
    setDefault,
    applyAll,
    absoluteColumns: (samples: Sample[], visibility: Visibility) => {
      if (visibility !== "keep") setLayouts((old) => absoluteLayouts(old, samples, defaults, visibility));
    },
    archive: () => archiveTables(workspace, layouts),
    restore(raw: unknown, workspace: Workspace, destination?: string) {
      const { layouts, invalid } = restoreTables(raw, workspace);
      current.current = null;
      state.restore(destination, layouts);
      bump((x) => x + 1);
      return invalid;
    },
    reset: () => {
      current.current = null;
      state.reset();
      bump((x) => x + 1);
    },
  };
}
export type PlotStatisticsState = ReturnType<typeof usePlotStatistics>;

// Table navigation and copy are local. Only forward the existing quick
// actions from the active plot, never from a report, dialog or selection drag.
export function plotTableAction(e: KeyboardEvent) {
  const from = e.target instanceof Element ? e.target : null;
  const table = from?.closest(".plot-tile.active > .ps-grid");
  return !!table && e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing && !e.repeat &&
    !from?.closest("dialog,input,textarea,select,[contenteditable=true]") &&
    !table.querySelector("[data-selecting]") &&
    (e.code==="KeyJ" || e.code==="KeyM" || (!e.shiftKey && (e.code==="KeyQ" || e.code==="KeyK")));
}

export default function PlotStatistics({
  state,
  sample,
  plot,
  view,
  draft,
  disabled = false,
  layers,
  guides,
}: {
  state: PlotStatisticsState;
  sample: Sample;
  plot: PlotState;
  view?: PlotView;
  draft?: Workspace;
  disabled?: boolean;
  layers?: Source[];
  guides?: OverlayGate[];
}) {
  const overlay = !!layers,
    l = state.l;
  const open = state.isOpen(sample, plot, overlay);
  const title =
    (open ? l("Hide plot statistics", "收起图下统计") : l("Show plot statistics", "展开图下统计")) +
    " · " +
    plot.name;
  const sources = layers ?? [{ sample, plot, view }];
  const scope = JSON.stringify([
    sample.id,
    plot.id,
    guides,
    sources.map((src) => [src.sample.id, src.plot.id, src.layer, src.selected, src.color]),
  ]);
  return (
    <div
      className={"ps-grid" + (open ? " expanded" : "") + (overlay ? " ps-overlay" : "")}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => { if (!plotTableAction(e.nativeEvent)) e.stopPropagation(); }}
    >
      <button
        type="button"
        className="ps-toggle"
        title={title}
        aria-label={title}
        aria-expanded={open}
        onClick={() => state.toggle(sample, plot, overlay)}
      >
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>
      {open && (
        <PlotStatisticsGrid
          state={state}
          sample={sample}
          plot={plot}
          sources={sources}
          key={scope}
          draft={draft}
          disabled={disabled}
          overlay={overlay}
          base={overlay ? { sample, plot, view: view ?? state.plotView(sample, plot), guides } : undefined}
        />
      )}
    </div>
  );
}
