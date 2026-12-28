import { histogramFills } from "./histogram-format.ts";
import type { PlotState } from "./types.ts";
import type { PlotDisplayOptions } from "./PlotDisplayControls.tsx";
import type { Command } from "./StudioCommands.tsx";
import type { Display } from "./fit-panel.ts";

type FitSwitch = Exclude<keyof Display, "colors">;
type FitChoices = {
  display: Display;
  ready: boolean;
  labels: Record<FitSwitch, string>;
  toggle: (key: FitSwitch) => void;
};

// Each row reads the live plot state. The ribbon, context menu and top menu
// all call the same mutations, including the independent overlay appearance.
export function plotDisplayChoices(
  plot: PlotState, options: PlotDisplayOptions, zh: boolean,
  titles: boolean | "mixed", showTitles: (visible: boolean) => void,
  fit?: FitChoices,
): (Command | null)[] {
  const {appearance: a, changeAppearance, contour, overlayHistogram: overlay} = options;
  const rows: (Command | null)[] = [];
  const add = (action: string, title: string, checked: boolean | "mixed", run: () => void,
    props: Pick<Command, "stay" | "radio" | "disabled"> = {}) =>
    rows.push({action, title, checked, run, stay: true, ...props});
  add("titles", zh ? "全部图标题" : "Titles on all plots", titles, () => showTitles(titles !== true));
  add("grid", zh ? "显示网格" : "Grid", a.grid, () => changeAppearance({grid: !a.grid}));
  if (fit) {
    rows.push(null);
    for (const name of ["stats","sum","components","fill"] as const) {
      add("fit-" + name, fit.labels[name], fit.display[name], () => fit.toggle(name),
        {disabled: !fit.ready || (name === "fill" && !fit.display.components)});
    }
    return rows;
  }

  if (options.recent && ["scatter", "density", "contour"].includes(plot.kind)) {
    add("recent", zh ? "显示事件数…" : "Events displayed…", options.limited, options.recent, {stay:false});
  }
  if (plot.kind === "scatter") return rows;
  rows.push(null);
  const smoothTitle = zh ? "平滑" : "Smooth";
  if (plot.kind === "density") {
    add("smooth", smoothTitle, a.smoothDensity, () => changeAppearance({smoothDensity: !a.smoothDensity}));
  }
  if (plot.kind === "density" || plot.kind === "spectrum") {
    add("color", zh ? "伪彩" : "Pseudocolor", a.gradient !== "gray", options.togglePseudocolor);
  }
  if (plot.kind === "contour") {
    for (const n of [10, 5, 2] as const) {
      const selected = (plot.contour_percent ?? 10) === n;
      add("contour-" + n, (zh ? "等高线 " : "Contour ") + n + "%", selected,
        () => { if (!selected) contour({contour_percent:n}); }, {radio:true, stay:false});
    }
    add("outliers", zh ? "显示离群点" : "Show outliers", plot.show_outliers ?? true,
      () => contour({show_outliers: !(plot.show_outliers ?? true)}), {stay:false});
  }
  if (plot.kind === "histogram") {
    const disabled = !!overlay?.disabled;
    if (overlay) {
      const {normalize, smooth, style, fill} = overlay.value;
      add("normalize", zh ? "归一化" : "Normalize", normalize,
        () => overlay.onChange({normalize: !normalize, smooth, style, fill}), {disabled});
      add("smooth", smoothTitle, smooth,
        () => overlay.onChange({normalize, smooth: !smooth, style, fill}), {disabled});
      rows.push(null);
      for (const [id, label] of [["overlaid", zh ? "叠加" : "Overlaid"], ["offset", zh ? "错开" : "Offset"],
        ["half", zh ? "半错开" : "Half offset"]] as const) {
        add("style-" + id, label, style === id, () => {
          if (style !== id) overlay.onChange({normalize, smooth, style:id, fill});
        }, {disabled, radio:true});
      }
    } else {
      add("smooth", smoothTitle, a.smoothHistogram, () => changeAppearance({smoothHistogram: !a.smoothHistogram}));
    }
    rows.push(null);
    for (const choice of histogramFills) {
      const selected = overlay ? overlay.value.fill === choice.overlay : a.fill === choice.plot;
      add("fill-" + choice.plot, zh ? choice.zh : choice.en, selected, () => {
        if (selected) return;
        if (overlay) {
          const {normalize, smooth, style} = overlay.value;
          overlay.onChange({normalize, smooth, style, fill:choice.overlay});
        } else changeAppearance({fill:choice.plot});
      }, {disabled, radio:true});
    }
  }
  return rows;
}
