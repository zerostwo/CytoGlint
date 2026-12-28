import { Fragment, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { plateHeaderWells, plateStep, stepTube } from "./PlateNavigation";
import { ArrowDown, ArrowRight, ListOrdered } from "lucide-react";
import type { Sample } from "./types";
import { ownerKey } from "./work-list";
import type { BlankRow } from "./plate-plans";
import { formatEventPercent, formatNumber } from "./display-number";
import {
  plateTypes,
  typeLabel,
  displaySample,
  plateListOrder,
  region,
  wellNames,
  type PlateType,
  type PlateLabel,
  type Direction,
  type specimenNumbers,
} from "./plate-view";

export function LayoutPicker({
  previewFor, hidePreview,
  type,
  direction,
  l,
  setType,
  setDirection,
  busy,
  showOrder,
  setShowOrder,
}: {
  type: PlateType;
  direction: Direction;
  l: PlateLabel;
  busy: boolean;
  previewFor?: PlateType;
  hidePreview?: boolean;
  setType: (type: PlateType) => void;
  setDirection: (d: Direction) => void;
  showOrder?: boolean;
  setShowOrder?: (value: boolean) => void;
}) {
  const horizontal = l("Horizontal · by row", "横向 · 逐行"),
    vertical = l("Vertical · by column", "纵向 · 逐列");
  const order = l("Work list order · not acquisition order", "离线工作清单顺序，非仪器采集顺序");
  return (
    <div className="pm-layout">
      {!hidePreview && <select
        value={type}
        title={previewFor ? l("Grid preview only · plate type unchanged", "仅预览网格，不修改实验板型") : undefined}
        aria-label={l("Plate type", "板型")}
        disabled={busy}
        onChange={(e) => setType(plateTypes.find((t) => String(t) === e.target.value)!)}
      >
        {plateTypes.map((t) => (
          <option key={t} value={t}>
            {previewFor === t ? l("Grid", "网格预览") : typeLabel(t, l)}
          </option>
        ))}
      </select>}
      <button
        aria-label={horizontal}
        title={horizontal}
        disabled={busy}
        aria-pressed={direction === "horizontal"}
        onClick={() => setDirection("horizontal")}
      >
        <ArrowRight size={14} />
      </button>
      <button
        aria-label={vertical}
        title={vertical}
        disabled={busy}
        aria-pressed={direction === "vertical"}
        onClick={() => setDirection("vertical")}
      >
        <ArrowDown size={14} />
      </button>
      {setShowOrder && (
        <button
          title={order}
          aria-label={order}
          disabled={busy}
          aria-pressed={showOrder}
          onClick={() => setShowOrder(!showOrder)}
        >
          <ListOrdered size={14} />
        </button>
      )}
    </div>
  );
}
export type PlateMenuTarget = { w: string; header?: never } | { header: string; w?: never };

export type GridProps = {
  type: PlateType;
  direction: Direction;
  l: PlateLabel;
  busy: boolean;
  wells: Map<string, Sample[]>;
  plate: string;
  activeId: string;
  specimens: ReturnType<typeof specimenNumbers>;
  choices: Map<string, string>;
  order: boolean;
  selected: string[];
  pick: (wells: string[]) => void;
  open?: (w: string) => void;
  menu?: (target: PlateMenuTarget, x: number, y: number, trigger: HTMLButtonElement) => void;
  display?: (well: string, tube: Sample) => void;
  color?: (list: Sample[]) => { value: number | null; maximum: number; digits: number; eventPercent?: boolean };
  planned?: Map<string, number>;
  reservations?: ReadonlyMap<string, BlankRow>;
  numbers?: ReadonlyMap<string,string>;
};
export default function PlateGrid({
  l,
  type,
  direction,
  wells,
  plate,
  activeId,
  specimens,
  choices,
  order,
  busy,
  selected,
  pick,
  open,
  menu,
  display,
  color,
  planned,
  reservations,
  numbers,
}: GridProps) {
  const anchor = useRef(""),
    drag = useRef(""),
    dragged = useRef(false);
  const valid = wellNames(type, direction);
  const large = type === 384;
  // Preserve the 8 x 12 reference grid on smaller plates and tube racks.
  // Only physical wells participate in range selection.
  const rows = Array.from({ length: large ? 16 : 8 }, (_, i) => String.fromCharCode(i + 65));
  const cols = Array.from({ length: large ? 24 : 12 }, (_, i) => i + 1);
  const sequence = plateListOrder(valid, wells);
  const select = (names: string[]) => {
    anchor.current = names[0] ?? "";
    pick(names);
  };
  const [cursor, setCursor] = useState("");
  const [keyboard, setKeyboard] = useState(false);
  const stop = cursor || selected.find((w) => valid.includes(w)) || valid[0];
  const context = (button: HTMLButtonElement, x?: number, y?: number) => {
    if (!menu || busy || button.disabled) return;
    const { well, plateCell } = button.dataset;
    if (!plateCell) return;
    const rect = button.getBoundingClientRect();
    if (well) {
      if (!selected.includes(well)) select([well]);
      menu({ w: well }, x || rect.right, y || rect.bottom, button);
    } else {
      const group = plateHeaderWells(valid, plateCell);
      if (!group.length) return;
      // A row, column or plate must never impersonate a specific shared well.
      select(group);
      const header = plateCell === "all" ? l("All wells", "全板")
        : /^[A-P]$/.test(plateCell) ? l("Row " + plateCell, plateCell + " 行")
        : l("Column " + plateCell, "第 " + plateCell + " 列");
      menu({ header }, x || rect.right, y || rect.bottom, button);
    }
  };
  const cell = (id: string, tubes = false) => ({
    "data-plate-cell": id,
    tabIndex: id === stop ? 0 : -1,
    onFocus: () => setCursor(id),
    "aria-haspopup": menu ? "menu" as const : undefined,
    "aria-keyshortcuts": menu ? (tubes ? "Shift+F10 PageUp PageDown" : "Shift+F10") : undefined,
    onContextMenu: (event: MouseEvent<HTMLButtonElement>) => {
      if (!menu) return;
      event.preventDefault();
      event.stopPropagation();
      context(event.currentTarget, event.clientX, event.clientY);
    },
  });
  function choose(w: string, extend: boolean, toggle: boolean) {
    // The active well can be selected before the first click, or externally.
    const origin = selected.includes(anchor.current) && valid.includes(anchor.current)
      ? anchor.current : selected.at(-1);
    if (extend && origin && valid.includes(origin)) {
      anchor.current = origin;
      pick(region(origin, w, false, type, direction));
    } else if (toggle) {
      const removing = selected.includes(w);
      const next = removing ? selected.filter((x) => x !== w) : [...selected, w];
      anchor.current = removing && next.includes(anchor.current) ? anchor.current : next.at(-1) ?? "";
      pick(next);
    } else select([w]);
  }
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    const target = e.target;
    if (busy || e.altKey || e.nativeEvent.isComposing || !(target instanceof HTMLButtonElement)) return;
    const from = target.dataset.plateCell;
    if (!from) return;
    if (menu && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) context(target);
      return;
    }
    const command = e.ctrlKey || e.metaKey;
    if (display && !command && !e.shiftKey && (e.key === "PageUp" || e.key === "PageDown")) {
      const list = wells.get(from) ?? [];
      const tube = stepTube(list, displaySample(list, choices.get(from), activeId), e.key);
      if (tube) {
        e.preventDefault();
        e.stopPropagation();
        setKeyboard(true);
        if (!e.repeat) display(from, tube);
      }
      return;
    }
    const next = plateStep(type, from, e.key, command, e.shiftKey);
    const all = command && e.key.toLowerCase() === "a";
    const space = e.key === " " && !!target.dataset.well;
    if (!next && !all && !space) return;
    setKeyboard(true);
    e.preventDefault();
    e.stopPropagation();
    if (all) select(valid);
    else if (space) {
      if (!e.repeat) choose(from, e.shiftKey, command);
    } else if (next && next !== from) {
      const dest = e.currentTarget.querySelector<HTMLButtonElement>('[data-plate-cell="' + next + '"]:enabled');
      dest?.focus({ preventScroll: true });
      dest?.scrollIntoView({ block: "nearest", inline: "nearest" });
      // Ctrl/⌘ + arrows moves only focus, ready to toggle with Ctrl/⌘ + Space.
      if (dest?.dataset.well && (!command || e.shiftKey || !e.key.startsWith("Arrow")))
        choose(next, e.shiftKey, false);
    }
  }
  const end = () => {
    drag.current = "";
  };
  return (
    <div className="pm-scroll" data-large={large}>
      <div
        className="well-grid pm-grid"
        role="group"
        aria-label={plate || l("Wells", "孔位")}
        aria-description={l(
          "Arrows to select, Shift to extend, Ctrl or Command + arrows to move focus and + Space to toggle. Use Space on a header to select the row or column.",
          "方向键选孔，Shift 连选，Ctrl 或 ⌘ 加方向键移动焦点，配合空格切换选中。在行列标题按空格选择整行或整列。",
        )}
        data-keyboard={keyboard}
        onPointerDownCapture={() => setKeyboard(false)}
        onKeyDown={navigate}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setCursor("");
        }}
        style={{ gridTemplateColumns: "repeat(" + (cols.length + 1) + ",minmax(0,1fr))" }}
        onPointerUp={end}
        onPointerLeave={end}
        onPointerCancel={end}
      >
        <button
          {...cell("all")}
          className="well-head"
          disabled={busy}
          aria-label={l("All wells", "全板")}
          onClick={() => select(valid)}
        >
          ⊞
        </button>
        {cols.map((n) => {
          const lines = plateHeaderWells(valid, String(n));
          return (
            <button
              key={n}
              {...cell(String(n))}
              className="well-head"
              disabled={!lines.length || busy}
              onClick={() => select(lines)}
            >
              {n}
            </button>
          );
        })}
        {rows.map((row) => {
          const lines = plateHeaderWells(valid, row);
          return (
            <Fragment key={row}>
              <button {...cell(row)} className="well-head" disabled={!lines.length || busy} onClick={() => select(lines)}>
                {row}
              </button>
              {cols.map((n) => {
                const w = row + n;
                if (!valid.includes(w))
                  return (
                    <button
                      key={w}
                      data-well={w}
                      data-invalid="true"
                      aria-label={w + " · " + l("Unavailable", "不可用")}
                      disabled
                    />
                  );
                const list = wells.get(w) ?? [],
                  s = displaySample(list, choices.get(w), activeId);
                const num = s && specimens.get(s.id);
                const view = color?.(list);
                const hasData = s && s.events > 0;
                const activeTube = list.find((t) => t.id === activeId);
                const seq = s ? sequence.get(s.id) ?? 0 : 0;
                const proposed = planned?.get(w);
                const reservation = reservations?.get(w);
                const number = num
                  ? numbers?.get(ownerKey({specimen_id:num.node.id})) ?? String(num.number)
                  : !s && reservation ? numbers?.get(ownerKey(reservation)) : undefined;
                const codeLength = number ? Array.from(number).length : 0;
                // Two short rows make common lab codes readable in a 16px well.
                // Keep the full number in the title and selected-well summary.
                const split = number && /^[A-Za-z0-9_./-]{4,6}$/.test(number)
                  ? (number[1] === "-" && codeLength === 5 ? 2 : Math.ceil(codeLength/2)) : 0;
                const title = [
                  plate,
                  w,
                  reservation &&
                    (list.length ? l("Plan conflict", "预排冲突") : l("Planned", "预排")) +
                      " · " +
                      reservation.name,
                  s && [s.name, s.id, formatNumber(s.events, 0) + l(" events", " 个事件")].join(" · "),
                  s?.sourceName && s.sourceName !== s.name && s.sourceName,
                  number && ["#" + number,num?.node.name ?? reservation?.specimen_name].filter(Boolean).join(" "),
                  seq && l("List #", "清单序号 ") + seq,
                  list.length > 1 && l("Displayed ", "显示 ") + (list.indexOf(s) + 1) + "/" + list.length,
                  list.length > 1 && activeTube && l("Active ", "当前分析 ") + activeTube.id,
                  list.length > 1 && display && l("Page Up/Down to switch tubes", "Page Up/Down 切换显示管"),
                  view && (view.value === null ? "—" : (view.eventPercent ? formatEventPercent : formatNumber)(view.value, view.digits)),
                  proposed && l("Assign #", "分配序号 ") + proposed,
                ]
                  .filter(Boolean)
                  .join(" / ");
                return (
                  <button
                    key={w}
                    {...cell(w, !!display && list.length > 1)}
                    data-well={w}
                    title={title}
                    aria-label={title}
                    aria-pressed={selected.includes(w)}
                    aria-current={!!activeTube}
                    data-sample={s?.id}
                    data-multiple={list.length > 1}
                    data-empty={!list.length}
                    data-acquired={hasData}
                    data-planned={!!proposed}
                    data-plan-id={reservation?.id}
                    data-plan-conflict={reservation && list.length > 0}
                    data-specimen-number={number}
                    data-three={proposed || order ? (proposed ?? seq) >= 100 : codeLength >= 3}
                    disabled={busy}
                    data-value={view ? (view.value ?? "") : undefined}
                    style={
                      view && view.value !== null
                        ? {
                            backgroundColor: "hsl(174 64% " + (95 - (61 * view.value) / view.maximum) + "%)",
                            color: view.value / view.maximum > 0.57 ? "white" : "#16434b",
                          }
                        : undefined
                    }
                    onPointerDown={(e) => {
                      if (e.button === 0) {
                        drag.current = w;
                        dragged.current = false;
                      }
                    }}
                    onPointerEnter={(e) => {
                      if (drag.current && e.buttons === 1 && (drag.current !== w || dragged.current)) {
                        dragged.current = true;
                        pick(region(drag.current, w, true, type, direction));
                        anchor.current = drag.current;
                      }
                    }}
                    onClick={(e) => {
                      if (dragged.current && e.detail) return;
                      choose(w, e.shiftKey, e.ctrlKey || e.metaKey);
                    }}
                    onDoubleClick={() => open?.(w)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && open) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.repeat) return;
                        open(w);
                      }
                    }}
                  >
                    {proposed ? <em>{proposed}</em> : s && order ? <em>{seq}</em> :
                      number ? <span className="pm-well-number" data-split={!!split}>
                        {split ? <><span>{number.slice(0,split)}</span><span>{number.slice(split)}</span></> : number}
                      </span> : s ? "•" : ""}
                  </button>
                );
              })}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
