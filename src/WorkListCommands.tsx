import { markNameCopy, wrongWorkColumn } from "./KeywordGrid";
import { askConfirmation } from "./ask-confirmation";
import { useNamePrefixes } from "./name-prefixes";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ClipboardEvent, type HTMLAttributes } from "react";
import { ClipboardPaste, Copy, FilePlus2, Files, FileInput, FolderInput, Tags, Trash2 } from "lucide-react";
import type { Workspace } from "./types";
import { exportTemplate, renameExperimentNode } from "./bridge";
import { labelIssue, labelMessage } from "./tree-placement";
import { canDuplicateSample } from "./blank-sample";
import { plannedIssue, planSpecimens, suggestedSpecimen, type BlankRow } from "./plate-plans";
import { specimenNumbers, type PlateLabel } from "./plate-view";
import { fileSample, proposedNames, readDuplicateSources } from "./blank-planning";
import { maxTemplateBytes, parseTemplateFile } from "./template-file";
import {
  importOwner,
  workLayoutFor,
  nameColumnPaste,
  workNumbers,
  copyInto,
  duplicatePlannedSamples,
  emptyLayout,
  insertWork,
  ownerKey,
  renamePlanned,
  validWorkNumber,
  withWorkNumber,
  type Destination,
  type WorkLayout,
  type WorkSource,
} from "./work-list";
import type { PlateRun, WorkTemplates } from "./PlateWorkList";

type Cell = "name" | "specimen" | "number";
type Position = { id?: string; ids: string[]; x: number; y: number; focus: HTMLElement };
type Clip = { ids: Set<string>; sources: WorkSource[]; complete: boolean; session: object };
export type WorkRows = ReturnType<typeof useWorkRows>;

