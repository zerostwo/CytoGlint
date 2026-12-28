import ReportFont, { reportFont } from "./ReportFont";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import {
  Bold,
  ImagePlus,
  FileSignature,
  Minus,
  RectangleHorizontal,
  Trash2,
  Type,
  AlignLeft,
  AlignRight,
  AlignCenter,
  AlignStartVertical,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignEndHorizontal,
  Scaling,
  MoveHorizontal,
  MoveVertical,
  ArrowDownToLine,
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  Check,
} from "lucide-react";
import {
  bandPicture,
  bandRows,
  constrainBand,
  reportItem,
  setBandRows,
  sheetSize,
  type Band,
  type ReportItem,
  type ReportLayout,
} from "./report-layout";
import { needsOriginal, resolveText, type TextFields } from "./report-fields";
import { ReportText } from "./ReportFields";
import type { Sample } from "./types";
import ReportShape from "./ReportShape";
import ReportContext, { type ReportPoint } from "./ReportContext";
import { enclosed, type Box } from "./report-analysis";
import { selectObjects } from "./report-objects";
import { alignBand, dragBand, orderBand, removeBandObjects, type BandOrder } from "./report-band-objects";
import "./styles/ReportBands.css";

const alignments = [
  ["left", "Align left", "左对齐", AlignStartVertical],
  ["right", "Align right", "右对齐", AlignEndVertical],
  ["top", "Align top", "顶端对齐", AlignStartHorizontal],
  ["bottom", "Align bottom", "底端对齐", AlignEndHorizontal],
  ["size", "Make same size", "相同大小", Scaling],
  ["width", "Make same width", "等宽", MoveHorizontal],
  ["height", "Make same height", "等高", MoveVertical],
] as const;
const orders = [
  ["front", "Bring to front", "置顶", ArrowUpToLine],
  ["forward", "Bring forward", "上移一层", ArrowUp],
  ["backward", "Send backward", "下移一层", ArrowDown],
  ["back", "Send to back", "置底", ArrowDownToLine],
] as const;

