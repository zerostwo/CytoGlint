import { Settings, X } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import TablePreferences, { TableDefaultsContext, UpdateTableDefaultsContext } from "./TablePreferences";
import { cleanTableDefaults, type TableDefaults } from "./table-defaults";
import type { Column } from "./batch-data";
import "./styles/BatchTableOptions.css";

type TableLayout = { zh: boolean; columns: Column[]; saved: boolean };

export default function BatchTableOptions({ zh, columns, saved }: TableLayout) {
  const update = useContext(UpdateTableDefaultsContext);
  const defaults = useContext(TableDefaultsContext);
  const [open, setOpen] = useState(false);
  if (!update) return null;
  const title = zh ? "统计表选项" : "Statistical table options";
  return (
    <>
      <button type="button" className="bt-options" aria-haspopup="dialog"
        title={title} aria-label={title} onClick={() => setOpen(true)}>
        <Settings size={14} />
      </button>
      {open && createPortal(
        <OptionsDialog title={title} zh={zh} columns={columns} saved={saved} initial={defaults ?? {}} save={update}
          close={() => setOpen(false)} />,
        document.body,
      )}
    </>
  );
}

function OptionsDialog({ title, zh, columns, saved, initial, save, close }: TableLayout & {
  title: string;
  initial: TableDefaults;
  save: (defaults: TableDefaults) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, change] = useState<TableDefaults>();
  const checked = draft && cleanTableDefaults(draft);
  const invalid = !!draft && !checked;
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  // The table underneath can itself belong to an open report. Escape only
  // cancels this draft, even when React propagates the event across portals.
  return (
    <dialog ref={dialog} className="ff-preferences ff-format-dialog bt-options" aria-label={title}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => e.stopPropagation()}
      onClose={(e) => { e.stopPropagation(); close(); }}>
      <header>
        <strong>{title}</strong>
        <button type="button" aria-label={zh ? "关闭" : "Close"} onClick={() => dialog.current?.close()}>
          <X size={17} />
        </button>
      </header>
      <TablePreferences zh={zh} value={draft ?? initial} change={change} invalid={invalid}
        columns={columns} saved={saved} />
      <footer>
        <span>{zh ? "仅应用于此浏览器" : "Applies to this browser"}</span>
        <button type="button" disabled={invalid} onClick={() => {
          if (checked) save(checked);
          dialog.current?.close();
        }}>{zh ? "完成" : "Done"}</button>
      </footer>
    </dialog>
  );
}
