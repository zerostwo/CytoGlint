import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type MouseEvent,
  type HTMLAttributes,
} from "react";
import { Copy, ClipboardPaste, Tags } from "lucide-react";
import type { Sample } from "./types";
import type { LocalNotes } from "./sample-details";
import { maxValue } from "./sample-annotations";
import {
  bounds,
  contains,
  copyCells,
  gridValue,
  pasteCells,
  readCells,
  workingColumns,
  type Cell,
  type Rect,
  type Statistics,
} from "./keyword-grid";
import { formatNumber } from "./display-number";
import "./styles/KeywordGrid.css";

type Props = {
  samples: Sample[];
  draft: Map<string, LocalNotes>;
  update: (next: Map<string, LocalNotes>) => void;
  zh: boolean;
  disabled: boolean;
  columns?: string[];
  clearColumn?: () => void;
  headerProps?: (key: string, statistic: boolean) => HTMLAttributes<HTMLTableCellElement>;
  statistics?: Statistics;
  onKeywords?: (ids: string[]) => void;
  leading?: { headers: ReactNode; checked: (s: Sample) => boolean; render: (s: Sample) => ReactNode };
};
type Selection = { start: Cell; end: Cell };
type Menu = { x: number; y: number; cells?: Rect; ids: string[] };

// Work List and its nested keyword editor can both be open. Keep a single
// transient copy while either is mounted. A native copy elsewhere invalidates
// it, even if the newly copied text is identical to a grid value.
let openGrids = 0;
// Preserve provenance only while a grid is mounted. External spreadsheets
// still supply plain text. Work-list sample names are not keyword values.
let lastCopy: ReturnType<typeof copyCells> | { names: true; text: string } | undefined;
export function markNameCopy(text: string) {
  if (openGrids) lastCopy = { names: true, text };
}
export function wrongWorkColumn(text: string, destination: "name" | "keyword") {
  return !!lastCopy && ("names" in lastCopy) !== (destination === "name") &&
    lastCopy.text.replace(/\r\n?/g, "\n") === text.replace(/\r\n?/g, "\n");
}
const clearCopy = () => {
  lastCopy = undefined;
};

export default function KeywordGrid(props: Props) {
  useLayoutEffect(() => {
    if (++openGrids === 1) document.addEventListener("copy", clearCopy, true);
    return () => {
      if (--openGrids === 0) {
        document.removeEventListener("copy", clearCopy, true);
        clearCopy();
      }
    };
  }, []);
  const ids = props.samples.map((s) => s.id);
  const columns = props.columns ?? workingColumns(ids, props.draft);
  // Row order changes when the user checks a sample or changes plate direction.
  // Never carry an ordinal selection into a different set of rows or columns.
  return <Sheet {...props} ids={ids} columns={columns} key={JSON.stringify([ids, columns, props.statistics?.start])} />;
}

