import { StatisticsCopyHeader, statisticsCopyHint } from "./statistics-copy";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Images, Captions, ClipboardCopy, ChevronDown, FileDown, Table2, ClipboardList, Presentation, Shapes, TableProperties, type LucideIcon } from "lucide-react";
import type { CopyMode } from "./plot-clipboard";
import { copyPlotFromMenu } from "./plot-output-key";
import { supportsSvgClipboard } from "./vector-clipboard";
import "./styles/PlotShare.css";

export type PlotShareProps = {
  exportImages?: (only: boolean) => void;
  zh: boolean;
  image: boolean;
  imageOnly?: boolean;
  stats: boolean;
  channels?: boolean;
  share: (mode: CopyMode, invertHeader?: boolean) => void;
};

// Use one set of labels, availability rules and Shift behavior for both the
// ribbon and the right-click menu. Saving never invokes the clipboard.
export function PlotOutputItems({
  group, zh, image, stats, channels, fit, share, imageOnly, caption,
}: PlotShareProps & { group: "copy" | "save"; fit?: boolean; caption?: boolean }) {
  const copyHint = statisticsCopyHint(zh, useContext(StatisticsCopyHeader)).click;
  const tableAvailable = !imageOnly && (!fit || stats);
  const pptxLabel = tableAvailable
    ? (zh ? "PowerPoint · 仅图" : "PowerPoint · Plot")
    : (zh ? "保存 PowerPoint" : "Save PowerPoint");
  const items: [CopyMode, string, LucideIcon, boolean][] = group === "copy" ? [
    ["image", zh ? "复制图像" : "Copy plot", ClipboardCopy, image],
    ["with-stats", zh ? "图及统计" : "With stats", ClipboardList, image && stats],
    ["vector", zh ? "复制矢量图" : "Copy vector plot", Shapes, image],
    ["text", zh ? "复制统计" : "Copy stats", Table2, stats],
  ] : [
    ["pptx", pptxLabel, Presentation, image],
    ["png", zh ? "保存 PNG" : "Save PNG", FileDown, image],
    ["emf", zh ? "保存矢量 EMF" : "Save vector EMF", FileDown, image],
    ["svg", zh ? "保存 SVG" : "Save SVG", FileDown, image],
  ];
  if (group === "copy" && channels && !fit && !imageOnly)
    items.push(["channels", zh ? "复制通道汇总" : "Copy channel summary", TableProperties, true]);

  if (caption) {
    if (group === "copy")
      items.push(["caption", zh ? "图及题注" : "With caption", Captions, image]);
    else
      items.splice(1, 0, ["pptx-caption", zh ? "PowerPoint · 图及题注" : "PowerPoint · Captioned", Presentation, image]);
  }

  const slide = group === "save" && tableAvailable && (
    <button type="button" role="menuitem" data-mode="pptx-stats" disabled={!image || !stats}
      onClick={() => share("pptx-stats")}>
      <Presentation size={14}/>{zh ? "PowerPoint · 图及统计" : "PowerPoint · Plot + stats"}
    </button>
  );
  return <>
    {slide}
    {items.map(([mode, title, Icon, ready]) => {
      if (imageOnly && (mode === "text" || mode === "with-stats")) return null;
      const text = mode === "text" || mode === "channels";
      const format = group !== "copy" ? undefined : text ? "TSV"
        : mode === "vector" ? "SVG" : mode === "image" ? "PNG"
        : supportsSvgClipboard() ? "PNG + SVG" : "PNG";
      return (
        <button
          type="button"
          key={mode}
          role="menuitem"
          data-mode={mode}
          data-copy-format={format}
          aria-label={format ? title : undefined}
          aria-description={format}
          aria-keyshortcuts={mode === "image" ? "Control+C Meta+C" : undefined}
          title={mode === "image" ? (zh ? "复制 PNG 到 PowerPoint · Ctrl / ⌘ C" : "Copy PNG to PowerPoint · Ctrl / ⌘ C")
            : text ? copyHint : mode === "with-stats"
            ? (zh ? "复制图及统计为 PNG，浏览器支持时同时提供 SVG" : "Copy plot and statistics as PNG, plus SVG when supported")
            : mode === "caption" || mode === "pptx-caption"
            ? (zh ? "附样本显示名称和可见的图名、群体、事件数" : "Include sample display name and visible title, population and event count")
            : mode === "vector"
            ? (zh ? "SVG 和 PNG。支持时附带网页 EMF。需要文件请选「保存矢量 EMF」"
                  : "SVG and PNG. Web EMF where supported. Use Save vector EMF for a file.")
            : undefined}
          disabled={!ready}
          onClick={event => share(mode, text && event.shiftKey)}
          onKeyDown={event => {
            // Keyboard activation can generate a click without its modifiers.
            if (text && event.shiftKey && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
              share(mode, true);
            }
          }}
        >
          <Icon size={14} />
          {title}
        </button>
      );
    })}
    {group==="save" && <div className="plot-save-formats" role="group" aria-label={zh?"位图格式":"Bitmap formats"}>
      {(["jpeg","bmp","gif","tiff"] as const).map(mode=>
        <button type="button" key={mode} role="menuitem" data-mode={mode}
          title={(zh?"保存 ":"Save ")+mode.toUpperCase()}
          aria-label={(zh?"保存 ":"Save ")+mode.toUpperCase()}
          disabled={!image} onClick={()=>share(mode)}>{mode.toUpperCase()}</button>
      )}
    </div>}
  </>;
}

