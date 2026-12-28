import type { LucideIcon } from "lucide-react";
import { useLayoutEffect, useRef, type MouseEvent } from "react";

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
  action: () => void;
  disabled?: boolean;
  expand?: boolean;
  initial?: boolean;
  shortcut?: string;
  checked?: boolean;
  id?: string;
};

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
    // Selecting an item adds a toolbar and may scroll the report as this menu opens.
    // Ignore that initial layout scroll, then dismiss on subsequent outside scrolling.
    const frame = requestAnimationFrame(() => document.addEventListener("scroll", dismiss, true));
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("scroll", dismiss, true);
    };
  }, [point]);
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
                inherited.action();
              }
            }
            return;
          }
        }
        const buttons = Array.from(menu.current!.querySelectorAll<HTMLButtonElement>("button:enabled"));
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
      {groups
        .filter((g) => g.length)
        .map((group, i) => (
          <div key={i} role="group">
            {group.map(({ name, icon: Icon, disabled, action, expand, checked, id, initial, shortcut }) => (
              <button
                role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked={checked}
                data-shortcut={shortcut}
                aria-keyshortcuts={shortcut?.startsWith("Ctrl+")
                  ? shortcut.replace("Ctrl", "Control") + " " + shortcut.replace("Ctrl", "Meta") : shortcut}
                key={id ?? name}
                aria-haspopup={expand ? "menu" : undefined}
                data-initial={initial || undefined}
                disabled={disabled}
                onClick={() => {
                  if (checked === undefined) close();
                  action();
                }}
              >
                {checked !== undefined && <span className="report-choice" aria-hidden>{checked ? "✓" : ""}</span>}
                {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
                {Icon && <Icon size={13} aria-hidden style={{ verticalAlign: "middle", marginInlineEnd: 7 }} />}
                {name}{expand && <span aria-hidden style={{float:"right"}}>›</span>}
              </button>
            ))}
          </div>
        ))}
    </div>
  );
}
