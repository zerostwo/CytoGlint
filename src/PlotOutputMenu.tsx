import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, ClipboardCopy, FileDown } from "lucide-react";
import { navigatePlotOutput, PlotOutputItems, type PlotShareProps } from "./PlotShare";
import { copyPlotFromMenu } from "./plot-output-key";
import { outputPosition } from "./plot-output-position";
import { useSubmenuHover } from "./plot-submenu";

type Group = "copy" | "save";
type Open = { group: Group; focus: "first" | "last" | "hover" };
type Props = PlotShareProps & { siblingOpen?: boolean; studio?: boolean; shortcut?: boolean; fit: boolean; saveAs?: () => void; close: () => void };

export default function PlotOutputMenu({ close, saveAs, studio, shortcut, siblingOpen, ...items }: Props) {
  const { zh, image, stats, channels, share } = items;
  const [open, show] = useState<Open>();
  const row = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();
  const {cancel: cancelHover, schedule} = useSubmenuHover();

  useLayoutEffect(() => {
    if (siblingOpen) show(undefined);
  }, [siblingOpen]);

  // Keep the fixed popup inside the plot menu's DOM for its outside-click
  // handler, without clipping it to the scrollable parent.
  useLayoutEffect(() => {
    if (!open) return;
    const menu = popup.current!;
    const button = row.current!.querySelector<HTMLButtonElement>('[data-plot-more="' + open.group + '"]')!;
    const anchor = button.parentElement!;
    const panel = anchor.closest(studio ? ".gm-menu" : ".plot-menu")!;
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const container = panel.getBoundingClientRect();
      if (a.bottom <= container.top || a.top >= container.bottom || button.disabled) {
        show(undefined);
        return;
      }
      const { left, top, maxHeight } = outputPosition(
        a, menu.offsetWidth, menu.scrollHeight + 2, innerWidth, innerHeight, open.group === "save", studio,
      );
      Object.assign(menu.style, { left: left + "px", top: top + "px", maxHeight: maxHeight + "px" });
    };
    const outside = (event: Event) => {
      if (!anchor.contains(event.target as Node)) {
        cancelHover();
        show(undefined);
      }
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "ArrowLeft") return;
      event.preventDefault();
      event.stopPropagation();
      show(undefined);
      button.focus({preventScroll: true});
    };
    place();
    if (open.focus !== "hover") {
      const choices = menu.querySelectorAll<HTMLButtonElement>("button:enabled");
      const last = open.focus === "last";
      choices[last ? choices.length - 1 : 0]?.focus({preventScroll: true});
      menu.scrollTop = last ? menu.scrollHeight : 0;
    }
    window.addEventListener("resize", place);
    panel.addEventListener("scroll", place);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("resize", place);
      panel.removeEventListener("scroll", place);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", key, true);
    };
  }, [open, image, stats, channels, studio]);

  function split(group: Group) {
    const copy = group === "copy";
    const expanded = open?.group === group;
    const label = copy ? (zh ? "复制选项" : "Copy options") : (zh ? "保存格式" : "Save format");
    const quick = copy ? (zh ? "复制图像" : "Copy plot") : (zh ? "另存为…" : "Save as…");
    const disabled = !image && (!copy || !(stats || channels));
    return (
      <span className="plot-output-split" onPointerEnter={expanded ? cancelHover : undefined}
        onPointerLeave={() => {
          if (expanded && open.focus === "hover") schedule(() => show(undefined));
        }}>
        <button
          type="button"
          role={items.fit ? "menuitem" : undefined}
          data-plot-quick={copy ? "image" : "save"}
          aria-keyshortcuts={copy ? "Control+C Meta+C" : undefined}
          onKeyDown={event => {
            if (event.key !== "ArrowRight" || disabled) return;
            event.preventDefault();
            event.stopPropagation();
            cancelHover();
            show({group, focus: "first"});
          }}
          disabled={!image}
          title={copy ? (zh ? "复制 PNG 到 PowerPoint · Ctrl / ⌘ C" : "Copy PNG to PowerPoint · Ctrl / ⌘ C") : (zh ? "另存为图像…" : "Save as image…")}
          onClick={() => {
            if (!copy && !saveAs) return show({group, focus: "first"});
            close();
            if (copy) share("image");
            else saveAs?.();
          }}
        >
          {copy ? <ClipboardCopy size={14}/> : <FileDown size={14}/>}
          {studio && !copy ? (zh ? "另存为图像…" : "Save as image…") : quick}
          {copy && shortcut && <kbd aria-hidden="true">Ctrl/⌘ C</kbd>}
        </button>
        <button
          type="button"
          role={items.fit ? "menuitem" : undefined}
          data-plot-more={group}
          title={label}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          disabled={disabled}
          onPointerEnter={event => {
            if (event.pointerType !== "mouse" || disabled || expanded) return;
            schedule(() => show({group, focus: "hover"}));
          }}
          onPointerLeave={cancelHover}
          onClick={() => {
            cancelHover();
            show(expanded && open.focus !== "hover" ? undefined : {group, focus: "first"});
          }}
          onKeyDown={event => {
            if (!["ArrowUp", "ArrowDown", "ArrowRight"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            cancelHover();
            show({group, focus: event.key === "ArrowUp" ? "last" : "first"});
          }}
        >
          {studio ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}
        </button>
        {expanded && (
          <div
            id={id}
            ref={popup}
            className="plot-output-menu"
            role="menu"
            aria-label={label}
            onKeyDown={event => {
              if (copy && copyPlotFromMenu(event)) return;
              event.stopPropagation();
              if (event.key === "Tab") {
                row.current?.querySelector<HTMLButtonElement>('[data-plot-more="' + group + '"]')?.focus();
                show(undefined);
              } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                navigatePlotOutput(event.currentTarget, event.key);
              }
            }}
          >
            {/* Only workspace plots supply a save-as target and a tile caption. */}
            <PlotOutputItems {...items} caption={!!saveAs} group={group} share={(mode, invert) => {
              close();
              share(mode, invert);
            }} />
          </div>
        )}
      </span>
    );
  }
  return <div className={studio ? "plot-output studio-output" : "plot-output"} ref={row} onClick={event => event.stopPropagation()}>
    {split("copy")}
    {split("save")}
  </div>;
}