export function navigatePlotOutput(menu: HTMLElement, key: string) {
  const enabled = Array.from(menu.querySelectorAll<HTMLButtonElement>("button:enabled"));
  const current = enabled.indexOf(document.activeElement as HTMLButtonElement);
  const next = key === "Home" ? 0
    : key === "End" ? enabled.length - 1
    : current + (key === "ArrowDown" ? 1 : -1);
  enabled[(next + enabled.length) % enabled.length]?.focus();
}

export default function PlotShare({ zh, image, stats, channels, share, exportImages, imageOnly }: PlotShareProps) {
  const quick = zh ? "复制图像" : "Copy plot";
  const choices = (close:()=>void) => ({
    zh, image, stats, channels, imageOnly, caption: true,
    share: (mode: CopyMode, invertHeader?: boolean) => {
      close();
      share(mode, invertHeader);
    },
  });
  const label = exportImages
    ? (zh ? "复制或保存图像" : "Copy or save plot")
    : (zh ? "复制选项" : "Copy options");
  return (
    <>
      <button
        type="button"
        className={exportImages ? "plot-copy-now" : "plot-copy-now pr-copy"}
        title={exportImages ? (zh ? "复制图像到 PowerPoint" : "Copy plot to PowerPoint") : quick}
        aria-label={quick}
        disabled={!image}
        onClick={() => share("image")}
      >
        <ClipboardCopy size={14} />
      </button>
      <ToolbarDropdown label={label} disabled={!image && !stats && !channels}>
        {close => <>
            <PlotOutputItems group="copy" {...choices(close)} />
            {exportImages && <>
              <button role="menuitem" className="px-save-one" disabled={!image} onClick={()=>{close();exportImages(true)}}>
                <FileDown size={14}/>{zh?"另存为图像…":"Save as image…"}
              </button>
              <button role="menuitem" className="px-open" disabled={!image} onClick={()=>{close();exportImages(false)}}>
                <Images size={14}/>{zh?"导出图…":"Export plots…"}
              </button>
              <PlotOutputItems group="save" {...choices(close)} />
            </>}
        </>}
      </ToolbarDropdown>
    </>
  );
}

export function ToolbarDropdown({
  label, disabled, children, triggerClass = "plot-copy-more", menuClass = "plot-share-menu",
}: {
  label: string;
  disabled: boolean;
  children: (close: () => void) => React.ReactNode;
  triggerClass?: string;
  menuClass?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!open) return;
    if (disabled) {
      setOpen(false);
      return;
    }
    const node = menu.current!,
      button = trigger.current!;
    const locate = () => {
      const rect = button.getBoundingClientRect();
      node.style.left =
        Math.max(4, Math.min(rect.left - 30, window.innerWidth - node.offsetWidth - 6)) + "px";
      node.style.top =
        Math.max(4, Math.min(rect.bottom + 3, window.innerHeight - node.offsetHeight - 6)) + "px";
    };
    locate();
    node.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    const leave = (e: Event) => {
      if (!node.contains(e.target as Node) && !button.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", leave, true);
    document.addEventListener("focusin", leave);
    window.addEventListener("resize", locate);
    window.addEventListener("scroll", locate, true);
    return () => {
      document.removeEventListener("pointerdown", leave, true);
      document.removeEventListener("focusin", leave);
      window.removeEventListener("resize", locate);
      window.removeEventListener("scroll", locate, true);
    };
  }, [open, disabled]);
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={triggerClass}
        title={label}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <ChevronDown size={12} />
      </button>
      {open &&
        createPortal(
          <div
            className={menuClass}
            role="menu"
            aria-label={label}
            ref={menu}
            onKeyDown={(e) => {
              if (copyPlotFromMenu(e)) return;
              e.stopPropagation();
              if (e.key === "Escape") {
                e.preventDefault();
                close();
                return;
              }
              if (e.key === "Tab") {
                close();
                return;
              }
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
              e.preventDefault();
              navigatePlotOutput(e.currentTarget, e.key);
            }}
          >
            {children(close)}
          </div>,
          trigger.current?.closest("dialog[open]") ?? document.body,
        )}
    </>
  );
}
