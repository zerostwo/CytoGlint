import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { navigatePlotOutput } from "./PlotShare";
import { placePlotSubmenu, useSubmenuHover } from "./plot-submenu";

// Spectrum plots use the image-only menu. Keep the flyout in its DOM so the
// menu's outside-click and blur handlers also recognise its controls.
export default function SpectrumPlotType({label, disabled, children}: {
  label: string;
  disabled: boolean;
  children: React.ReactNode;
}) {
  const id = useId();
  const [open, show] = useState<"hover" | "focus">();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const hover = useSubmenuHover();
  useLayoutEffect(() => {
    if (!open) return;
    const popup = menu.current!;
    const trigger = button.current!;
    const parent = trigger.closest<HTMLElement>(".gm-menu")!;
    const place = () => {
      if (!placePlotSubmenu(parent, trigger, popup)) show(undefined);
    };
    place();
    if (open === "focus") popup.querySelector<HTMLButtonElement>("button:enabled")?.focus({preventScroll:true});
    const track = (event: PointerEvent) => {
      if (open !== "hover" || event.pointerType !== "mouse") return;
      const target = event.target as Node;
      hover.cancel();
      if (!trigger.contains(target) && !popup.contains(target)) hover.schedule(() => show(undefined));
    };
    parent.addEventListener("pointermove", track);
    parent.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    return () => {
      hover.cancel();
      parent.removeEventListener("pointermove", track);
      parent.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
    };
  }, [open]);
  const enter = () => {
    hover.cancel();
    show("focus");
  };
  return <div style={{display:"contents"}}
    onPointerLeave={hover.cancel}
    onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget)) show(undefined);
    }}
    onKeyDown={e => {
      hover.cancel();
      if (open && (e.key === "ArrowLeft" || e.key === "Escape")) {
        e.preventDefault();
        e.stopPropagation();
        show(undefined);
        button.current?.focus({preventScroll:true});
      } else if (e.target === button.current && e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        enter();
      } else if (menu.current?.contains(e.target as Node) && ["ArrowUp","ArrowDown","Home","End"].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        navigatePlotOutput(menu.current, e.key);
      }
    }}>
    <button ref={button} type="button" role="menuitem" aria-haspopup="menu" disabled={disabled}
      aria-expanded={!!open} aria-controls={open ? id : undefined} data-open="spectrum-type"
      onClick={enter} onPointerEnter={e => {
        if (!disabled && e.pointerType === "mouse" && !open) hover.schedule(() => {
          button.current?.focus({preventScroll:true});
          show("hover");
        });
      }}>
      <span/><span>{label}</span><ChevronRight size={14}/>
    </button>
    {open && <div ref={menu} id={id} className="gm-menu" role="menu" aria-label={label}>
      {children}
    </div>}
  </div>;
}
