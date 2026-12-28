import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type PointerEvent,
  type MouseEvent,
  type KeyboardEvent,
} from "react";
import {
  gridText,
  selectRange,
  type GridPoint,
  type GridSelection,
  type SourceItem,
  itemMime,
} from "./batch-grid";
import type { Column, Row, Label } from "./batch-data";
import { isStatisticsCopy } from "./statistics-copy";
import { batchPageSize, navigateBatch, type BatchCursor } from "./batch-navigation";
import { revealBatchCell, startBatchDrag } from "./batch-drag";
import type { GateMenuPoint } from "./GateManagerMenu";
import "./styles/BatchGrid.css";

type Pick = BatchCursor & { selection: GridSelection };
export function useBatchGrid(
  table: RefObject<HTMLElement | null>,
  rows: Row[],
  columns: Column[],
  l: Label,
  pending: boolean,
  message: (s: string) => void,
  page: number,
  setPage: (n: number) => void,
) {
  const [saved, save] = useState<Pick>();
  const [draft, preview] = useState<Pick>();
  const drag = useRef<ReturnType<typeof startBatchDrag> | null>(null);
  const reveal = useRef<GridPoint | null>(null);
  const [multiple, setMultiple] = useState(false);
  const tap = useRef<{ cell: HTMLElement; point: GridPoint } | undefined>(undefined);
  const [manual, showManual] = useState<string>();
  const [menu, openMenu] = useState<GateMenuPoint>();
  const closeMenu = useCallback(() => openMenu(undefined), []);
  const dismissManual = (event: React.SyntheticEvent<HTMLElement>) => {
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.closest("dialog")?.close();
    showManual(undefined);
    table.current?.focus({ preventScroll: true });
  };
  const copyId = useRef(0);
  const rowIds = rows.map((r) => r.id),
    colIds = columns.map((c) => c.id);
  const scope = JSON.stringify([rowIds, colIds]);
  const selection = (draft ?? saved)?.selection;
  const invalidate = () => {
    copyId.current++;
    showManual(undefined);
    message("");
  };
  const clear = () => {
    closeMenu();
    tap.current = undefined;
    drag.current?.finish(false);
    copyId.current++;
    showManual(undefined);
    save(undefined);
    reveal.current = null;
  };
  // Retain the original Shift anchor across page changes, but never across
  // filtering, sorting or a change to the displayed row or column identities.
  useLayoutEffect(() => {
    tap.current = undefined;
    save(undefined);
    showManual(undefined);
    return () => {
      copyId.current++;
      drag.current?.finish(false);
    };
  }, [scope]);
  useLayoutEffect(closeMenu, [scope, page, pending, closeMenu]);
  useLayoutEffect(
    () => () => {
      tap.current = undefined;
      drag.current?.finish(false);
      copyId.current++;
    },
    [page, pending],
  );
  useLayoutEffect(() => {
    if (!table.current) return;
    if (!reveal.current) table.current.scrollTop = 0;
  }, [page]);
  useLayoutEffect(() => {
    if (!table.current || !reveal.current) return;
    revealBatchCell(table.current, reveal.current);
    reveal.current = null;
  }, [saved, page]);
  const pick = ({ anchor, end }: BatchCursor, previous?: GridSelection, extend = false): Pick => ({
    anchor,
    end,
    selection: selectRange(rowIds, colIds, anchor, end, previous, extend),
  });
  const commit = (next: Pick) => {
    const { rows, columns } = next.selection;
    save(columns.size && (rows.size || !rowIds.length) ? next : undefined);
  };
  const rangeFrom = (origin: GridPoint, e: MouseEvent<HTMLElement>) => {
    const extend = e.shiftKey;
    const anchor = extend && saved?.anchor.kind === origin.kind ? saved.anchor : origin;
    const previous = multiple || e.ctrlKey || e.metaKey ? saved?.selection : undefined;
    return (end: GridPoint) => pick({ anchor, end }, previous, extend);
  };
  const down = (e: PointerEvent<HTMLElement>) => {
    tap.current = undefined;
    if (e.button !== 0 || !e.isPrimary || drag.current) return;
    const target = e.target as HTMLElement;
    if (target.closest("input")) {
      clear();
      return;
    }
    const cell = target.closest<HTMLElement>("[data-bt-col],[data-bt-row]");
    const host = table.current;
    if (!cell || !host?.contains(cell) || !columns.length) return;
    const th = cell.closest("th");
    const origin: GridPoint = {
      row: Number(cell.dataset.btRow ?? page * batchPageSize),
      column: Number(cell.dataset.btCol ?? 0),
      kind: th ? "columns" : cell.dataset.btCol === undefined ? "rows" : "cells",
    };
    // Let native scrolling and lower-header reordering start first. Only a
    // completed click on the same cell can retarget the selection.
    const reorder = th && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
      e.clientY >= th.getBoundingClientRect().top + th.offsetHeight / 2;
    if (e.pointerType === "touch" || reorder) {
      tap.current = { cell, point: origin };
      return;
    }
    const range = rangeFrom(origin, e);
    e.preventDefault();
    host.focus({ preventScroll: true });
    invalidate();
    drag.current = startBatchDrag(
      host,
      target,
      e.pointerId,
      e,
      origin,
      (point) => preview(range(point)),
      (accept, point) => {
        drag.current = null;
        if (accept) commit(range(point));
        preview(undefined);
      },
    );
    preview(range(origin));
  };
  const openSelectionMenu = (e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const trigger = table.current;
    if (!trigger || drag.current || pending) return;
    tap.current = undefined;
    trigger.focus({ preventScroll: true });
    openMenu({ trigger, x: e.clientX, y: e.clientY });
  };
  const context = (e: MouseEvent<HTMLElement>) => {
    if (e.defaultPrevented || drag.current || pending) return;
    // Checkboxes change the export set independently of the highlight.
    const target = e.target as HTMLElement;
    const cell = target.closest<HTMLElement>("td[data-bt-row]");
    if (!cell || target.closest("input")) return;
    const row = Number(cell.dataset.btRow);
    const column = Number(cell.dataset.btCol ?? 0);
    const wholeRow = cell.dataset.btCol === undefined;
    const inside = selection?.rows.has(rowIds[row]) &&
      (wholeRow ? selection.kind === "rows" : selection.columns.has(colIds[column]));
    if (!inside) {
      invalidate();
      const point: GridPoint = { row, column, kind: wholeRow ? "rows" : "cells" };
      commit(pick({ anchor: point, end: point }));
    }
    openSelectionMenu(e);
  };
  const selectedCols = selection?.kind === "columns" ? colIds.filter((id) => selection.columns.has(id)) : [];
  const selectedRows = selection?.kind === "rows" ? rowIds.filter((id) => selection.rows.has(id)) : [];
  const active = !!selection?.rows.size && !!selection.columns.size;
  async function write(text: string, count: string) {
    if (pending || drag.current) return;
    const id = ++copyId.current;
    try {
      await navigator.clipboard.writeText(text);
      if (id === copyId.current) message(l("Copied", "已复制") + " · " + count);
    } catch {
      if (id === copyId.current) showManual(text);
    }
  }
  function copy(headers: boolean) {
    if (!selection || pending || drag.current) return;
    const value = gridText(rows, columns, selection, headers);
    if (value) return write(value, selection.rows.size + " × " + selection.columns.size);
  }
  function key(e: KeyboardEvent, remove: () => void, copyTable: (e: KeyboardEvent) => void) {
    if (
      e.defaultPrevented ||
      e.nativeEvent.isComposing ||
      (e.target as Element).closest("input,textarea,select,[contenteditable]")
    )
      return;
    if (drag.current) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") drag.current.finish(false);
      return;
    }
    if (table.current === e.target && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
      e.preventDefault();
      e.stopPropagation();
      if (pending || e.repeat) return;
      const trigger = table.current;
      const bounds = trigger.getBoundingClientRect();
      const focus = trigger.querySelector("[data-bt-focus]")?.getBoundingClientRect();
      openMenu({
        trigger,
        x: focus ? Math.min(bounds.right, Math.max(bounds.left, focus.left)) : bounds.left,
        y: focus ? Math.min(bounds.bottom, Math.max(bounds.top, focus.bottom)) : bounds.top,
      });
    } else if (isStatisticsCopy(e)) {
      e.preventDefault();
      if (!e.repeat) copyTable(e);
    } else if (e.key === "Escape" && selection) {
      e.preventDefault();
      e.stopPropagation();
      clear();
    } else if (e.key === "Delete" && (selectedCols.length || selectedRows.length)) {
      e.preventDefault();
      e.stopPropagation();
      if (table.current === e.target) remove();
    } else if (!e.altKey && table.current === e.target) {
      const host = table.current;
      const height = host.querySelector("th")?.offsetHeight ?? 0;
      const step = Math.max(
        1,
        Math.floor((host.clientHeight - height) / (host.querySelector("td")?.offsetHeight || 23)),
      );
      const next = navigateBatch(
        saved,
        page,
        rows.length,
        columns.length,
        e.key,
        e.ctrlKey || e.metaKey,
        e.shiftKey,
        step,
      );
      if (!next) return;
      e.preventDefault();
      e.stopPropagation();
      invalidate();
      if (e.key.toLowerCase() !== "a" && e.key !== " ") {
        reveal.current = next.end;
        setPage(Math.floor(next.end.row / batchPageSize));
      }
      const extend = (multiple || e.ctrlKey || e.metaKey) && e.shiftKey && e.key !== " ";
      commit(pick(next, extend || (multiple && e.key === " ") ? saved?.selection : undefined, extend));
    }
  }
  const stop = (e: PointerEvent<HTMLElement>) => {
    if (e.type === "pointercancel") tap.current = undefined;
    if (drag.current?.pointer === e.pointerId) drag.current.finish(false);
  };
  return {
    selection,
    selectedCols,
    selectedRows,
    multiple,
    toggleMultiple() {
      setMultiple((v) => !v);
      table.current?.focus({ preventScroll: true });
    },
    clear,
    copy,
    key,
    active,
    write,
    manual,
    dismissManual,
    menu,
    openSelectionMenu,
    closeMenu,
    selectAll() {
      const all = navigateBatch(saved, page, rows.length, columns.length, "a", true, false, 1);
      if (all) {
        invalidate();
        commit(pick(all));
      }
    },
    dragging: !!draft,
    focus: (draft ?? saved)?.end,
    handlers: {
      onPointerDown: down,
      onContextMenu: context,
      onDragStartCapture() { tap.current = undefined; },
      onClick(e: MouseEvent<HTMLElement>) {
        const target = tap.current;
        tap.current = undefined;
        if (!target || !e.detail || !target.cell.contains(e.target as Node)) return;
        e.currentTarget.focus({ preventScroll: true });
        invalidate();
        commit(rangeFrom(target.point, e)(target.point));
      },
      onPointerMove(e: PointerEvent<HTMLElement>) {
        if (drag.current?.pointer === e.pointerId) drag.current.move(e);
      },
      onPointerUp(e: PointerEvent<HTMLElement>) {
        const current = drag.current;
        if (current?.pointer !== e.pointerId) return;
        current.move(e, true);
        current.finish(true);
      },
      onPointerCancel: stop,
      onLostPointerCapture: stop,
    },
  };
}

