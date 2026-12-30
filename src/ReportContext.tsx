import { ChevronRight, type LucideIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { placePlotSubmenu, useSubmenuHover } from "./plot-submenu";

export type ReportPoint = { left: number; top: number; x: number; y: number; item?: string };
export function reportPoint(e: MouseEvent<HTMLElement>, width: number, item?: string) {
  const box = e.currentTarget.getBoundingClientRect();
  return {
    left: e.clientX,
    top: e.clientY,
    x: Math.round(((e.clientX - box.left) * width) / box.width),
    y: Math.round(((e.clientY - box.top) * width) / box.width),
    item,
  };
}
type Entry = {
  name: string;
  icon?: LucideIcon;
  disabled?: boolean;
  expand?: boolean;
  initial?: boolean;
  shortcut?: string;
  checked?: boolean;
  id?: string;
} & ({ action: () => void; submenu?: never } | { submenu: () => Entry[]; action?: never });

export default function ReportContext({
  point,
  close,
  groups,
  parentShortcuts,
  history,
  viewport = false,
  back,
  paired = false,
  trigger,
}: {
  point: ReportPoint;
  close: () => void;
  groups: Entry[][];
  parentShortcuts?: Entry[];
  history?: (redo: boolean) => void;
  viewport?: boolean;
  back?: () => void;
  paired?: boolean;
  trigger?: HTMLButtonElement;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const popupId = useId();
  const {schedule, cancel} = useSubmenuHover();
  // Only the live plot provides child choices. Other report commands still
  // require an explicit click or key, even when they navigate to another page.
  const [branch, show] = useState<{name:string; button:HTMLButtonElement; focus:boolean}>();
  const child = branch && groups.flat().find(entry => entry.name === branch.name)?.submenu;
  useLayoutEffect(() => {
    if (!branch || !popup.current) return;
    const root = menu.current!, node = popup.current;
    const place = () => {
      if (!placePlotSubmenu(root, branch.button, node)) show(undefined);
    };
    place();
    const selected = node.querySelector<HTMLButtonElement>("button[data-initial]:enabled") ??
      node.querySelector<HTMLButtonElement>("button:enabled");
    if (branch.focus) selected?.focus({preventScroll:true});
    if (selected) selected.scrollIntoView({block:"nearest"});
    root.addEventListener("scroll", place);
    return () => {
      root.removeEventListener("scroll", place);
    };
  }, [branch]);
  useLayoutEffect(() => {
    const node = menu.current!;
    const d = node.closest("dialog")!;
    const rect = viewport
      ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
      : d.getBoundingClientRect();
    node.style.maxWidth = Math.max(1,rect.right-rect.left-10) + "px";
    node.style.maxHeight = "min(70dvh, 380px, " + Math.max(1,rect.bottom-rect.top-10) + "px)";
    node.style.left = Math.max(rect.left + 4, Math.min(point.left, rect.right - node.offsetWidth - 5)) + "px";
    node.style.top = Math.max(rect.top + 4, Math.min(point.top, rect.bottom - node.offsetHeight - 5)) + "px";
    const initial = node.querySelector<HTMLButtonElement>("button[data-initial]:enabled");
    (initial ?? node.querySelector<HTMLButtonElement>("button:enabled"))?.focus({ preventScroll: true });
    if (initial) initial.scrollIntoView({block:"nearest"});
    const dismiss = (e: Event) => {
      if (!node.contains(e.target as Node) && !trigger?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("resize", close);
    // Selecting an item adds a toolbar and may scroll the report as this menu opens.
    // Ignore that initial layout scroll, then dismiss on subsequent outside scrolling.
    const frame = requestAnimationFrame(() => document.addEventListener("scroll", dismiss, true));
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", dismiss, true);
    };
  }, [point]);
  const commands = (group:Entry[]) => group.map(({ name, icon: Icon, disabled, action, expand, checked, id, initial, shortcut, submenu }) => (
    <button
      role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked}
      data-shortcut={shortcut}
      aria-keyshortcuts={shortcut?.startsWith("Ctrl+")
        ? shortcut.replace("Ctrl", "Control") + " " + shortcut.replace("Ctrl", "Meta") : shortcut}
      key={id ?? name}
      aria-haspopup={expand || submenu ? "menu" : undefined}
      aria-expanded={submenu && branch?.name === name}
      aria-controls={submenu && branch?.name === name ? popupId : undefined}
      onPointerEnter={!submenu && !branch ? undefined : e => {
        if (e.pointerType !== "mouse" || popup.current?.contains(e.currentTarget)) return;
        const button = e.currentTarget;
        if (submenu && !disabled) schedule(() => show({name,button,focus:false}));
        else if (branch) schedule(() => show(undefined));
      }}
      onPointerLeave={submenu || branch ? cancel : undefined}
      data-initial={initial || undefined}
      disabled={disabled}
      onClick={e => {
        cancel();
        if (submenu) return show({name,button:e.currentTarget,focus:true});
        if (checked === undefined) close();
        action();
      }}
    >
      {checked !== undefined && <span className="report-choice" aria-hidden>{checked ? "✓" : ""}</span>}
      {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
      {Icon && <Icon size={13} aria-hidden style={{ verticalAlign: "middle", marginInlineEnd: 7 }} />}
      {name}{(expand || submenu) && <ChevronRight size={14} aria-hidden style={{float:"right"}}/>}
    </button>
  ));
  return (
    <div
      role="menu"
      ref={menu}
      className="report-context report-actions"
      data-paired={paired || undefined}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.nativeEvent.isComposing ||
          (e.target as Element).closest("input,textarea,select,[contenteditable]")) return;
        if (history && !e.altKey && (e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          close();
          history(e.shiftKey || e.key.toLowerCase() === "y");
          return;
        }
        // Once the context menu owns focus, dispatch its advertised shortcuts
        // here, using the same item and paste position as a pointer click.
        if (!e.altKey && !e.shiftKey) {
          const key = (e.ctrlKey || e.metaKey) ? "Ctrl+" + e.key.toUpperCase() : e.key;
          const button = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-shortcut]"))
            .find(b => b.dataset.shortcut === key);
          // Object submenus replace their parent in the DOM. They may retain
          // its commands, including the right-click paste coordinates.
          const inherited = !button && parentShortcuts?.find(entry => entry.shortcut === key);
          if (button || inherited) {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) {
              if (button && !button.disabled) button.click();
              else if (inherited && !inherited.disabled) {
                close();
                inherited.action?.();
              }
            }
            return;
          }
        }
        cancel();
        if (branch && (e.key === "Escape" || e.key === "ArrowLeft")) {
          e.preventDefault();
          e.stopPropagation();
          show(undefined);
          branch.button.focus({preventScroll:true});
          return;
        }
        const current = (e.target as HTMLElement).closest<HTMLElement>('[role=menu]') ?? menu.current!;
        const buttons = Array.from(current.querySelectorAll<HTMLButtonElement>("button:enabled"))
          .filter(b => b.closest('[role=menu]') === current);
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "Escape") close();
        else if (e.key === "ArrowLeft" && back) back();
        else if (e.key === "ArrowRight" && buttons[i]?.hasAttribute("aria-haspopup")) buttons[i].click();
        else if (e.key === "Home") buttons[0]?.focus();
        else if (e.key === "End") buttons.at(-1)?.focus();
        else if (e.key === "ArrowUp" || e.key === "ArrowDown")
          buttons[(i + buttons.length + (e.key === "ArrowUp" ? -1 : 1)) % buttons.length]?.focus();
        else if (e.key === "Tab") {
          close();
          return;
        } else return;
        e.stopPropagation();
        e.preventDefault();
      }}
    >
      {child && <div ref={popup} role="menu" id={popupId} aria-label={branch?.name}
        className="report-context report-actions" onPointerEnter={cancel}>
        {commands(child())}
      </div>}
      {groups
        .filter((g) => g.length)
        .map((group, i) => (
          <div key={i} role="group">
            {commands(group)}
          </div>
        ))}
    </div>
  );
}