export function useWorkRows(
  w: Workspace,
  tools: WorkTemplates | undefined,
  locked: boolean,
  l: PlateLabel,
  run: PlateRun,
  reveal: (ids: string[]) => void,
  editKeywords?: (ids: string[]) => Promise<void>,
) {
  const blank = tools?.blank;
  const defaults = useNamePrefixes(l);
  const zh = l("en", "zh") === "zh";
  const rows = blank?.rows ?? [],
    layout = blank?.layout ?? emptyLayout();
  const [reading, read] = useState(false);
  const [saved, save] = useState<Clip>();
  const clip = saved?.session === blank?.session ? saved : undefined;
  const [message, report] = useState("");
  const [edit, start] = useState<{ id?: string; key: Cell }>();
  const [popup, menu] = useState<Position>();
  const picking = useRef<{ id: string; trigger: HTMLButtonElement; stale: () => boolean } | undefined>(undefined);
  const file = useRef<HTMLInputElement>(null);
  const owner = () => file.current?.closest("dialog");
  const refocus = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (reading || !refocus.current) return;
    const button = refocus.current;
    refocus.current = null;
    const parent = owner();
    if (parent?.open && parent.contains(button) &&
        (document.activeElement === parent || document.activeElement === document.body))
      button.focus({ preventScroll: true });
  }, [reading]);
  const alive = useRef(false);
  const current = useRef({ w, rows, layout: blank?.layout, session: blank?.session, locked });
  useLayoutEffect(() => {
    current.current = { w, rows, layout: blank?.layout, session: blank?.session, locked };
    alive.current = true;
    return () => {
      alive.current = false;
    };
  });
  const stale = () =>
    !alive.current ||
    current.current.w !== w ||
    current.current.rows !== rows ||
    current.current.layout !== blank?.layout ||
    current.current.session !== blank?.session ||
    current.current.locked;
  const disabled = locked || reading || !blank?.setPositions;
  const plans = new Map(rows.map((r) => [r.id, r]));
  const loaded = new Map(w.samples.map((s) => [s.id, s]));
  const owners = specimenNumbers(w.experiment_hierarchy?.nodes ?? []);
  const nodes = new Map(planSpecimens(w).map((n) => [n.id, n]));
  const specimen = (r: Destination) => r.specimen_name || nodes.get(r.specimen_id ?? "")?.name;
  const dest = (id?: string): Destination => {
    if (id) {
      const r = plans.get(id);
      if (r) return { specimen_id: r.specimen_id, specimen_name: r.specimen_name, parent_id: r.parent_id };
      const owner = owners.get(id)?.node;
      if (owner && nodes.has(owner.id)) return { specimen_id: owner.id };
    }
    return { specimen_name: suggestedSpecimen(w, rows, defaults.specimen) };
  };
  const validTarget = (id?: string) => !id || plans.has(id) || nodes.has(owners.get(id)?.node.id ?? "");
  const parent = (d: Destination) => d.parent_id ?? nodes.get(d.specimen_id ?? "")?.parent_id ?? undefined;
  const numbers = workNumbers(owners, layout);
  const number = (d: Destination) => numbers.get(ownerKey(d)) ?? "";
  const allowed = (ids: string[]) =>
    ids.length > 0 &&
    ids.every((id) => plans.has(id) || (loaded.has(id) && canDuplicateSample(loaded.get(id)!, w)));
  function commit(next: BlankRow[], settings: WorkLayout = layout) {
    if (!blank?.setPositions || stale()) throw Error(l("Work list changed.", "工作清单已更改。"));
    const issue = next.length && plannedIssue(w, next, l);
    if (issue) throw Error(issue);
    const ok = workLayoutFor(w, next, settings);
    blank.setPositions(next, { before: new Map(ok?.before), numbers: new Map(ok?.numbers) });
    report("");
    start(undefined);
  }
  function insert(add: BlankRow[], id?: string, no?: string) {
    const result = insertWork(w, rows, layout, add, id);
    if (no) result.layout.numbers = new Map(layout.numbers).set(ownerKey(add[0]), no);
    commit(result.rows, result.layout);
    reveal([add[0].id]);
  }
  function create(id?: string, key: Cell = "name", value = "") {
    const d = dest(id),
      p = parent(d);
    const newSpec = key !== "name";
    const name = value && key === "specimen" ? value : suggestedSpecimen(w, rows, defaults.specimen, p);
    const target = newSpec ? { specimen_name: name, ...(p ? { parent_id: p } : {}) } : d;
    if (newSpec && rows.some((r) => ownerKey(r) === ownerKey(target)))
      throw Error(l("Specimen name in use.", "标本名已使用。"));
    const sample =
      key === "name" && value ? value : proposedNames(w, rows, target, defaults.sample, 1)[0];
    insert(
      [{ id: crypto.randomUUID(), ...target, name: sample, unplaced: true }],
      id,
      key === "number" ? value : undefined,
    );
  }
  async function copy(ids: string[]) {
    if (!allowed(ids)) throw Error(l("Select ordinary samples.", "请选择普通样本。"));
    save(undefined);
    const selected = new Set(ids);
    const sources: WorkSource[] = [];
    const acquired = ids.filter((id) => !plans.has(id));
    const exported = acquired.length ? await readDuplicateSources(w, acquired, exportTemplate, stale) : [];
    if (stale()) return;
    const groups = new Set(ids.map((id) => ownerKey(dest(id))));
    const complete = [...rows.map((r) => r.id), ...w.samples.map((s) => s.id)].every(
      (id) => !validTarget(id) || !groups.has(ownerKey(dest(id))) || selected.has(id),
    );
    let i = 0;
    for (const id of ids) {
      const d = dest(id),
        r = plans.get(id);
      const source = r
        ? { name: r.name, origin: "", keywords: { ...r.keywords }, excluded: 0, template: r.template }
        : exported[i++];
      sources.push({ ...source, group: ownerKey(d), specimen: specimen(d)! });
    }
    save({ ids: selected, sources, complete, session: blank!.session });
  }
  function paste(id: string | undefined, asSpecimens = clip?.complete) {
    if (!clip) return;
    const d = dest(id);
    insert(copyInto(w, rows, clip.sources, d, !!asSpecimens, parent(d), crypto.randomUUID()), id);
  }
  async function remove(ids: string[]) {
    const selected = new Set(ids);
    if (!ids.length || !ids.every((id) => plans.has(id))) return;
    if (!(await askConfirmation(
      l("Remove planned samples and release their wells?", "取消预排并释放孔位？") + " · " + ids.length,
      { title: l("Remove plans", "取消预排"), action: l("Remove", "移除"), zh, danger: true, owner: owner() },
    )) || stale() || !owner()?.open) return;
    commit(rows.filter((r) => !selected.has(r.id)));
  }
  function openTemplate(kind: "sample" | "specimen", selected: string[] = [], at?: string, fallback?: string) {
    if (!tools || disabled) return;
    const add = (added: BlankRow[]) => {
      const result = insertWork(w, rows, layout, added, at);
      commit(result.rows, result.layout);
      reveal(added.map(row => row.id));
    };
    if (kind === "specimen") {
      tools.specimens.open({ kind:"load", node: at ? parent(dest(at)) : undefined, workInsert:add });
      return;
    }
    const destination = importOwner(selected, id => validTarget(id) ? dest(id) : undefined);
    tools.blank.open({ kind:"load", node:selected.length ? undefined : fallback, workImport:{ destination, insert:add } });
  }
  async function replaceTemplate(source: File, id: string) {
    if (source.size > maxTemplateBytes) throw Error("1.9 MB");
    const text = await source.text();
    if (stale() || !owner()?.open || !plans.has(id)) return;
    const templates = parseTemplateFile(text);
    if (templates.length !== 1) throw Error(l("Choose one sample template.", "请选择单个样本模板。"));
    const { template } = fileSample(templates[0], false);
    const d = dest(id);
    const group = rows.filter((r) => ownerKey(r) === ownerKey(d));
    if (!group.length || !(await askConfirmation(
      l("Replace analysis for planned samples in this specimen?", "替换此标本下预排样本的分析？") +
        " · " + group.length,
      { title: l("Replace specimen analysis", "替换标本分析"), action: l("Replace", "替换"), zh, danger: true, owner: owner() },
    )) || stale() || !owner()?.open) return;
    commit(rows.map((r) => (ownerKey(r) === ownerKey(d) ? { ...r, template } : r)));
  }
  async function attempt(fn: () => void | Promise<void>, trigger = document.activeElement) {
    if (disabled) return;
    report("");
    try {
      const action = fn();
      if (action) {
        // The original button is disabled while reading, including when the prompt closes.
        if (trigger instanceof HTMLButtonElement && trigger.matches("[data-work-file], [data-work-action=delete]"))
          refocus.current = trigger;
        read(true);
        await action;
      }
    } catch (err) {
      if (alive.current) report(err instanceof Error ? err.message : String(err));
    } finally {
      if (alive.current) read(false);
    }
  }
  async function change(key: Cell, id: string | undefined, raw: string) {
    const value = raw.trim();
    if (!value && (!id || key !== "number")) throw Error(l("Enter a value.", "请输入内容。"));
    if (key === "number" && value && !validWorkNumber(value))
      throw Error(l("Use 1–32 characters.", "请输入 1–32 个字符。"));
    if (!id) return create(undefined, key, value);
    const d = dest(id);
    if (key === "number") return commit(rows, withWorkNumber(layout, ownerKey(d), value));
    if (key === "name") return commit(rows.map((r) => (r.id === id ? { ...r, name: value } : r)));
    const node = nodes.get(d.specimen_id ?? "");
    if (node && w.experiment_hierarchy) {
      const issue = labelMessage(
        labelIssue(w.experiment_hierarchy, node.kind, node.parent_id, value, node, rows),
        l("en", "zh") === "zh",
      );
      if (issue) throw Error(issue);
      if (node.name !== value && !(await run(() => renameExperimentNode(node.id, value)))) return;
      start(undefined);
    } else {
      const result = renamePlanned(rows, layout, plans.get(id)!, value);
      commit(result.rows, result.layout);
    }
  }
  function cell(id: string | undefined, key: Cell, text: string, nameProps?: HTMLAttributes<HTMLTableCellElement>) {
    const editing = edit?.key === key && edit.id === id;
    const enabled = !disabled && validTarget(id);
    const begin = () => {
      if (enabled) {
        report("");
        start({ id, key });
      }
    };
    const label =
      key === "number"
        ? l("Specimen No.", "标本编号")
        : key === "specimen"
          ? l("Specimen", "标本")
          : l("Sample", "样本");
    return (
      <td
        {...(!editing && nameProps)}
        data-work-cell={key}
        tabIndex={enabled ? 0 : undefined}
        title={text || label}
        onDoubleClick={begin}
        onKeyDown={(e) => {
          if (!editing && (e.key === "Enter" || e.key === "F2")) {
            e.preventDefault();
            begin();
          }
        }}
      >
        {editing ? (
          <input
            autoFocus
            data-work-editor={key}
            aria-label={label}
            defaultValue={text}
            onFocus={(e) => e.target.select()}
            onBlur={() => {
              if (!reading) start(undefined);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape" || e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                if (e.key === "Escape") {
                  report("");
                  start(undefined);
                } else void attempt(() => change(key, id, e.currentTarget.value));
              }
            }}
          />
        ) : (
          text || "—"
        )}
      </td>
    );
  }
  function handle(id: string | undefined, selection: string[]) {
    if (!blank?.setPositions) return {};
    const selected = () => (id ? (selection.includes(id) ? selection : [id]) : []);
    function open(el: HTMLElement, x: number, y: number) {
      if (disabled) return;
      el.focus({ preventScroll: true });
      menu({ x, y, id, ids: selected(), focus: el });
    }
    return {
      tabIndex: 0,
      "aria-haspopup": "menu" as const,
      "data-copied": !!id && clip?.ids.has(id),
      onContextMenu: (e: MouseEvent<HTMLElement>) => {
        e.preventDefault();
        e.stopPropagation();
        open(e.currentTarget, e.clientX, e.clientY);
      },
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
        const mod = e.ctrlKey || e.metaKey,
          key = e.key.toLowerCase();
        if (mod && key === "c" && id) void attempt(() => copy(selected()));
        else if (mod && key === "v" && clip && validTarget(id)) void attempt(() => paste(id));
        else if (e.key === "Delete" && id && plans.has(id)) void attempt(() => remove(selected()));
        else if (e.key === "ContextMenu" || e.key === "Enter" || (e.shiftKey && e.key === "F10")) {
          const b = e.currentTarget.getBoundingClientRect();
          open(e.currentTarget, b.left, b.bottom);
        } else return;
        e.preventDefault();
        e.stopPropagation();
      },
    };
  }
  const id = popup?.id,
    ids = popup?.ids ?? [];
  const emptyMenu = (el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    menu({ x: box.left, y: box.bottom, ids: [], focus: el });
  };
  const items = [
    ["specimen", <Files size={13} />, l("Insert specimen", "插入标本"), true, () => create(id, "specimen")],
    ["sample", <FilePlus2 size={13} />, l("Insert sample", "插入样本"), validTarget(id), () => create(id)],
    [
      "load-specimen",
      <FolderInput size={13} />,
      l("Insert specimen template…", "插入标本模板…"),
      true,
      () => openTemplate("specimen", [], id),
    ],
    [
      "load-sample",
      <FileInput size={13} />,
      l("Insert sample template…", "插入样本模板…"),
      validTarget(id),
      () => openTemplate("sample", id ? [id] : [], id),
    ],
    [
      "copy",
      <Copy size={13} />,
      l("Copy", "复制") + " · " + ids.length,
      allowed(ids),
      () => copy(ids),
      "Ctrl C",
    ],
    [
      "paste-specimens",
      <ClipboardPaste size={13} />,
      l("Insert copied specimens", "插入复制的标本"),
      !!clip?.complete,
      () => paste(id, true),
      clip?.complete ? "Ctrl V" : "",
    ],
    [
      "paste",
      <ClipboardPaste size={13} />,
      l("Insert copied samples", "插入复制的样本"),
      !!clip && validTarget(id),
      () => paste(id, false),
      !clip?.complete ? "Ctrl V" : "",
    ],
    [
      "delete",
      <Trash2 size={13} />,
      l("Remove plans", "取消预排") + " · " + ids.length,
      ids.length > 0 && ids.every((key) => plans.has(key)),
      () => remove(ids),
      "Del",
    ],
  ] as const;
  const controls = blank?.setPositions && (
    <>
      <input
        hidden
        type="file"
        accept=".json"
        ref={file}
        onChange={(e) => {
          const source = e.target.files?.[0],
            action = picking.current;
          e.target.value = "";
          picking.current = undefined;
          if (source && action && action.trigger.isConnected && !action.stale() && owner()?.open)
            void attempt(() => replaceTemplate(source, action.id), action.trigger);
        }}
      />
      {popup && (
        <RowMenu pos={popup} close={() => menu(undefined)}>
          {editKeywords && ids.length > 0 && ids.every(key => loaded.has(key) && !plans.has(key)) && (
            <button type="button" role="menuitem" data-row-command="keywords" disabled={disabled}
              onClick={() => {
                menu(undefined);
                void attempt(() => editKeywords(ids));
              }}>
              <Tags size={13}/>{l("Edit keywords", "编辑关键字")} · {ids.length}
            </button>
          )}
          {items.map(([action, icon, title, enabled, fn, hint]) => (
            <button
              key={action}
              type="button"
              role="menuitem"
              data-row-command={action}
              disabled={!enabled || disabled}
              onClick={() => {
                menu(undefined);
                if (action === "delete" || action.startsWith("load-")) popup.focus.focus({ preventScroll: true });
                void attempt(fn);
              }}
            >
              {icon}
              {title}
              {hint && <kbd>{hint}</kbd>}
            </button>
          ))}
        </RowMenu>
      )}
      {(message || clip || reading) && (
        <div className="pm-row-status" role={message ? "alert" : "status"}>
          {message ||
            (reading
              ? l("Reading…", "读取中…")
              : l("Copied without events", "已复制，不含事件") + " · " + clip?.ids.size)}
          {!reading && (
            <button
              type="button"
              aria-label={l("Dismiss", "关闭提示")}
              onClick={() => {
                if (message) report("");
                else save(undefined);
              }}
            >
              ×
            </button>
          )}
        </div>
      )}
    </>
  );
  return {
    handle,
    duplicateSamples: (ids: string[]) => attempt(() => {
      const add = duplicatePlannedSamples(w, rows, ids, crypto.randomUUID(), l);
      commit([...rows, ...add]);
      reveal(add.map(r => r.id));
    }),
    renameCells: (changes: Map<string, string>) => {
      if (disabled || [...changes.keys()].some(id => !plans.has(id)))
        throw Error(l("Work list changed.", "工作清单已更改。"));
      commit(rows.map(r => changes.has(r.id) ? { ...r, name: changes.get(r.id)! } : r));
    },
    cell,
    number,
    numbers,
    layout,
    controls,
    disabled,
    emptyMenu,
    actions: (marked: string[]) =>
      items
        .filter(([a]) => ["copy", "paste", "delete"].includes(a))
        .map(([a, icon, title]) => {
          const onClick =
            a === "copy"
              ? () => copy(marked)
              : a === "paste"
                ? () => paste(marked[0], false)
                : () => remove(marked);
          const label = title.split(" · ")[0];
          return (
            <button
              key={a}
              data-work-action={a}
              aria-label={label}
              title={label}
              disabled={disabled || (a === "paste" ? !clip : !marked.length)}
              onClick={() => void attempt(onClick)}
            >
              {icon}
            </button>
          );
        }),
    openTemplate,
    template: (id?: string) => (
      <button
        data-work-file=""
        disabled={disabled}
        title={
          id ? l("Replace specimen analysis", "替换标本分析") : l("Insert specimen template", "插入标本模板")
        }
        onClick={(event) => {
          if (!id) return openTemplate("specimen");
          picking.current = { id, trigger: event.currentTarget, stale };
          file.current?.click();
        }}
      >
        <FileInput size={13} />
      </button>
    ),
  };
}

