import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Label } from "./batch-data";

type Kind = "statistics" | "formula";

export default function BatchColumnTabs({ l, active, select, close, statistics, formula }: {
  l: Label;
  active: Kind;
  select: (next: Kind) => void;
  close: () => void;
  statistics: ReactNode;
  formula: ReactNode;
}) {
  const id = useId();
  const buttons = useRef<Partial<Record<Kind, HTMLButtonElement | null>>>({});
  const focus = useRef(false);
  const [first] = useState(active);
  const [visited, setVisited] = useState(false);
  useLayoutEffect(() => {
    if (first !== active) setVisited(true);
    if (focus.current) buttons.current[active]?.focus();
    focus.current = false;
  }, [active, first]);
  const kinds = ["statistics", "formula"] as const;
  return <div className="bt-column-editor">
    <div className="bt-column-tabs" role="tablist" aria-label={l("Add columns", "添加列")}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        const next = event.key === "Home" ? kinds[0] : event.key === "End" ? kinds[1]
          : event.key === "ArrowRight" || event.key === "ArrowLeft"
            ? active === kinds[0] ? kinds[1] : kinds[0]
            : undefined;
        if (!next) return;
        event.stopPropagation();
        event.preventDefault();
        if (next !== active) { focus.current = true; select(next); }
      }}>
      {kinds.map(kind => <button key={kind} id={id + kind} type="button" role="tab"
        ref={button => { buttons.current[kind] = button; }}
        aria-selected={kind === active} tabIndex={kind === active ? 0 : -1}
        aria-controls={id + kind + "-panel"} onClick={() => select(kind)}>
        {kind === "statistics" ? l("Statistical columns","统计列") : l("Formula column","公式列")}
      </button>)}
    </div>
    {/* Keep only visited editors alive. Closing the editor or changing its
        table/source unmounts both drafts. Hidden controls cannot receive focus. */}
    {kinds.map(kind => <div key={kind} role="tabpanel" id={id + kind + "-panel"}
      aria-labelledby={id + kind} hidden={kind !== active}>
      {(kind === active || kind === first || visited) && (kind === "statistics" ? statistics : formula)}
    </div>)}
  </div>;
}