function Sheet({
  samples,
  draft,
  update,
  disabled,
  zh,
  columns,
  statistics,
  ids,
  leading,
  onKeywords,
  headerProps,
  clearColumn,
}: Props & { columns: string[]; ids: string[] }) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const grid = { ids, columns, draft, statistics };
  const linked = (col: number) => !!statistics && col >= statistics.start;
  const loading = (box: Rect) => linked(box.right) && statistics?.pending;
  const readOnly = l("Statistics are read-only.", "统计关键字为只读。");
  const [selection, select] = useState<Selection>();
  const box = selection && bounds(selection.start, selection.end);
  const [copied, setCopied] = useState<Rect>();
  const [pasted, setPasted] = useState<Rect>();
  const [menu, setMenu] = useState<Menu>();
  const [error, setError] = useState("");
  const [editing, edit] = useState<{ at: Cell; original: Props["draft"] }>();
  const root = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const current = useRef(false);
  useLayoutEffect(() => {
    current.current = true;
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener("mouseup", stop);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("mouseup", stop);
      window.removeEventListener("blur", stop);
      current.current = false;
    };
  }, []);
  const latest = useRef({ draft, disabled });
  useLayoutEffect(() => {
    latest.current = { draft, disabled };
    if (disabled) {
      edit(undefined);
      setMenu(undefined);
    }
  }, [draft, disabled]);
  useLayoutEffect(() => {
    const popup = menuRef.current;
    if (!menu || !popup) return;
    popup.style.left = Math.max(4, Math.min(menu.x, innerWidth - popup.offsetWidth - 6)) + "px";
    popup.style.top = Math.max(4, Math.min(menu.y, innerHeight - popup.offsetHeight - 6)) + "px";
    popup.querySelector<HTMLButtonElement>("button:enabled")?.focus({preventScroll:true});
    const outside = (e: Event) => {
      if (!(e.target as Element).closest(".kg-menu")) setMenu(undefined);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [menu]);
  const show = (e: MouseEvent, ids: string[], cells?: Rect) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled)
      setMenu({
        x: e.clientX,
        y: e.clientY,
        ids,
        cells,
      });
  };
  const choose = (p: Cell, extend = false) => {
    setMenu(undefined);
    setError("");
    setPasted(undefined);
    select((prev) => ({ start: extend && prev ? prev.start : p, end: p }));
  };
  const focus = (p: Cell) =>
    root.current?.querySelector<HTMLElement>('[data-kg="' + p.row + "-" + p.col + '"]')?.focus();
  const apply = (target: Rect, data: Parameters<typeof pasteCells>[2], paste: boolean) => {
    try {
      const { next, box: done } = pasteCells(grid, target, data);
      update(next);
      setError("");
      if (paste) {
        setPasted(done);
        select({ start: { row: done.top, col: done.left }, end: { row: done.bottom, col: done.right } });
      }
    } catch (e) {
      setPasted(undefined);
      const reason = (e as Error).message;
      if (reason === "statistic") return setError(readOnly);
      setError(
        reason === "columns"
          ? l("Paste into the same keyword columns.", "请粘贴到相同的关键字列。")
          : reason === "size"
            ? l("The copied range does not fit.", "复制区域与目标范围不匹配。")
            : reason === "value"
              ? l("Invalid text or over 1,024 characters.", "文本无效或超过 1,024 字符。")
              : reason === "limit"
                ? l("Too many keywords.", "关键字数量超限。")
                : l("Keyword conflict. Check the sample fields.", "关键字冲突，请检查样本字段。"),
      );
    }
  };
  const paste = (at: Rect, text: string) => {
    try {
      if (wrongWorkColumn(text, "keyword"))
        return setError(l("Paste sample names into the Name column.", "请将样本名粘贴到样本名列。"));
      apply(at, readCells(text, lastCopy && !("names" in lastCopy) ? lastCopy : undefined), true);
    } catch {
      setError(l("Clipboard text is empty or too large.", "剪贴板文本为空或过大。"));
    }
  };
  const mark = (at: Rect, data: ReturnType<typeof copyCells>) => {
    setCopied(at);
    lastCopy = data;
    setError("");
    setPasted(undefined);
  };
  const clipboard = async (at: Rect, write: boolean) => {
    setMenu(undefined);
    focus({ row: at.top, col: at.left });
    try {
      if (write) {
        const data = copyCells(grid, at);
        await navigator.clipboard.writeText(data.text);
        if (current.current) mark(at, data);
      } else {
        const text = await navigator.clipboard.readText();
        if (current.current && latest.current.draft === draft && !latest.current.disabled) paste(at, text);
      }
    } catch {
      setError(l("Clipboard unavailable. Use Ctrl/⌘ + C or V.", "无法访问剪贴板，请使用 Ctrl/⌘ + C 或 V。"));
    }
  };
  return (
    <>
      <div
        className={leading ? "pm-list-scroll kg-scroll" : "kg-scroll"}
        ref={root}
        onScroll={() => setMenu(undefined)}
        onFocusCapture={e => {
          const target = e.target as Element;
          if (target.closest(".kg-cell")) clearColumn?.();
          if (target.closest("[data-name-id], .kg-head")) {
            select(undefined);
            setCopied(undefined);
            setPasted(undefined);
            setError("");
          }
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") return;
          e.stopPropagation();
          if (e.key === "Escape" && (e.target as Element).closest('.kg-head[aria-selected="true"]')) {
            e.preventDefault();
            clearColumn?.();
          }
          if (e.key === "Escape" && (menu || selection)) {
            e.preventDefault();
            setMenu(undefined);
            select(undefined);
            setCopied(undefined);
            setPasted(undefined);
            setError("");
          }
        }}
      >
        <table className="kg-table">
          <thead>
            <tr>
              {leading?.headers ?? <th>{l("Sample · ID", "样本 · ID")}</th>}
              {columns.map((key, col) => (
                <th
                  className="kg-head"
                  data-statistic={linked(col) || undefined}
                  title={linked(col) ? key + " · " + readOnly : key}
                  key={col}
                  {...headerProps?.(key, linked(col))}
                >
                  {linked(col) && <span aria-label={l("Statistic", "统计")}>Σ </span>}{key}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {samples.map((sample, row) => (
              <tr
                key={sample.id}
                data-pm-id={leading ? sample.id : undefined}
                aria-selected={leading?.checked(sample)}
                onContextMenu={(e) => {
                  if (!onKeywords || e.target instanceof HTMLInputElement) return;
                  // A row command follows the checked rows. The cell menu below
                  // keeps its own rectangular selection, independent of checkboxes.
                  const scope = leading?.checked(sample)
                    ? samples.filter(leading.checked).map(s => s.id) : [sample.id];
                  show(e, scope);
                }}
              >
                {leading ? (
                  leading.render(sample)
                ) : (
                  <td title={sample.name + " · " + sample.id}>
                    {sample.name} · {sample.id}
                  </td>
                )}
                {columns.map((key, col) => {
                  const p = { row, col },
                    value = gridValue(grid, p);
                  const selected = contains(box, p),
                    active = editing?.at.row === row && editing.at.col === col;
                  const edge =
                    copied && contains(copied, p)
                      ? (row === copied.top ? "t" : "") +
                        (row === copied.bottom ? "b" : "") +
                        (col === copied.left ? "l" : "") +
                        (col === copied.right ? "r" : "")
                      : "";
                  const statistic = linked(col);
                  const ref = statistic ? draft.get(sample.id)?.statistics?.[key] : undefined;
                  const label = sample.name + " · " + sample.id + " · " + (statistic ? "Σ " : "") + key;
                  const title = ref ? [ref.table, ref.column, value || "—"].join(" · ") : value || label;
                  return (
                    <td
                      key={col}
                      className="kg-cell"
                      data-statistic={statistic || undefined}
                      aria-readonly={statistic || undefined}
                      data-kg={row + "-" + col}
                      data-selected={selected}
                      data-pasted={contains(pasted, p)}
                      data-edge={edge}
                      title={title}
                      aria-label={label}
                      aria-disabled={disabled}
                      tabIndex={disabled ? -1 : 0}
                      onMouseDown={(e) => {
                        if (disabled || active || e.button !== 0) return;
                        e.preventDefault();
                        e.currentTarget.focus();
                        dragging.current = true;
                        choose(p, e.shiftKey);
                      }}
                      onMouseEnter={(e) => {
                        if (dragging.current && !disabled && !editing && selection && e.buttons === 1)
                          choose(p, true);
                      }}
                      onDoubleClick={() => {
                        if (!disabled && !active && !statistic) {
                          choose(p);
                          edit({ at: p, original: draft });
                        }
                      }}
                      onContextMenu={(e) => {
                        e.stopPropagation();
                        if (active || disabled) return;
                        e.currentTarget.focus();
                        const at = selected && box ? box : bounds(p);
                        if (!selected) choose(p);
                        show(e, ids.slice(at.top, at.bottom + 1), at);
                      }}
                      onCopy={(e) => {
                        if (active || disabled) return;
                        const at = selected && box ? box : bounds(p);
                        e.preventDefault();
                        e.stopPropagation();
                        if (loading(at)) return;
                        const data = copyCells(grid, at);
                        e.clipboardData.setData("text/plain", data.text);
                        mark(at, data);
                      }}
                      onPaste={(e) => {
                        if (active || disabled) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (statistic) return setError(readOnly);
                        paste(selected && box ? box : bounds(p), e.clipboardData.getData("text/plain"));
                      }}
                      onKeyDown={(e) => {
                        if (active || disabled || ((e.ctrlKey || e.metaKey) && e.key === "Enter")) return;
                        if (e.key === "Enter" || e.key === "F2") {
                          e.preventDefault();
                          if (statistic) return;
                          choose(p);
                          edit({ at: p, original: draft });
                        } else if (e.key.startsWith("Arrow")) {
                          e.preventDefault();
                          const next = {
                            row: row + Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp"),
                            col: col + Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft"),
                          };
                          if (ids[next.row] && columns[next.col]) {
                            choose(next, e.shiftKey);
                            focus(next);
                          }
                        }
                      }}
                    >
                      {active ? (
                        <textarea
                          aria-label={label}
                          autoFocus
                          rows={1}
                          value={value}
                          maxLength={maxValue}
                          onFocus={(e) => e.currentTarget.select()}
                          onBlur={() => edit(undefined)}
                          onChange={(e) => apply(bounds(p), { values: [[e.target.value]] }, false)}
                          onKeyDown={(e) => {
                            if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing)
                              return;
                            e.stopPropagation();
                            if (e.nativeEvent.isComposing) return;
                            if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
                              e.preventDefault();
                              if (e.key === "Escape") {
                                update(editing.original);
                                setError("");
                              }
                              edit(undefined);
                              focus(p);
                            }
                          }}
                        />
                      ) : statistic ? (
                        value ? formatNumber(Number(value), Number.isInteger(Number(value)) ? 0 : 4)
                          : ref && statistics?.pending ? "…" : "—"
                      ) : (
                        value
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {menu && (
          <div
            className="kg-menu"
            ref={menuRef}
            role="menu"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setMenu(undefined);
                if (selection) focus(selection.end);
              } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                const actions = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
                const i = actions.indexOf(document.activeElement as HTMLButtonElement);
                actions[(i + (e.key === "ArrowUp" ? -1 : 1) + actions.length) % actions.length]?.focus();
              }
            }}
            style={{ left: menu.x, top: menu.y }}
            onMouseDown={(e) => e.preventDefault()}
          >
            {menu.cells && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  disabled={loading(menu.cells)}
                  onClick={() => void clipboard(menu.cells!, true)}
                >
                  <Copy size={13} />
                  {l("Copy", "复制")}<kbd>Ctrl C</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={linked(menu.cells.right)}
                  onClick={() => void clipboard(menu.cells!, false)}
                >
                  <ClipboardPaste size={13} />
                  {l("Paste", "粘贴")}<kbd>Ctrl V</kbd>
                </button>
              </>
            )}
            {onKeywords && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(undefined);
                  onKeywords(menu.ids);
                }}
              >
                <Tags size={13} />
                {l("Edit keywords", "编辑关键字")} · {menu.ids.length}
              </button>
            )}
          </div>
        )}
      </div>
      {error && (
        <div role="alert" className="kg-alert">
          {error}
        </div>
      )}
    </>
  );
}