function RowMenu({ pos, close, children }: { pos: Position; close: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current!;
    box.style.left = Math.max(4, Math.min(pos.x, innerWidth - box.offsetWidth - 6)) + "px";
    box.style.top = Math.max(4, Math.min(pos.y, innerHeight - box.offsetHeight - 6)) + "px";
    box.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      if (!box.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("resize", close);
    };
  }, [pos]);
  return (
    <div
      role="menu"
      className="pm-row-menu"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
          pos.focus.focus({ preventScroll: true });
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const list = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>("button:enabled"));
          const i = list.indexOf(document.activeElement as HTMLButtonElement);
          list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
        }
      }}
    >
      {children}
    </div>
  );
}

type NameChange = { before: Map<string, string>; after: Map<string, string> };

// Cell selection is separate from row checkboxes. A drag must never change
// the destination of a pending location, specimen or keyword operation.
export function useNameCells(
  rows: { id: string; name: string }[], enabled: boolean, l: PlateLabel,
  apply: (changes: Map<string, string>) => void,
  allRows = rows,
) {
  const values = new Map(rows.map(r => [r.id, r.name]));
  const ids = [...values.keys()];
  const order = enabled ? JSON.stringify(ids) : "";
  const [range, select] = useState<string[]>([]);
  const [copied, mark] = useState<string[]>([]);
  const [pasted, highlight] = useState<string[]>([]);
  const [error, report] = useState("");
  const [popup, menu] = useState<Position>();
  const [undo, remember] = useState<NameChange>();
  const dragging = useRef(false);
  const anchor = useRef("");
  const generation = useRef(0);
  useLayoutEffect(() => {
    const stop = () => { dragging.current = false; };
    window.addEventListener("mouseup", stop);
    window.addEventListener("blur", stop);
    return () => {
      generation.current++;
      window.removeEventListener("mouseup", stop);
      window.removeEventListener("blur", stop);
    };
  }, []);
  useLayoutEffect(() => {
    generation.current++;
    dragging.current = false;
    anchor.current = "";
    select([]); mark([]); menu(undefined); report("");
    if (!enabled) highlight([]);
  }, [order]);
  // Checking a new loaded sample can reorder and remount the keyword
  // table. Keep Ctrl+Z on the same sample if the browser lost focus.
  const restoreFocus = useRef<HTMLElement | undefined>(undefined);
  useLayoutEffect(() => {
    const old = restoreFocus.current;
    restoreFocus.current = undefined;
    if (old && !old.isConnected && document.activeElement === document.body && old.dataset.nameId) {
      document.querySelector<HTMLElement>('dialog.pm-work[open] [data-name-id="' +
        CSS.escape(old.dataset.nameId) + '"]')?.focus({preventScroll:true});
    }
  });
  // Pasting may make the targets disappear from a search. Undo addresses
  // only those exact records and never overwrites a newer edit.
  const current = undo && allRows !== rows ? new Map(allRows.map(r => [r.id, r.name])) : values;
  const canUndo = enabled && undo && [...undo.after].every(([id, name]) => current.get(id) === name);
  function choose(id: string, extend: boolean) {
    generation.current++;
    if (!extend || !anchor.current) anchor.current = id;
    const a = ids.indexOf(anchor.current), b = ids.indexOf(id);
    select(ids.slice(Math.min(a,b), Math.max(a,b)+1));
    report(""); highlight([]);
  }
  function copy(keys: string[], text: string) {
    markNameCopy(text);
    mark(keys); report(""); highlight([]);
  }
  function paste(keys: string[], text: string) {
    highlight([]);
    if (wrongWorkColumn(text, "name"))
      return report(l("Paste into the same keyword columns.", "请粘贴到相同的关键字列。"));
    const after = nameColumnPaste(keys, text);
    if (!after) return report(l("Paste one name per selected cell (1–120 characters).", "请为每个选中单元格粘贴一个名称（1–120 字符）。"));
    const before = new Map(keys.map(id => [id, values.get(id)!]));
    try {
      if (document.activeElement instanceof HTMLElement) restoreFocus.current = document.activeElement;
      apply(after);
      remember({ before, after }); highlight(keys); report("");
    } catch (err) {
      report((err as Error).message);
    }
  }
  function revert() {
    if (!canUndo) return;
    try {
      apply(undo.before);
      remember(undefined); highlight([]); report("");
    } catch (err) {
      report((err as Error).message);
    }
  }
  const textOf = (keys: string[]) => keys.map(id=>values.get(id)).join("\n");
  async function clipboard(pos: Position, write: boolean) {
    menu(undefined);
    pos.focus.focus({preventScroll:true});
    const token = ++generation.current;
    try {
      const text = write ? textOf(pos.ids) : await navigator.clipboard.readText();
      if (write) await navigator.clipboard.writeText(text);
      if (token !== generation.current || document.activeElement !== pos.focus) return;
      if (write) copy(pos.ids, text);
      else paste(pos.ids, text);
    } catch {
      if (token === generation.current) report(l("Clipboard unavailable. Use Ctrl/⌘ + C or V.", "无法访问剪贴板，请使用 Ctrl/⌘ + C 或 V。"));
    }
  }
  function cell(id: string) {
    if (!enabled) return {};
    const picked = range.includes(id);
    const keys = picked ? range : [id];
    function open(el: HTMLElement, x: number, y: number) {
      if (!picked) choose(id, false);
      el.focus({preventScroll:true});
      menu({ x, y, id, ids: keys, focus: el });
    }
    return {
      "data-name-id": id,
      "data-name-selected": picked,
      "data-name-pasted": pasted.includes(id),
      "data-name-copied": copied.includes(id),
      tabIndex: 0,
      onBlur(e: React.FocusEvent<HTMLElement>) {
        if ((e.relatedTarget as Element | null)?.closest(".kg-cell")) {
          select([]); mark([]); highlight([]); report("");
          anchor.current = "";
        }
      },
      onMouseDown(e: MouseEvent<HTMLElement>) {
        if (e.button !== 0 || e.target !== e.currentTarget) return;
        e.preventDefault();
        e.currentTarget.focus({preventScroll:true});
        dragging.current = true;
        choose(id, e.shiftKey);
      },
      onMouseEnter(e: MouseEvent<HTMLElement>) {
        if (dragging.current && e.buttons === 1) choose(id, true);
      },
      onContextMenu(e: MouseEvent<HTMLElement>) {
        if (e.target !== e.currentTarget) return;
        e.preventDefault(); e.stopPropagation();
        open(e.currentTarget, e.clientX, e.clientY);
      },
      onCopy(e: ClipboardEvent<HTMLElement>) {
        if (e.target !== e.currentTarget) return;
        e.preventDefault(); e.stopPropagation();
        const text = textOf(keys);
        e.clipboardData.setData("text/plain", text);
        copy(keys, text);
      },
      onPaste(e: ClipboardEvent<HTMLElement>) {
        if (e.target !== e.currentTarget) return;
        e.preventDefault(); e.stopPropagation();
        paste(keys, e.clipboardData.getData("text/plain"));
      },
      onKeyDownCapture(e: KeyboardEvent<HTMLElement>) {
        if (e.target !== e.currentTarget || e.nativeEvent.isComposing) return;
        if (e.key === "Escape" && (range.length || pasted.length || copied.length || error)) {
          generation.current++;
          select([]); mark([]); highlight([]); report(""); anchor.current = "";
        } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && canUndo) revert();
        else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          const box = e.currentTarget.getBoundingClientRect();
          open(e.currentTarget, box.left, box.bottom);
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          const n = ids.indexOf(id) + (e.key === "ArrowDown" ? 1 : -1);
          if (!ids[n]) return;
          if (!anchor.current) anchor.current = id;
          choose(ids[n], e.shiftKey);
          e.currentTarget.closest("table")?.querySelectorAll<HTMLElement>("[data-name-id]")[n]?.focus();
        } else return;
        e.preventDefault(); e.stopPropagation();
      },
    };
  }
  const controls = enabled && <>
    {popup && <RowMenu pos={popup} close={()=>menu(undefined)}>
      <button role="menuitem" type="button" data-row-command="copy-name" onClick={()=>void clipboard(popup,true)}>
        <Copy size={13}/>{l("Copy", "复制")}<kbd>Ctrl+C</kbd>
      </button>
      <button role="menuitem" type="button" data-row-command="paste-name" onClick={()=>void clipboard(popup,false)}>
        <ClipboardPaste size={13}/>{l("Paste", "粘贴")}<kbd>Ctrl+V</kbd>
      </button>
    </RowMenu>}
    {(error || canUndo) && <div className="pm-row-status" role={error?"alert":"status"}>
      {error || l("Names pasted", "已粘贴样本名")+" · "+undo!.after.size}
      {error ? <button type="button" aria-label={l("Dismiss","关闭提示")} onClick={()=>report("")}>×</button> :
        <button type="button" onClick={revert}>{l("Undo","撤销")} · Ctrl+Z</button>}
    </div>}
  </>;
  return { cell, controls };
}
