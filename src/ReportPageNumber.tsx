import { useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { parsePageIndex } from "./report-navigation";

type Props = { page: number; count: number; zh: boolean; jump: (page: number) => void };

export default function ReportPageNumber({page, count, zh, jump}: Props) {
  const [editing, edit] = useState(false);
  const [value, setValue] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = zh ? "跳转到页" : "Go to page";
  const first = zh ? "首页" : "First page", last = zh ? "末页" : "Last page";
  const index = parsePageIndex(value, count);

  useLayoutEffect(() => {
    if (!editing) return;
    const node = dialog.current!;
    node.showModal();
    field.current?.focus({preventScroll: true});
    field.current?.select();
    return () => node.close();
  }, [editing]);

  function finish(destination?: number) {
    dialog.current?.close();
    edit(false);
    if (destination === undefined) trigger.current?.focus({preventScroll: true});
    else jump(destination);
  }
  const turn = (label: string, to: number, Icon: typeof ChevronLeft) => (
    <button type="button" aria-label={label} title={label}
      disabled={to < 0 || to >= count || to === page} onClick={() => jump(to)}>
      <Icon size={13} aria-hidden/>
    </button>
  );
  return <>
    <span className="report-page-nav" data-edges={count > 2}>
      {count > 2 && turn(first, 0, ChevronsLeft)}
      {turn(zh ? "上页" : "Previous page", page - 1, ChevronLeft)}
      <button type="button" ref={trigger} className="report-page-index" aria-live="polite"
        title={title} aria-label={title + " · " + (page + 1) + " / " + count}
        aria-haspopup="dialog" aria-expanded={editing} disabled={count < 2}
        onClick={() => {setValue(String(page + 1)); edit(true);}}>
        {page + 1} / {count}
      </button>
      {turn(zh ? "下页" : "Next page", page + 1, ChevronRight)}
      {count > 2 && turn(last, count - 1, ChevronsRight)}
    </span>
    {editing && <dialog ref={dialog} className="report-page-jump" aria-label={title}
      onCancel={e => {e.preventDefault(); e.stopPropagation(); finish();}}>
      <strong>{title}</strong>
      <div>
        <button type="button" title={first} aria-label={first} disabled={!page} onClick={() => finish(0)}>
          <ChevronsLeft size={14} aria-hidden/>
        </button>
        <input ref={field} type="text" inputMode="numeric" autoComplete="off"
          value={value} aria-label={zh ? "页码" : "Page number"} aria-invalid={index === undefined}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.stopPropagation();
            if (index !== undefined) finish(index);
          }}/>
        <span> / {count}</span>
        <button type="button" title={last} aria-label={last} disabled={page + 1 === count}
          onClick={() => finish(count - 1)}><ChevronsRight size={14} aria-hidden/></button>
      </div>
      <div>
        {index === undefined && <span role="alert">1 – {count}</span>}
        <button type="button" onClick={() => finish()}>{zh ? "取消" : "Cancel"}</button>
        <button type="button" className="report-page-go" disabled={index === undefined}
          onClick={() => finish(index)}>{zh ? "跳转" : "Go"}</button>
      </div>
    </dialog>}
  </>;
}
