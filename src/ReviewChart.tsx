import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { ClipboardCopy } from "lucide-react";
import { GateMenu, type GateMenuPoint } from "./GateManagerMenu";
import { PlotOutputItems } from "./PlotShare";
import { writePlotImage, type CopyMode } from "./plot-clipboard";
import { paintLayer, type PlotScene } from "./plot-paint";
import type { PlotFormat } from "./plot-format";
import { useI18n } from "./i18n";

export interface ReviewStyle {
  format: PlotFormat;
  copyBorder: boolean;
}

// These previews are independent of the selected workspace tile. Their chart
// disappears (together with this menu) as soon as a new calculation is pending.
export function useReviewOutput(name: string, scene: PlotScene, style: ReviewStyle) {
  const zh = useI18n().locale === "zh-CN";
  const [point, show] = useState<GateMenuPoint>();
  const [status, notify] = useState("");
  const busy = useRef(false);
  const close = useCallback(() => show(undefined), []);
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => notify(""), 3000);
    return () => clearTimeout(timer);
  }, [status]);
  const label = zh ? "复制或保存图" : "Copy or save plot";
  function share(mode: CopyMode) {
    if (mode === "text" || mode === "with-stats" || mode === "pptx-stats" || mode === "channels" || busy.current) return;
    point?.trigger.focus({ preventScroll: true });
    close();
    busy.current = true;
    notify("");
    void writePlotImage(scene, mode, name, zh, style.copyBorder ? style.format : undefined)
      .then(notify, () => notify(zh ? "图像输出失败" : "Could not export plot"))
      .finally(() => {
        busy.current = false;
      });
  }
  function open(trigger: HTMLElement) {
    const { left, bottom } = trigger.getBoundingClientRect();
    show({ trigger, x: left, y: bottom + 2 });
  }
  const actions = { zh, image: true, imageOnly: true, stats: false, share };
  return {
    chart: {
      "aria-keyshortcuts": "Control+C Meta+C Shift+F10",
      "aria-haspopup": "menu" as const,
      onContextMenu(e: MouseEvent<HTMLElement>) {
        e.preventDefault();
        e.stopPropagation();
        show({ trigger: e.currentTarget, x: e.clientX, y: e.clientY });
      },
      onKeyDownCapture(e: KeyboardEvent<HTMLElement>) {
        const copy = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "c";
        if (!copy && !(e.shiftKey && e.key === "F10") && e.key !== "ContextMenu") return;
        e.preventDefault();
        e.stopPropagation();
        if (copy) share("image");
        else open(e.currentTarget);
      },
    },
    button: (
      <button
        type="button"
        className="icon-button review-copy"
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!point}
        onClick={(e) => (point ? close() : open(e.currentTarget))}
      >
        <ClipboardCopy size={14} />
      </button>
    ),
    popup: (
      <>
        {point && (
          <GateMenu point={point} close={close} label={label}>
            <PlotOutputItems group="copy" {...actions} />
            <PlotOutputItems group="save" {...actions} />
          </GateMenu>
        )}
        {status && (
          <div role="status" className="review-copy-feedback">
            {status}
          </div>
        )}
      </>
    ),
  };
}

export function ResidualChart({
  name,
  scene,
  style,
  caption,
}: {
  name: string;
  scene: PlotScene;
  style: ReviewStyle;
  caption: string;
}) {
  const output = useReviewOutput(name, scene, style);
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    paintLayer(canvas.current!, scene, scene.list[0].paint);
  }, [scene]);
  return (
    <figure className="smart-residual">
      <canvas tabIndex={0} role="img" ref={canvas} aria-label={caption} {...output.chart} />
      <figcaption>
        {caption}
        {output.button}
      </figcaption>
      {output.popup}
    </figure>
  );
}