type Change = (layout: ReportLayout) => boolean;
type BandMenu = ReportPoint & {
  side: Band;
  row: HTMLDivElement;
  editText?: () => void;
  range?: { input: HTMLInputElement; start: number; end: number };
  inserting?: boolean;
  ordering?: "open" | "back";
};
type Frame = "text" | "picture" | "box" | "line" | "vertical";
export function useReportBands(
  doc: ReportLayout,
  commit: Change,
  zh: boolean,
  done: () => void,
  notify: (message: string) => void,
  choose: () => void,
  fields: readonly (readonly string[])[],
  history: (redo: boolean) => void,
) {
  const [selection, pick] = useState<{ side: Band; ids?: string[]; reveal?: boolean }>({ side: "header" });
  const { side } = selection;
  const rows = bandRows(doc, side);
  const available = new Map(rows.map(row => [row.id, row]));
  const ids = selection.ids?.filter(id => available.has(id)) ?? [rows[0].id];
  const selected = available.get(ids[0]) ?? rows[0];
  const single = ids.length === 1;
  const replacingPicture = single && selected.kind === "picture";
  const toolbar = useRef<HTMLDivElement>(null);
  const [shape, editShape] = useState<string>();
  const [menu, setMenu] = useState<BandMenu>();
  const imageInput = useRef<HTMLInputElement>(null);
  const objectText = useRef<HTMLInputElement>(null);
  const inserted = useRef<{ id: string; value: string; position: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const pending = inserted.current;
    inserted.current = undefined;
    const el = objectText.current;
    if (!pending || pending.id !== selected.id || !el || el.value !== pending.value) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(pending.position, pending.position);
  });
  const current = useRef(doc);
  current.current = doc;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const selectRows = (side: Band, ids?: string[], reveal = false) => {
    choose();
    pick({ side, ids, reveal });
  };
  const select = (side: Band, id?: string, reveal = id === undefined) =>
    selectRows(side, id === undefined ? undefined : [id], reveal);
  const selectAll = (similar = false) =>
    selectRows(side, selectObjects({ ...doc, pages: [rows] }, ids.length ? selected : undefined, similar));
  // The same band appears on every page. Only restore focus on the current
  // sheet, so keyboard commands stay local and never target the report body.
  const focusBand = () => toolbar.current?.closest(".report-editor")
    ?.querySelector<HTMLElement>('.report-paper[data-current=true] .paper-' + side)?.focus({ preventScroll: true });
  const saveRows = (which: Band, next: ReportItem[]) => commit(setBandRows(doc, which, next));
  const arrange = (next: ReportItem[]) => {
    if (next !== rows) saveRows(side, next);
    focusBand();
  };
  const layers = (dir: BandOrder) => orderBand(rows, ids, dir);
  const canRaise = layers("forward") !== rows, canLower = layers("backward") !== rows;
  const disabled = (dir: BandOrder) => dir === "forward" || dir === "front" ? !canRaise : !canLower;
  const update = (which: Band, item: ReportItem) => {
    const items = bandRows(doc, which);
    saveRows(which, items.map(r => r.id === item.id ? constrainBand(item, doc.landscape) : r));
  };
  const patch = (change: Partial<ReportItem>) => update(side, { ...selected, ...change });
  const remove = () => {
    const next = removeBandObjects(rows, ids);
    if (next !== rows && saveRows(side, next)) {
      selectRows(side, []);
      focusBand();
    }
  };
  const add = (kind: Frame, text = "", pictureWidth?: number) => {
    if (rows.length >= 120) return notify(zh ? "此区域已满" : "This area is full");
    const width = sheetSize(doc.landscape).w - 48;
    const w =
      kind === "vertical"
        ? 10
        : kind === "picture"
          ? (pictureWidth ?? 54)
          : kind === "text"
            ? text === "{signatureStamp}" ? Math.min(348,Math.floor(width/2)) : text.startsWith("{page}")
              ? 76
              : 160
            : 100;
    // Reserve the edge occupied by the original heading. Place new objects
    // inward from the opposite edge, leaving an explicit drag handle.
    const right = side === "footer";
    const free = rows
      .slice(1)
      .reduce((n, r) => (right ? Math.max(n, r.x + r.w + 6) : Math.min(n, r.x - 6)), right ? 0 : width);
    const item = constrainBand(
      reportItem(kind, {
        text,
        w,
        h: kind === "line" ? 10 : 28,
        y: kind === "line" ? 9 : 0,
        x: right ? free : free - w,
        bold: false,
        size: text === "{signatureStamp}" ? 11 : 13,
        bandAlign: "center",
        stroke: 1,
      }),
      doc.landscape,
    );
    const base = rows[0];
    if (rows.length === 1 && base.w === width) {
      const w = Math.floor(width / 2);
      rows[0] = { ...base, w, x: right ? width - w : 0 };
    }
    if (commit(setBandRows(doc, side, [...rows, item]))) select(side, item.id, true);
  };
  async function image(file: File) {
    const fail = () =>
      notify(zh ? "请选择 PNG 或 JPEG，最大 3 MB、1600 万像素" : "Choose a PNG or JPEG up to 3 MB and 16 MP");
    if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 3_000_000) return fail();
    try {
      const src = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      if (!bandPicture(src)) return fail();
      const img = new Image();
      img.src = src;
      await img.decode();
      if (!alive.current || current.current !== doc) return;
      const oldSize = replacingPicture ? selected.text.length : 0;
      if (JSON.stringify(doc).length - oldSize + src.length + 512 > 16_000_000)
        return notify(zh ? "报告过大，请减小图片尺寸" : "Reduce the image size to fit this report");
      if (replacingPicture) patch({ text: src });
      else add("picture", src, Math.min(280, Math.round((img.naturalWidth * 28) / img.naturalHeight)));
    } catch {
      fail();
    }
  }
  const label = (en: string, cn: string) => ({ title: zh ? cn : en, "aria-label": zh ? cn : en });
  const editObject = (row: ReportItem) => {
    if (row.kind === "picture") imageInput.current?.click();
    else if (["box", "line", "vertical"].includes(row.kind)) editShape(row.id);
  };
  // Textboxes in a band share the report fields, but not the body clipboard.
  // Restore an inline selection before editing the draft. Only blur / Enter
  // commits it, so adding a field and typing in one visit is one undo step.
  const closeMenu = () => {
    setMenu(undefined);
    if (!menu || !menu.row.isConnected) return;
    if (menu.range) {
      const { input, start, end } = menu.range;
      input.focus({ preventScroll: true });
      input.setSelectionRange(start, end);
    } else menu.row.focus({ preventScroll: true });
  };
  const fieldItems = (target: BandMenu) => {
    const { range } = target;
    const limit = selected === rows[0] ? 300 : 5000;
    const used = range ? range.input.value.length - (range.end - range.start) : selected.text.length;
    return fields.map(([field, en, cn]) => {
      const token = "{" + field + "}";
      return {
        id: field, name: zh ? cn : en, disabled: used + token.length > limit,
        initial: !!range && field === fields[0]?.[0],
        action: () => {
          if (range) range.input.setRangeText(token, range.start, range.end, "end");
          else patch({ text: selected.text + token });
        },
      };
    });
  };
  const deleteAction = { name: zh ? "删除" : "Delete", shortcut: "Delete", action: remove };
  const tools = <>
    {menu && menu.side === side && menu.item && ids.includes(menu.item) && (menu.ordering === "open" ?
      <ReportContext key="order" point={menu} close={closeMenu} parentShortcuts={[deleteAction]}
        back={() => setMenu({ ...menu, ordering: "back" })}
        groups={[
          [{ name: zh ? "‹  返回" : "‹  Back", action: () => setMenu({ ...menu, ordering: "back" }) }],
          orders.map(([dir, en, cn]) => ({
            name: zh ? cn : en, initial: true, disabled: disabled(dir), action: () => arrange(layers(dir)),
          })),
        ]}/> : menu.inserting ?
      <ReportContext point={menu} close={closeMenu}
        back={menu.range ? undefined : () => setMenu({ ...menu, inserting: false })}
        groups={[
          [{ name: zh ? "‹  返回" : "‹  Back", action: () => {
            if (!menu.range) setMenu({ ...menu, inserting: false });
          }}],
          fieldItems(menu),
        ]}/> :
      <ReportContext point={menu} close={closeMenu}
        groups={[
          single ? [
            ...(menu.editText ? [{ name: zh ? "插入" : "Insert", expand: true,
              action: () => setMenu({ ...menu, inserting: true }) }] : []),
            { name: zh ? "编辑" : "Edit", shortcut: "F2", action: menu.editText ?? (() => editObject(selected)) },
          ] : [],
          [deleteAction],
          [{ name: zh ? "排列顺序" : "Ordering", expand: true, disabled: !canRaise && !canLower,
            initial: menu.ordering === "back",
            action: () => setMenu({ ...menu, ordering: "open" }) }],
        ]}/>)}
    {shape === selected.id && <ReportShape key={shape} item={selected} fallback={1}
      zh={zh} apply={patch} close={() => editShape(undefined)}/>}
    <div
      ref={toolbar}
      className="report-actions editor-tools report-band-tools"
      role="group"
      {...label("Header and footer objects", "页眉页脚对象")}
    >
      {(["header", "footer"] as const).map((which, i) => (
        <button key={which} data-band={which} aria-pressed={side === which} onClick={() => select(which)}>
          {i ? (zh ? "页脚" : "Footer") : zh ? "页眉" : "Header"}
        </button>
      ))}
      <button {...label("Add text", "插入文本")} onClick={() => add("text", zh ? "文本" : "Text")}>
        <Type size={14} />
      </button>
      <button {...label("Insert signature information", "插入签名信息")} onClick={() => add("text", "{signatureStamp}")}>
        <FileSignature size={14} />
      </button>
      <select
        {...label("Insert page number", "插入页码")}
        value=""
        onChange={(e) => add("text", e.target.value)}
      >
        <option disabled value="">
          {zh ? "页码" : "Page no."}
        </option>
        <option value="{page}">1, 2, 3…</option>
        <option value="{page}/{pages}">1/3, 2/3…</option>
      </select>
      <button {...label("Horizontal line", "水平线")} onClick={() => add("line")}>
        <Minus size={14} />
      </button>
      <button {...label("Vertical line", "垂直线")} onClick={() => add("vertical")}>
        <Minus size={14} style={{ transform: "rotate(90deg)" }} />
      </button>
      <button {...label("Rectangle", "矩形")} onClick={() => add("box")}>
        <RectangleHorizontal size={14} />
      </button>
      <button
        {...(replacingPicture
          ? label("Replace picture", "替换图片")
          : label("Insert picture", "插入图片"))}
        onClick={() => imageInput.current?.click()}
      >
        <ImagePlus size={14} />
      </button>
      <input
        type="file"
        accept="image/png,image/jpeg"
        hidden
        ref={imageInput}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void image(file);
        }}
      />
      <select
        className="report-band-selection"
        {...label("Select objects", "选择对象")}
        value=""
        onChange={e => { selectAll(e.target.value === "similar"); focusBand(); }}
      >
        <option value="" disabled>{ids.length > 1 ? (zh ? ids.length + " 项" : ids.length + " selected") : (zh ? "选择" : "Select")}</option>
        <option value="all">{zh ? "全选" : "Select all"}</option>
        <option value="similar" disabled={!ids.length}>{zh ? "选择同类对象" : "Select similar objects"}</option>
      </select>
      {ids.length > 1 && (
        <span className="report-band-align" role="group" {...label("Alignment and size", "对齐与尺寸")}>
          {alignments.map(([action, en, cn, Icon]) => (
            <button key={action} type="button" data-align={action} {...label(en, cn)}
              onClick={() => arrange(alignBand(rows, ids, doc.landscape, action))}>
              <Icon size={14} aria-hidden />
            </button>
          ))}
        </span>
      )}
      {ids.length > 0 && !ids.includes(rows[0].id) && (
        <span className="report-band-order" role="group" {...label("Ordering", "排列顺序")}>
          {[...orders].reverse().map(([dir, en, cn, Icon]) => (
            <button key={dir} type="button" data-order={dir} {...label(en, cn)}
              disabled={disabled(dir)} onClick={() => arrange(layers(dir))}>
              <Icon size={14} aria-hidden />
            </button>
          ))}
        </span>
      )}
      {single && (selected.kind === "text" ? (
        <>
          {selected !== rows[0] && (
            <>
              <input
                type="text"
                ref={objectText}
                {...label("Object text", "对象文本")}
                maxLength={5000}
                value={selected.text}
                onChange={(e) => patch({ text: e.target.value })}
              />
              <select
                className="report-band-field"
                {...label("Insert text field", "文本插入字段")}
                value=""
                onChange={(e) => {
                  const el = objectText.current;
                  if (!el) return;
                  const start = el.selectionStart ?? selected.text.length,
                    end = el.selectionEnd ?? start;
                  const token = e.target.value,
                    text = selected.text.slice(0, start) + token + selected.text.slice(end);
                  if (text.length <= 5000) {
                    inserted.current = { id: selected.id, value: text, position: start + token.length };
                    patch({ text });
                  }
                }}
              >
                <option value="" disabled>
                  {zh ? "插入字段" : "Insert field"}
                </option>
                {fields.map(([field, en, cn]) => (
                  <option key={field} value={"{" + field + "}"}>
                    {zh ? cn : en}
                  </option>
                ))}
              </select>
            </>
          )}
          <ReportFont item={selected} zh={zh} patch={patch} band/>
          <select
            {...label("Font size", "字号")}
            value={selected.size}
            onChange={(e) => patch({ size: +e.target.value })}
          >
            {Array.from({ length: 17 }, (_, i) => (
              <option key={i}>{i + 8}</option>
            ))}
          </select>
          <button
            {...label("Bold", "加粗")}
            aria-pressed={selected.bold}
            onClick={() => patch({ bold: !selected.bold })}
          >
            <Bold size={14} />
          </button>
          {(
            [
              ["left", AlignLeft, "左对齐"],
              ["center", AlignCenter, "居中"],
              ["right", AlignRight, "右对齐"],
            ] as const
          ).map(([align, Icon, cn]) => (
            <button
              key={align}
              {...label("Align " + align, cn)}
              aria-pressed={selected.bandAlign === align}
              onClick={() => patch({ bandAlign: align })}
            >
              <Icon size={14} />
            </button>
          ))}
        </>
      ) : (
        selected.kind !== "picture" && (
          <>
            <select
              {...label("Stroke", "线宽")}
              value={selected.stroke ?? 1}
              onChange={(e) => patch({ stroke: +e.target.value })}
            >
              {Array.from({length:12}, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}px
                </option>
              ))}
            </select>
            <select
              {...label("Style", "线型")}
              value={selected.lineStyle ?? "solid"}
              onChange={(e) => patch({ lineStyle: e.target.value as ReportItem["lineStyle"] })}
            >
              <option value="solid">{zh ? "实线" : "Solid"}</option>
              <option value="dashed">{zh ? "虚线" : "Dashed"}</option>
              <option value="dotted">{zh ? "点线" : "Dotted"}</option>
            </select>
          </>
        )
      ))}
      {single && selected.kind !== "picture" && (
        <input
          type="color"
          {...label("Color", "颜色")}
          value={selected.color}
          onChange={(e) => patch({ color: e.target.value })}
        />
      )}
      <button {...label("Delete object", "删除对象")} disabled={!ids.length} onClick={remove}>
        <Trash2 size={14} />
      </button>
      <button {...label("Finish header and footer", "完成页眉页脚")} onClick={done}>
        <Check size={14} />
        {zh ? "完成" : "Done"}
      </button>
    </div>
  </>;
  return { side, ids, select, selectRows, selectAll, update, saveRows, remove, tools, history, setMenu, editObject, shape,
    menuInput: menu?.range?.input, reveal: selection.reveal ? selection : undefined };
}

