import { ClipboardCopy, Copy, Download, EyeOff, Pencil, SquareDashed, Trash2, X } from "lucide-react";
import { copyIncludesHeaders, isStatisticsCopy } from "./statistics-copy";
import { GateMenu, type GateMenuPoint } from "./GateManagerMenu";
import type { Label } from "./batch-data";
import type { GridSelection } from "./batch-grid";

type Action = () => void;

export default function BatchGridMenu({
  point, close, l, selection, withHeader, copy, selectAll, clear, csv, edit, duplicate, hide, remove, blockedReason,
}: {
  point: GateMenuPoint;
  close: Action;
  l: Label;
  selection?: GridSelection;
  withHeader: boolean;
  copy?: (headers: boolean) => void;
  selectAll?: Action;
  clear: Action;
  csv?: Action;
  edit?: Action;
  duplicate: Action;
  hide?: Action;
  remove?: Action;
  blockedReason?: string;
}) {
  const rows = selection?.kind === "rows";
  const columns = selection?.kind === "columns";
  const label = selection
    ? l("Copy selection", "复制选区") + " · " + selection.rows.size + " × " + selection.columns.size
    : l("Copy checked rows", "复制勾选行");
  const activate = (run?: Action) => {
    if (!run) return;
    close();
    point.trigger.focus({ preventScroll: true });
    run();
  };
  // This menu is portaled beside the grid. Its shortcuts cannot bubble to
  // the grid, so share the same actions and one-off header overrides here.
  const shortcut = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey) return;
    let action: Action | undefined;
    if (isStatisticsCopy(e)) action = copy && (() => copy(copyIncludesHeaders(withHeader, e)));
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") action = selectAll;
    else if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    else if (e.key === "F2" && columns) action = edit;
    else if (e.key === "Delete" && (rows || columns)) action = remove;
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) activate(action);
  };
  const item = (Icon: typeof Copy, title: string, run?: Action, key?: string) => (
    <button key={title} type="button" role="menuitem" disabled={!run}
      title={key === "Delete" && !run ? blockedReason : undefined} onClick={() => activate(run)}>
      <Icon size={13}/><span>{title}</span>{key && <kbd>{key}</kbd>}
    </button>
  );
  return (
    <GateMenu point={point} close={close} label={l("Statistical table", "跨样本统计表")}>
      <div className="bt-cell-menu" onKeyDown={shortcut}>
        <strong>{label}</strong>
        {[true, false].map(headers => item(ClipboardCopy,
          headers ? l("With headers", "含表头") : l("Without headers", "不含表头"),
          copy && (() => copy(headers)), headers === withHeader ? "Ctrl/⌘+C" : "Shift+C"))}
        {selection && item(Download, rows
          ? l("Highlighted rows · CSV", "高亮行 · CSV")
          : l("Selection · CSV", "选区 · CSV"), csv)}
        <hr/>
        {item(SquareDashed, l("Select all", "全选"), selectAll, "Ctrl/⌘+A")}
        {selection && item(X, l("Clear selection", "取消选区"), clear)}
        {columns && <>
          <hr/>
          {item(Pencil, l("Edit columns", "编辑列"), edit, "F2")}
          {item(Copy, l("Duplicate columns", "重复列"), duplicate)}
          {item(EyeOff, l("Hide columns", "隐藏列"), hide)}
        </>}
        {(rows || columns) && item(Trash2,
          rows ? l("Remove rows", "移除行") : l("Delete columns", "删除列"), remove, "Delete")}
      </div>
    </GateMenu>
  );
}
