import { FitCanvas } from "./FitView";
import { viewKey, hasFit, type ViewIndex } from "./fit-views";
import { useDisplayChannels } from "./AliasContext";
import { Component, useEffect, useMemo, useRef, type ReactNode } from "react";
import {
  isGeometricGate,
  type Workspace,
  type PlotView,
  type Sample,
  type PlotState,
} from "./types";
import { useI18n } from "./i18n";
import { plotChannelLabel } from "./axis-channel";
import { postGainFactor } from "./gain-indicator";
import { useEventColors } from "./use-event-colors";
import type { GateStyles } from "./GateStyle";
import type { LabelOffsets } from "./gate-labels";
import type { PlotFormat } from "./plot-format";
import type { EventWindow } from "./recent-events";
import type { AppliedOverlay } from "./overlay-workspace";
import type { PlotEntry, PlotOutput } from "./export-plots";
import Plot from "./Plot";
import SpectrumPlot from "./SpectrumPlot";
import WorkspaceLayers from "./WorkspaceLayers";
import { renderPlot } from "./plot-paint";
import { spectrumScene } from "./spectrum-scene";
import { plotSVG } from "./plot-svg";
import { plotEMF } from "./plot-emf";
import { encodeImage } from "./image-formats";

export type Rendering = {
  fitViews?: ViewIndex;
  workspace: Workspace;
  appearance: (id: string) => PlotFormat;
  styles: ReadonlyMap<string, GateStyles>;
  orders: ReadonlyMap<string, string[]>;
  overlays: (s: Sample, p: PlotState) => AppliedOverlay | undefined;
  offsets: (s: Sample, p: PlotState) => LabelOffsets | undefined;
  caption: (s: Sample, p: PlotState) => string;
  recent: (id: string) => EventWindow | undefined;
};
export type Job = {
  entry: PlotEntry;
  view: PlotView;
  format: PlotOutput;
  width: number;
  scale: number;
  printPixels?: { width: number; height: number };
  finish: (blob?: Blob) => void;
};

async function capture(host: Element, job: Job, format?: PlotFormat) {
  // Use the requested export frame and its own engine bins for both the
  // vector artwork and the separate PNG fallback in a presentation.
  const data = job.view.data.spectrum;
  const spectral = job.entry.plot.kind === "spectrum";
  if (spectral && !data) throw Error("Unavailable spectrum");
  const source = spectral && data ? spectrumScene(host, data, format) : host;
  if (job.format === "emf") return plotEMF(source);
  if (job.format === "svg") return plotSVG(source);
  const canvas = renderPlot(source, job.scale);
  if (!canvas) throw Error("Plot not drawn");
  try {
    return await encodeImage(canvas, job.format, job.printPixels);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function Frame({
  job,
  error,
  format,
  children,
}: {
  job: Job;
  error?: boolean;
  format?: PlotFormat;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) {
      job.finish();
      return;
    }
    let active = true;
    const id = requestAnimationFrame(() => {
      if (!active || !ref.current) return;
      capture(ref.current, job, format).then(
        (blob) => {
          if (active) job.finish(blob);
        },
        () => {
          if (active) job.finish();
        },
      );
    });
    return () => {
      active = false;
      cancelAnimationFrame(id);
    };
  }, [job, error, format]);
  return (
    <div
      aria-hidden="true"
      inert
      ref={ref}
      style={{
        position: "fixed",
        left: -10000,
        top: 0,
        width: job.width,
        height: job.width,
        pointerEvents: "none",
      }}
    >
      {children}
    </div>
  );
}

function Stage({ job, settings }: { job: Job; settings: Rendering }) {
  const { t, locale } = useI18n(),
    zh = locale === "zh-CN",
    {
      view,
      width,
      entry: { sample: s, plot: p },
    } = job;
  const { workspace, appearance, styles, orders } = settings;
  const captions = useDisplayChannels(s);
  const projected = useMemo(
    () => ({ ...workspace, plot_views: [view] }),
    [workspace, view],
  );
  const ink = useEventColors(
    projected,
    projected.plot_views,
    appearance,
    styles,
    orders,
  );
  const fit = settings.fitViews?.get(viewKey(s.id, p.id));
  if (fit) return <Frame job={job} error={!hasFit(fit)}>
    <FitCanvas view={fit} sample={s} format={appearance(p.id)} width={width}
      titleText={settings.caption(s, { ...p, population_gate_id: fit.record.input.gate_id })} />
  </Frame>;
  if (ink.pending) return null;
  if (ink.error) return <Frame job={job} error />;
  if (p.kind === "spectrum")
    return (
      <Frame job={job} format={settings.appearance(p.id)}>
        <SpectrumPlot
          titleText={settings.caption(s, p)}
          format={settings.appearance(p.id)}
          data={view.data}
          disabled
          exportSize={{ width, height: width }}
          onRange={() => {}}
          onOpenGate={() => {}}
        />
      </Frame>
    );
  const axis = (a: "x" | "y") => {
    const i = p.settings[a];
    return plotChannelLabel(captions, i, postGainFactor(s, i));
  };
  return (
    <WorkspaceLayers
      workspace={workspace}
      sample={s}
      plot={p}
      config={settings.overlays(s, p)}
      zh={zh}
      change={() => {}}
    >
      {(layers) =>
        layers && !layers.drawing ? (
          layers.errors.length ? (
            <Frame job={job} error />
          ) : null
        ) : (
          <Frame job={job}>
            <Plot
              data={view.data}
              settings={p.settings}
              gates={view.gates.filter(isGeometricGate)}
              exportWidth={width}
              axes={{
                compact: true,
                plot: p,
                sample: s,
                busy: true,
                pan: false,
                apply: () => {},
              }}
              titleText={settings.caption(s, p)}
              format={appearance(p.id)}
              plotFormat={appearance}
              gateStyles={styles.get(s.id)}
              eventColors={ink.colors?.get(p.id)}
              layers={layers?.drawing}
              labelOffsets={settings.offsets(s, p)}
              tool="select"
              selected={p.selected_gate_id}
              showOutliers={p.show_outliers ?? true}
              density={p.kind === "density"}
              xLabel={axis("x")}
              yLabel={
                p.kind === "histogram"
                  ? layers?.config.normalize
                    ? zh
                      ? "峰值百分比"
                      : "% of peak"
                    : t("plots.eventCount")
                  : axis("y")
              }
              disabled
              onDraw={() => {}}
              onSelect={() => {}}
            />
          </Frame>
        )
      }
    </WorkspaceLayers>
  );
}

// An unavailable plot fails the export without interrupting the live worksheet.
export default class PlotImageStage extends Component<{
  job: Job;
  settings: Rendering;
}> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.job.finish();
  }
  render() {
    return this.state.failed ? null : <Stage {...this.props} />;
  }
}