function BandPicture({ src }: { src: string }) {
  const [state, status] = useState<"pending" | "failed" | undefined>("pending");
  return (
    <img
      draggable={false}
      alt=""
      src={src}
      onLoad={() => status(undefined)}
      onError={() => status("failed")}
      data-report-blocked={state}
    />
  );
}

type Edit = ReturnType<typeof useReportBands>;
export function ReportBand({
  zh,
  side,
  doc,
  sample,
  page,
  fields,
  state,
  edit,
}: {
  zh:boolean;
  side: Band;
  doc: ReportLayout;
  sample: Sample;
  page: number;
  fields?: TextFields;
  state?: "pending" | "failed";
  edit?: Edit;
}) {
  const [inline, write] = useState<string>();
  const [draft, move] = useState<ReportItem[]>();
  const [marquee, draw] = useState<Box>();
  const drag = useRef<{
    id: number; x: number; y: number; scale: number; initial: ReportLayout;
    rows: ReportItem[]; ids: string[]; edge?: string; next?: ReportItem[]; box?: Box;
  } | undefined>(undefined);
  const width = sheetSize(doc.landscape).w - 48;
  // Only fit the generated title. User-defined bands must keep their font,
  // position and overflow checks, including those with identical field text.
  const fitHeader = side==="header" && !doc.bands?.header && doc.header==="{sample}   ·   {location}";
  const active = edit?.side === side;
  const region = useRef<HTMLDivElement>(null);
  // All pages share this toolbar. Reveal the current page only, after the
  // toolbar has reflowed. Pointer edits must not move the paper during a drag.
  useLayoutEffect(() => {
    const node = region.current;
    if (!active || !edit?.reveal || !node?.getClientRects().length) return;
    node.scrollIntoView({ block: "nearest", inline: "nearest" });
    node.querySelector('[data-first="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, edit?.reveal]);
  const stop = () => {
    drag.current = undefined;
    move(undefined);
    draw(undefined);
  };
  useLayoutEffect(() => {
    if (!active) write(undefined);
    if (drag.current && (!active || drag.current.initial !== doc)) stop();
  }, [active, doc]);
  const resolve = (text: string) => resolveText(text, sample, page, doc.pages.length, fields,zh);
  if (!edit && !doc.bands?.[side])
    return (
      <ReportText
        fitHeader={fitHeader}
        className={"paper-" + side}
        text={resolve(doc[side])}
        state={needsOriginal(doc[side]) ? state : undefined}
      />
    );
  const rows = bandRows(doc, side);
  const ids = active ? edit.ids : [];
  const start = (e: PointerEvent<HTMLDivElement>, row?: ReportItem) => {
    if (!edit) return;
    e.stopPropagation();
    if (e.button !== 0 || drag.current) return;
    e.preventDefault();
    const toggle = e.ctrlKey || e.metaKey || e.shiftKey;
    const rect = region.current!.getBoundingClientRect(), scale = rect.width / width;
    e.currentTarget.focus({ preventScroll: true });
    let picked = toggle ? ids : [];
    if (row) {
      if (ids.includes(row.id)) picked = toggle ? ids.filter(id => id !== row.id) : ids;
      else picked = [...picked, row.id];
    }
    edit.selectRows(side, picked);
    if (row && toggle) return;
    const box = row ? undefined : {
      x: (e.clientX - rect.left) / scale,
      y: Math.max(0, Math.min(28, (e.clientY - rect.top) / scale - region.current!.clientTop)),
      w: 0, h: 0,
    };
    drag.current = {
      id: e.pointerId, x: e.clientX, y: e.clientY, scale, initial: doc, rows, ids: picked, box,
      edge: (e.target as HTMLElement).dataset.edge,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const openMenu = (row: ReportItem, node: HTMLDivElement, left: number, top: number) => {
    if (!edit) return;
    const input = node.querySelector<HTMLInputElement>("[data-band-editor]");
    const start = input?.selectionStart ?? 0;
    if (!ids.includes(row.id)) edit.select(side, row.id);
    edit.setMenu({
      side, item: row.id, row: node, left, top, x: row.x, y: row.y,
      editText: row.kind === "text" ? () => write(row.id) : undefined,
      inserting: !!input,
      range: input ? { input, start, end: input.selectionEnd ?? start } : undefined,
    });
  };
  const beginEdit = (row: ReportItem) => {
    if (!edit) return;
    edit.select(side, row.id);
    if (row.kind === "text") write(row.id);
    else edit.editObject(row);
  };
  return (
    <div
      ref={region}
      tabIndex={edit ? -1 : undefined}
      className={"report-band paper-" + side}
      data-editing={!!edit}
      data-active={active}
      onContextMenu={(e) => {
        if (edit) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onKeyDown={e => {
        if (!edit || !active || e.nativeEvent.isComposing) return;
        e.stopPropagation();
        const key = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
        if (drag.current) {
          if (key === "escape") stop();
          e.preventDefault();
          return;
        }
        if (key === "contextmenu" || (e.shiftKey && key === "f10")) {
          e.preventDefault();
          const node = (e.target as HTMLElement).closest<HTMLDivElement>(".report-band-item[data-picked=true]")
            ?? e.currentTarget.querySelector<HTMLDivElement>("[data-first=true]");
          const item = rows.find(r => r.id === node?.dataset.bandId);
          if (node && item) {
            const { left, bottom } = node.getBoundingClientRect();
            openMenu(item, node, left, bottom);
          }
          return;
        }
        const step = e.shiftKey ? 10 : 1;
        const dx = key === "arrowleft" ? -step : key === "arrowright" ? step : 0;
        const dy = key === "arrowup" ? -step : key === "arrowdown" ? step : 0;
        // Inline input keystrokes are handled by the field itself.
        if (mod && ["c", "x", "v"].includes(key)) return e.preventDefault();
        if (mod && (key === "y" || key === "z")) edit.history(e.shiftKey || key === "y");
        else if (mod && key === "a") edit.selectAll();
        else if (key === "escape") edit.selectRows(side, []);
        else if (key === "delete" || key === "backspace") {
          if (!e.repeat) edit.remove();
        } else if ((key === "enter" || key === "f2") && ids.length === 1) {
          const item = rows.find(r => r.id === ids[0]);
          if (item) beginEdit(item);
        } else if (dx || dy) {
          const next = dragBand(rows, ids, doc.landscape, dx, dy);
          if (next !== rows) edit.saveRows(side, next);
        } else return;
        e.preventDefault();
      }}
      onPointerDown={e => start(e)}
      onPointerMove={e => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId || d.initial !== doc) return;
        const dx = (e.clientX - d.x) / d.scale, dy = (e.clientY - d.y) / d.scale;
        if (d.box) {
          const { x, y } = d.box;
          d.box = { x, y, w: Math.max(-x, Math.min(width - x, dx)), h: Math.max(-y, Math.min(28 - y, dy)) };
          draw(d.box);
        } else {
          d.next = dragBand(d.rows, d.ids, doc.landscape, dx, dy, d.edge);
          move(d.next);
        }
      }}
      onPointerUp={e => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        stop();
        if (!edit || d.initial !== doc) return;
        if (d.box) edit.selectRows(side, [...new Set([...d.ids, ...enclosed(d.rows, d.box)])]);
        else if (d.next && d.next !== d.rows) edit.saveRows(side, d.next);
      }}
      onPointerCancel={e => { if (drag.current?.id === e.pointerId) stop(); }}
      onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) stop(); }}
    >
      {rows.map((row, index) => {
        const r = draft?.[index] ?? row;
        const picked = ids.includes(r.id);
        const edge = r.kind === "box" ? "border" : r.kind === "vertical" ? "borderLeft" : "borderTop";
        const text = r.kind === "text";
        const editing = edit && inline === r.id;
        return (
          <div
            key={r.id}
            className="report-band-item"
            data-kind={r.kind}
            data-signature={text && r.text.includes("{signatureStamp}") || undefined}
            data-band-id={r.id}
            data-picked={picked}
            data-first={ids[0] === r.id}
            data-editing={(picked && (editing || edit?.shape === r.id)) || undefined}
            aria-keyshortcuts={edit ? "F2 Shift+F10 Control+A Meta+A Delete" : undefined}
            tabIndex={edit ? 0 : undefined}
            style={{
              left: r.x,
              top: r.y,
              width: r.w,
              height: r.h,
              color: r.color,
              fontSize: r.size,
              fontWeight: r.bold ? 700 : 400,
              ...reportFont(r),
              textAlign: r.bandAlign ?? "left",
              justifyContent:
                r.bandAlign === "right" ? "flex-end" : r.bandAlign === "center" ? "center" : "flex-start",
            }}
            onPointerDown={(e) => start(e, row)}
            onFocus={() => {
              if (edit && !picked) edit.select(side, r.id);
            }}
            onContextMenu={e => {
              if (!edit) return;
              e.preventDefault();
              e.stopPropagation();
              openMenu(r, e.currentTarget, e.clientX, e.clientY);
            }}
            onDoubleClick={e => {
              if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !(e.target as HTMLElement).dataset.edge)
                beginEdit(r);
            }}
          >
            {text ? (
              <ReportText
                fitHeader={fitHeader}
                className="report-band-text"
                text={resolve(r.text)}
                state={needsOriginal(r.text) ? state : undefined}
              />
            ) : r.kind === "picture" ? (
              <BandPicture key={r.text} src={r.text} />
            ) : (
              <div
                className={"band-shape " + r.kind}
                style={{ [edge]: (r.stroke ?? 1) + "px " + (r.lineStyle ?? "solid") + " currentColor" }}
              />
            )}
            {editing && (
              <input
                autoFocus
                data-band-editor=""
                aria-label={zh ? "编辑文字" : "Edit text"}
                aria-keyshortcuts="Shift+F10"
                maxLength={index === 0 ? 300 : 5000}
                defaultValue={r.text}
                onFocus={(e) => e.target.select()}
                onPointerDown={(e) => e.stopPropagation()}
                onBlur={(e) => {
                  if (edit.menuInput === e.currentTarget && e.relatedTarget instanceof Element &&
                      e.relatedTarget.closest(".report-context")) return;
                  if (e.currentTarget.value !== row.text)
                    edit.update(side, { ...row, text: e.currentTarget.value });
                  write(undefined);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) return;
                  e.stopPropagation();
                  if (e.nativeEvent.isComposing || (e.key !== "Escape" && e.key !== "Enter")) return;
                  e.preventDefault();
                  if (e.key === "Escape") e.currentTarget.value = row.text;
                  e.currentTarget.parentElement?.focus({ preventScroll: true });
                }}
              />
            )}
            {picked && (["nw", "n", "ne", "w", "e", "sw", "s", "se"] as const).map(grip => {
              const size = Math.min(8, Math.floor(Math.min(r.w, r.h) / 2));
              return (
                <span key={grip} className="report-band-grip" data-edge={grip} aria-hidden
                  style={{
                    left: grip.includes("w") ? 0 : grip.includes("e") ? r.w : r.w / 2,
                    top: grip.includes("n") ? 0 : grip.includes("s") ? r.h : r.h / 2,
                    width: size, height: size, cursor: grip + "-resize",
                  }} />
              );
            })}
          </div>
        );
      })}
      {marquee && <div className="report-marquee" aria-hidden style={{
        left: Math.min(marquee.x, marquee.x + marquee.w),
        top: Math.min(marquee.y, marquee.y + marquee.h),
        width: Math.abs(marquee.w), height: Math.abs(marquee.h),
      }} />}
    </div>
  );
}