export function BatchSources({
  items,
  l,
  rowsFor,
  apply,
  removed,
  auto,
  toggle,
  all,
  columns,
}: {
  items: SourceItem[];
  l: Label;
  rowsFor: (item: SourceItem) => Row[];
  apply: (item: SourceItem, add: boolean) => void;
  removed: Set<string>;
  auto?: boolean;
  toggle: (checked: boolean) => void;
  all: (show: boolean) => void;
  columns: boolean;
}) {
  const [filter, search] = useState("");
  const list = items.filter((i) => i.name.toLowerCase().includes(filter.toLowerCase().trim()));
  return (
    <aside className="bt-sources">
      <div>
        <button onClick={() => all(true)}>{l("Show all", "显示全部")}</button>
        <button onClick={() => all(false)}>{l("Clear rows", "清空行")}</button>
      </div>
      {auto !== undefined && (
        <label
          title={l(
            "Also applies when reopening a view or loading settings after appending samples",
            "追加样本后，重新打开视图或恢复配置时也生效",
          )}
        >
          <input type="checkbox" checked={auto} onChange={(e) => toggle(e.target.checked)} />
          {l("Auto-add new rows", "自动添加新行")}
        </label>
      )}
      <input
        type="search"
        aria-label={l("Search sources", "搜索来源")}
        placeholder={l("Search sources", "搜索来源")}
        value={filter}
        onChange={(e) => search(e.target.value)}
      />
      <small>{l("Drag to table or double-click", "拖入表格或双击添加")}</small>
      <div className="bt-item-list">
        {[...new Set(list.map((it) => it.section))].map((section) => (
          <details key={section} open>
            <summary>{section}</summary>
            {list
              .filter((item) => item.section === section)
              .map((item) => {
                const createsColumn = columns && "gate" in item;
                const rows = createsColumn ? [] : rowsFor(item);
                const count = rows.filter((r) => !removed.has(r.id)).length;
                return (
                  <div key={item.id}>
                    {createsColumn ? (
                      <button
                        title={l("Add parent % column", "添加占父群 % 列")}
                        onClick={() => apply(item, true)}
                      >
                        +
                      </button>
                    ) : (
                      <input
                        type="checkbox"
                        aria-label={item.name}
                        checked={!!rows.length && count === rows.length}
                        disabled={!rows.length}
                        ref={(n) => {
                          if (n) n.indeterminate = count > 0 && count < rows.length;
                        }}
                        onChange={(e) => apply(item, e.target.checked)}
                      />
                    )}
                    <button
                      title={item.name}
                      data-bt-item={item.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(itemMime, item.id);
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onDoubleClick={() => apply(item, true)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") apply(item, true);
                      }}
                    >
                      {item.name}
                    </button>
                  </div>
                );
              })}
          </details>
        ))}
      </div>
    </aside>
  );
}
