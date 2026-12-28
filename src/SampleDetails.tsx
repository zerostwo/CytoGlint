import { askConfirmation } from "./ask-confirmation";
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, type HTMLAttributes } from "react";
import {
  Columns3,
  Rows3,
  BookOpen,
  FileInput,
  Sigma,
  Copy,
  Download,
  FileDown,
  FileUp,
  Info,
  Pencil,
  Plus,
  Save,
  Trash2,
  X,
} from "lucide-react";
import KeywordGrid from "./KeywordGrid";
import { GateMenu, GateChoice, type GateMenuPoint } from "./GateManagerMenu";
import { statisticColumns, statisticValue, workingColumns } from "./keyword-grid";
import KeywordPicker from "./KeywordPicker";
import StatisticKeywords, { useStatisticKeywords } from "./StatisticKeywords";
import { delimited } from "./batch-data";
import { useI18n } from "./i18n";
import { formatNumber } from "./display-number";
import { sampleDetails, setSampleAnnotations } from "./bridge";
import {
  bindSubjects,
  buildDetails,
  detailExport,
  allDetailExport,
  type Subject,
  type DetailTab,
  type LocalNotes,
  type Label,
  type DetailRow,
} from "./sample-details";
import {
  copyKeyword,
  checkKey,
  editKeys,
  exportNotes,
  importNotes,
  maxFile,
  maxNote,
  maxValue,
  savedNotes,
  noteChanges,
} from "./sample-annotations";
import type { Workspace } from "./types";
import "./styles/SampleDetails.css";
import "./styles/KeywordStudio.css";
export type { SampleDetail, DetailTab } from "./sample-details";

type Props = {
  workspace: Workspace;
  source?: import("./sample-details").SourceWell;
  ids: string[];
  close: () => void;
  initialTab?: DetailTab;
  keywordEditor?: boolean;
  onAliases?: (id: string) => void;
  tables: import("./ReportTables").ReportTablesOptions;
  fitRecords: readonly import("./fit-record").StoredFit[];
  run: (action: () => Promise<Workspace>) => Promise<boolean>;
};
type Editing = Map<string, LocalNotes>;
const tabs: Array<[DetailTab, string, string]> = [
  ["overview", "Overview", "概览"],
  ["instrument", "Acquisition & instrument", "采集与仪器"],
  ["channels", "Parameters", "参数"],
  ["keywords", "Keywords", "关键字"],
  ["notes", "Notes", "备注"],
  ["merge", "Merge sources", "合并来源"],
];
const pageSize = 64;
function download(text: string, type: string, filename: string) {
  const a = document.createElement("a");
  a.download = filename;
  a.href = URL.createObjectURL(new Blob([text], { type: type + ";charset=utf-8" }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
export default function SampleDetails(props: Props) {
  const { workspace, run, ids, initialTab = props.keywordEditor ? "keywords" : "overview", close } = props;
  const { locale } = useI18n(),
    zh = locale === "zh-CN";
  const l: Label = (en, cn) => (zh ? cn : en);
  const d = useRef<HTMLDialogElement>(null),
    file = useRef<HTMLInputElement>(null),
    surface = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState(initialTab),
    [exclude, hide] = useState<string[]>([]),
    [query, search] = useState("");
  const [page, go] = useState(0),
    [category, setCategory] = useState("all");
  const [entry, setEntry] = useState<{ key: string; old?: string; statistic?: boolean }>();
  const [chooser, choose] = useState<"library" | "read" | { statistic?: string }>();
  const [menu, setMenu] = useState<{ point: GateMenuPoint; name: string; statistic: boolean }>();
  const dismissMenu = useCallback(() => setMenu(undefined), []);
  const [gridMode, showGrid] = useState(!!props.keywordEditor);
  const grid = tab === "keywords" && gridMode;
  const [column, markColumn] = useState<{ name: string; statistic: boolean; scope: string }>();
  const [frame, load] = useState<{ subjects: Subject[]; scope: string; workspace: Workspace }>();
  const [failed, fail] = useState(false),
    [reload, retry] = useState(0);
  const [draft, edit] = useState<Editing>(new Map()),
    [dirty, mark] = useState(false);
  const [busy, wait] = useState(false),
    [message, tell] = useState("");
  const [allTabs, chooseAll] = useState(false);
  const applied = useRef<Workspace["samples"][number]["annotations"][] | null>(null);
  const scope = JSON.stringify(ids);
  useEffect(() => {
    const n = d.current!;
    n.showModal();
    return () => n.close();
  }, []);
  useEffect(() => {
    // An annotation transaction keeps the same source metadata and selection.
    // Rebind to the committed samples without refetching or resetting filters.
    if (
      applied.current &&
      frame?.scope === scope &&
      workspace.samples.every((s, i) => s.annotations === applied.current![i])
    ) {
      applied.current = null;
      const subjects = bindSubjects(
        workspace,
        ids,
        frame.subjects.map((s) => s.record),
        props.source,
      );
      edit(savedNotes(subjects));
      load({ workspace, subjects, scope });
      return;
    }
    let live = true;
    fail(false);
    load(undefined);
    setMenu(undefined);
    choose(undefined);
    mark(false);
    hide([]);
    tell("");
    setEntry(undefined);
    sampleDetails(ids)
      .then((values) => {
        if (!live) return;
        const subjects = bindSubjects(workspace, ids, values, props.source);
        edit(savedNotes(subjects));
        load({ workspace, subjects, scope });
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, [workspace, scope, reload, props.source?.tube, props.source?.sha]);
  const ready = frame?.workspace === workspace && frame.scope === scope;
  const subjects = ready ? frame.subjects : [];
  const selected = useMemo(() => subjects.filter((s) => !exclude.includes(s.sample.id)), [subjects, exclude]);
  const selectedIds = selected.map((s) => s.sample.id);
  const changes = useMemo(
    () => (dirty && ready ? noteChanges(subjects, draft) : []),
    [dirty, ready, subjects, draft],
  );
  const editable = workingColumns(selectedIds, draft);
  const linked = grid ? statisticColumns(selectedIds, draft) : [];
  const columns = [...editable, ...linked];
  // A text field and a statistical binding may share a label on disjoint
  // samples. Keep the type and checked roster together for toolbar actions.
  const columnScope = grid ? JSON.stringify([selectedIds, editable, linked]) : "";
  const activeColumn = grid && ready && column?.scope === columnScope ? column : undefined;
  const removeText = l("Delete keyword", "删除关键字");
  // Recalculate only for changed bindings. Editing text must not issue a new
  // population request per keystroke or move the current cell.
  const bindings = JSON.stringify(
    workspace.samples.map((s) => (draft.has(s.id) ? (draft.get(s.id)?.statistics ?? {}) : null)),
  );
  const draftWorkspace = useMemo(() => {
    const refs = JSON.parse(bindings) as (LocalNotes["statistics"] | null)[];
    return {
      ...workspace,
      samples: workspace.samples.map((s, i) =>
        refs[i]
          ? {
              ...s,
              annotations: {
                note: s.annotations?.note ?? "",
                keywords: s.annotations?.keywords ?? {},
                statistics: refs[i]!,
              },
            }
          : s,
      ),
    };
  }, [workspace, bindings]);
  const live = useStatisticKeywords(
    draftWorkspace,
    props.tables,
    props.fitRecords,
    zh,
    ready && ((tab === "keywords" && (!grid || linked.length > 0)) || allTabs),
  );
  const statistics = { start: editable.length, values: live.values, pending: live.pending };
  const resolved = useMemo(
    () =>
      selected.map((s) => ({
        ...s,
        sample: {
          ...s.sample,
          annotations: draft.get(s.sample.id),
          statistical_keywords: live.values.get(s.sample.id),
        },
      })),
    [selected, draft, live.values],
  );
  const sheet = useMemo(
    () => buildDetails(tab, resolved, workspace, draft, l),
    [tab, resolved, workspace, draft, zh],
  );
  // Enter the working note directly when invoked from a sample's menu.
  const focusedNote = useRef(false);
  useEffect(() => {
    if (!ready || initialTab !== "notes" || tab !== "notes" || focusedNote.current) return;
    const editor = d.current?.querySelector<HTMLTextAreaElement>("textarea:enabled");
    if (editor) {
      focusedNote.current = true;
      editor.focus();
      editor.setSelectionRange(editor.value.length, editor.value.length);
    }
  }, [initialTab, ready, tab]);
  const working = tab === "notes" || tab === "keywords";
  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return sheet.rows.filter((r) => {
      if (
        tab === "keywords" &&
        category !== "all" &&
        category !==
          (r.statistic ? "statistics" : r.local ? "local" : r.tag?.startsWith("$") ? "standard" : "user")
      )
        return false;
      if (!term) return true;
      return [r.tag, ...r.cells].some((c) =>
        String(c ?? "")
          .toLocaleLowerCase()
          .includes(term),
      );
    });
  }, [sheet, query, tab, category]);
  const pages = Math.ceil(filtered.length / pageSize),
    index = Math.min(page, Math.max(0, pages - 1));
  const rows = filtered.slice(index * pageSize, (index + 1) * pageSize);
  const reset = () => {
    go(0);
    surface.current?.scrollTo(0, 0);
    tell("");
  };
  const change = (t: DetailTab) => {
    markColumn(undefined);
    setTab(t);
    chooseAll(false);
    search("");
    setEntry(undefined);
    setCategory("all");
    reset();
  };
  const notesRevision = useRef(0);
  useLayoutEffect(() => {
    notesRevision.current++;
  }, [workspace, frame, scope, draft, exclude, props.source?.tube, props.source?.sha]);
  const confirmEdit = async (message: string, title: string, action: string) => {
    const revision = notesRevision.current;
    const ok = await askConfirmation(message, {title, action, zh, danger: true, owner: d.current});
    return ok && d.current?.open && revision === notesRevision.current;
  };
  const finish = async () => {
    if (busy) return;
    if (changes.length && !(await confirmEdit(
      l("Discard unsaved changes to the working copy?", "放弃工作副本中未保存的修改？"),
      l("Close working copy", "关闭工作副本"), l("Discard", "放弃修改"),
    ))) return;
    close();
  };
  const update = (next: Editing) => {
    tell("");
    edit(next);
    mark(true);
  };
  const save = async () => {
    if (!ready || busy) return;
    if (!changes.length) {
      mark(false);
      return;
    }
    wait(true);
    tell("");
    const ok = await run(async () => {
      const next = await setSampleAnnotations(changes);
      applied.current = next.samples.map((s) => s.annotations);
      return next;
    });
    wait(false);
    if (!ok) {
      tell(l("Could not apply changes. The draft is still here.", "未能应用，已保留草稿。"));
      return;
    }
    mark(false);
    tell(
      props.source
        ? l("Applied. Save the well to keep changes.", "已应用。保存孔位后可再次打开。")
        : l("Applied. Save the project to keep changes.", "已应用。保存项目后可再次打开。"),
    );
  };
  const modify = (id: string, field: string | undefined, value: string) => {
    const v = draft.get(id)!;
    update(
      new Map(draft).set(
        id,
        field ? { ...v, keywords: { ...v.keywords, [field]: value } } : { ...v, note: value },
      ),
    );
  };
  async function setKey(old?: string, key?: string, statistic = false) {
    try {
      if (!key && old) {
        const count = selectedIds.filter(id => {
          const row = draft.get(id);
          return Object.hasOwn((statistic ? row?.statistics : row?.keywords) ?? {}, old);
        }).length;
        const label = (statistic ? "Σ " : "") + old;
        if (!count || !(await confirmEdit(l(
          "Remove “" + label + "” from " + count + (count === 1 ? " sample?" : " samples?"),
          "从 " + count + " 个样本移除“" + label + "”？",
        ), l("Remove keyword", "移除关键字"), l("Remove", "移除")))) return;
      }
      if (
        statistic &&
        key &&
        key !== old &&
        !checkKey(
          key,
          selected.flatMap(({ record }) => Object.keys(record.keywords)),
        )
      )
        throw Error("invalid-key");
      update(editKeys(draft, selectedIds, old, key, statistic));
      markColumn(undefined);
      setEntry(undefined);
      search("");
      setCategory(statistic ? "statistics" : "local");
      chooseAll(false);
      reset();
    } catch (e) {
      tell(
        String(e).includes("too-many")
          ? l("Up to 128 working keywords per sample.", "每份样本最多 128 个工作关键字。")
          : l(
              "Use a unique, non-reserved name up to 80 characters.",
              "请用 80 字内的名称，避开重名和保留字段。",
            ),
      );
    }
  }
  const sourceText = l("Change source…", "更改来源…");
  const changeSource = (statistic: string) => {
    dismissMenu();
    setEntry(undefined);
    choose({ statistic });
  };
  const rename = (name: string, statistic: boolean) => {
    dismissMenu();
    tell("");
    setEntry({ old: name, key: name, statistic });
  };
  function keyMenu(name: string, statistic = false): HTMLAttributes<HTMLTableCellElement> {
    const show = (trigger: HTMLElement, x: number, y: number) => {
      if (!busy) setMenu({ point: { x, y, trigger }, name, statistic });
    };
    const selectColumn = () => {
      if (grid && !busy) markColumn({ name, statistic, scope: columnScope });
    };
    return {
      tabIndex: busy ? -1 : 0,
      "aria-haspopup": "menu",
      "aria-selected": grid ? (activeColumn?.name === name && activeColumn.statistic === statistic) : undefined,
      "aria-keyshortcuts": grid ? "Enter Space F2 Delete Shift+F10" : "F2 Shift+F10",
      onClick: grid ? selectColumn : undefined,
      onContextMenu: (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectColumn();
        show(e.currentTarget, e.clientX, e.clientY);
      },
      onKeyDown: (e) => {
        if (e.target !== e.currentTarget || busy || e.nativeEvent.isComposing) return;
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) return;
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          const box = e.currentTarget.getBoundingClientRect();
          show(e.currentTarget, box.left, box.bottom);
        } else if (e.key === "F2") rename(name, statistic);
        else if (grid && (e.key === "Enter" || e.key === " ")) selectColumn();
        else if (grid && e.key === "Delete" && !e.repeat) setKey(name, undefined, statistic);
        else return;
        e.preventDefault();
        e.stopPropagation();
      },
    };
  }
  const copyText = l("Create working copy", "创建工作副本");
  function copyField(key: string) {
    try {
      const next = copyKeyword(draft, selected, key);
      update(next);
      setEntry(undefined);
      setCategory("local");
      chooseAll(false);
      search(key);
      reset();
    } catch {
      tell(l("The keyword already exists or the working copy is full.", "工作关键字已存在或工作副本已满。"));
    }
  }
  async function output(copy: boolean) {
    wait(true);
    tell("");
    try {
      const sep = copy ? "\t" : ",";
      const text = allTabs
        ? allDetailExport(resolved, workspace, draft, tabs, sep, l)
        : grid
          ? delimited(
              [
                [
                  l("Sample ID", "样本 ID"),
                  l("Sample", "样本"),
                  ...editable,
                  ...linked.map((k) => "Σ " + k),
                ],
                ...selected.map(({ sample: s }) => [
                  s.id,
                  s.name,
                  ...editable.map((k) => draft.get(s.id)?.keywords[k] ?? ""),
                  ...linked.map((k) => statisticValue(draft, statistics, s.id, k)),
                ]),
              ],
              sep,
            )
          : detailExport({ ...sheet, rows: filtered }, sep, l);
      if (copy) await navigator.clipboard.writeText(text);
      else download(text, "text/csv", "CytoGlint-" + (allTabs ? "sample-information" : tab) + ".csv");
      tell(copy ? l("Table copied", "已复制表格") : l("CSV downloaded", "已下载 CSV"));
    } catch {
      tell(l("Could not copy or save. Check browser permissions.", "无法复制或下载，请检查浏览器权限。"));
    } finally {
      wait(false);
    }
  }
  const loadNotesButton = useRef<HTMLButtonElement>(null);
  const refocusImport = useRef(false);
  useLayoutEffect(() => {
    if (busy || !refocusImport.current) return;
    refocusImport.current = false;
    if (d.current?.open && (document.activeElement === d.current || document.activeElement === document.body))
      loadNotesButton.current?.focus({preventScroll: true});
  }, [busy]);
  async function notesFile(input?: File) {
    wait(true);
    tell("");
    try {
      if (!input) {
        const text = await exportNotes(selected, draft);
        download(text, "application/json", "CytoGlint-sample-notes.json");
        tell(l("Working copy downloaded.", "已下载工作副本。"));
        return;
      }
      if (input.size > maxFile) throw Error("file-size");
      const revision = notesRevision.current;
      const changes = await importNotes(await input.text(), selected);
      if (!d.current?.open || revision !== notesRevision.current || !(await confirmEdit(
        l(
          "Replace notes, keywords and statistical links for the selected samples?",
          "替换勾选样本的工作备注、关键字和统计引用？",
        ),
        l("Import working copy", "导入工作副本"), l("Replace", "替换"),
      ))) return;
      update(new Map([...draft, ...changes]));
      setCategory("all");
      search("");
      reset();
      tell(l("Loaded. Check the values and keep the changes.", "已读入，请核对后保留修改。"));
    } catch (e) {
      tell(
        !window.crypto?.subtle
          ? l("A secure browser context is needed.", "请在安全浏览器环境中使用。")
          : String(e).includes("file-size")
            ? l("Working copy exceeds 8 MB.", "工作副本超过 8 MB。")
            : l(
                "Invalid file or sample mismatch. Nothing was imported.",
                "文件无效或样本不匹配，未导入任何修改。",
              ),
      );
    } finally {
      // The import button stays disabled until the picker and confirmation have both finished.
      refocusImport.current = !!input;
      wait(false);
    }
  }
  const cell = (row: DetailRow, i: number) => {
    const value = row.cells[i];
    if (row.statistic) {
      const ref = draft.get(selected[i - 1].sample.id)?.statistics?.[row.statistic];
      return (
        <span title={ref ? [ref.table, ref.column, value ?? l("Unavailable", "不可用")].join(" · ") : ""}>
          {typeof value === "number" ? formatNumber(value, 4) : ref && live.pending ? "…" : "—"}
        </span>
      );
    }
    if (row.note || row.local) {
      const id = selected[i - 1].sample.id,
        v = draft.get(id)!;
      const label = String(row.cells[0]) + " · " + sheet.headers[i];
      if (row.note)
        return (
          <textarea
            aria-label={label}
            rows={6}
            maxLength={maxNote}
            disabled={busy}
            value={v.note}
            onChange={(e) => modify(id, undefined, e.target.value)}
          />
        );
      if (row.local && Object.hasOwn(v.keywords, row.local))
        return (
          <input
            aria-label={label}
            maxLength={maxValue}
            value={v.keywords[row.local]}
            disabled={busy}
            onChange={(e) => modify(id, row.local, e.target.value)}
          />
        );
    }
    return (
      <span title={value == null ? undefined : String(value)}>
        {typeof value === "number" ? formatNumber(value, Number.isInteger(value) ? 0 : 4) : (value ?? "—")}
      </span>
    );
  };
  const noOutput =
    busy || live.pending || !ready || (!(grid ? columns : filtered).length && !allTabs) || !selected.length;
  const closeText = l("Close", "关闭");
  return (
    <dialog
      className="ff-preferences sample-details sd-dialog"
      data-keyword-editor={tab === "keywords" || undefined}
      ref={d}
      aria-labelledby="sample-details-title"
      onKeyDown={(e) => {
        if (
          !chooser &&
          (e.ctrlKey || e.metaKey) &&
          e.key === "Enter" &&
          !entry &&
          !e.nativeEvent.isComposing
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (changes.length) void save();
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (chooser) return;
        if (entry) setEntry(undefined);
        else finish();
      }}
    >
      <header>
        <Info size={15} />
        <strong id="sample-details-title">
          {props.keywordEditor && tab === "keywords"
            ? l("Edit keywords", "编辑关键字")
            : l("Sample information", "样本信息")}
        </strong>
        <span>
          {selected.length} / {ids.length}
        </span>
        <button aria-label={closeText} onClick={finish} disabled={busy}>
          <X size={15} />
        </button>
      </header>
      <nav aria-label={l("Information views", "信息视图")}>
        {tabs.map(([k, en, cn]) => (
          <button
            key={k}
            data-detail-tab={k}
            aria-pressed={tab === k}
            onClick={() => change(k)}
            disabled={busy}
          >
            {l(en, cn)}
          </button>
        ))}
      </nav>
      {failed ? (
        <section className="sd-empty" role="alert">
          {l("Could not verify the selected samples.", "无法核对所选样本的信息。")}
          <button onClick={() => retry(reload + 1)}>{l("Retry", "重试")}</button>
        </section>
      ) : !ready ? (
        <section className="sd-empty" role="status">
          {l("Reading sample information…", "正在读取样本信息…")}
        </section>
      ) : (
        <section className="sd-body">
          {subjects.length > 1 && (
            <aside>
              <label>
                <input
                  type="checkbox"
                  checked={!exclude.length}
                  disabled={busy}
                  ref={(n) => {
                    if (n) n.indeterminate = !!exclude.length && !!selected.length;
                  }}
                  onChange={(e) => {
                    markColumn(undefined);
                    hide(e.target.checked ? [] : ids);
                    reset();
                  }}
                />
                {l("All samples", "全部样本")}
              </label>
              <div>
                {subjects.map(({ sample: s }) => (
                  <label key={s.id} title={s.name} data-sample={s.id}>
                    <input
                      type="checkbox"
                      checked={!exclude.includes(s.id)}
                      disabled={busy}
                      onChange={(e) => {
                        markColumn(undefined);
                        hide(e.target.checked ? exclude.filter((id) => id !== s.id) : [...exclude, s.id]);
                        reset();
                      }}
                    />
                    <span>
                      {s.name}
                      <small>{[s.id, s.location?.well].filter(Boolean).join(" · ")}</small>
                    </span>
                  </label>
                ))}
              </div>
            </aside>
          )}
          <main>
            <section className="sd-tools">
              {tab === "channels" && selected.length === 1 && props.onAliases && (
                <button disabled={busy} onClick={() => props.onAliases?.(selected[0].sample.id)}>
                  <Pencil size={13} />
                  {l("Channel aliases…", "通道别名…")}
                </button>
              )}
              {tab === "keywords" && (
                <>
                  <button
                    className="sd-grid"
                    aria-label={grid ? l("By field", "按字段") : l("By sample", "按样本")}
                    title={grid ? l("By field", "按字段") : l("By sample", "按样本")}
                    aria-pressed={grid}
                    disabled={busy}
                    onClick={() => {
                      showGrid(!grid);
                      change("keywords");
                    }}
                  >
                    {grid ? <Rows3 size={14} /> : <Columns3 size={14} />}
                    <span>{grid ? l("By field", "按字段") : l("By sample", "按样本")}</span>
                  </button>
                </>
              )}
              {!grid && sheet.matrix && tab !== "notes" && (
                <input
                  type="search"
                  value={query}
                  aria-label={l("Search fields", "搜索字段")}
                  placeholder={l("Search fields or values", "搜索字段或值")}
                  onChange={(e) => {
                    chooseAll(false);
                    search(e.target.value);
                    reset();
                  }}
                />
              )}
              {tab === "keywords" && (
                <>
                  {!grid && (
                    <select
                      value={category}
                      aria-label={l("Keyword type", "关键字类型")}
                      onChange={(e) => {
                        chooseAll(false);
                        setCategory(e.target.value);
                        reset();
                      }}
                    >
                      <option value="all">{l("All keywords", "全部关键字")}</option>
                      <option value="standard">{l("FCS standard", "FCS 标准")}</option>
                      <option value="user">{l("Other source keys", "其他原始字段")}</option>
                      <option value="local">{l("Working copy", "工作副本")}</option>
                      <option value="statistics">{l("Statistics", "统计关键字")}</option>
                    </select>
                  )}
                  <button
                    className="sd-new"
                    aria-label={l("Keyword", "新关键字")}
                    title={l("Keyword", "新关键字")}
                    disabled={busy || !selected.length}
                    onClick={() => {
                      setEntry({ key: "" });
                      tell("");
                    }}
                  >
                    <Plus size={14} />
                    <span>{l("Keyword", "新关键字")}</span>
                  </button>
                  {(["library", "read", "statistics"] as const).map((mode) => {
                    const Icon = mode === "library" ? BookOpen : mode === "read" ? FileInput : Sigma;
                    const label =
                      mode === "library"
                        ? l("Library", "常用库")
                        : mode === "read"
                          ? l("Read fields", "读取字段")
                          : l("Statistics", "统计");
                    return (
                      <button
                        key={mode}
                        className={"sd-" + mode}
                        aria-label={label}
                        title={label}
                        disabled={busy || !selected.length}
                        onClick={() => {
                          setEntry(undefined);
                          choose(mode === "statistics" ? {} : mode);
                        }}
                      >
                        <Icon size={14} />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </>
              )}
              {grid && (
                <button
                  type="button"
                  className="sd-delete-keyword"
                  aria-label={removeText}
                  title={activeColumn
                    ? removeText + " · " + (activeColumn.statistic ? "Σ " : "") + activeColumn.name
                    : l("Select a keyword header first", "先选择关键字列标题")}
                  disabled={busy || !activeColumn || !!entry}
                  onClick={() => activeColumn && setKey(activeColumn.name, undefined, activeColumn.statistic)}
                >
                  <Trash2 size={14} />
                </button>
              )}
              <span className="sd-grow" />
              <div className="sd-output">
                <select
                  className="sd-scope"
                  aria-label={l("Copy and export scope", "复制与导出范围")}
                  value={allTabs ? "all" : "table"}
                  onChange={(e) => {
                    chooseAll(e.target.value === "all");
                    tell("");
                  }}
                >
                  <option value="table">{l("Current table", "当前表格")}</option>
                  <option value="all">{l("All tabs", "所有类别")}</option>
                </select>
                <button
                  className="sd-copy"
                  title={l("Copy", "复制")}
                  aria-label={l("Copy", "复制")}
                  disabled={noOutput}
                  onClick={() => void output(true)}
                >
                  <Copy size={13} />
                  <span>{l("Copy", "复制")}</span>
                </button>
                <button className="sd-export" disabled={noOutput} onClick={() => void output(false)}>
                  <Download size={13} />
                  CSV
                </button>
              </div>
            </section>
            {entry && (
              <form
                className="sd-tools sd-key-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!entry.key.trim() || busy || !selected.length) return;
                  setKey(entry.old, entry.key.trim(), entry.statistic);
                }}
              >
                <input
                  autoFocus
                  value={entry.key}
                  maxLength={80}
                  placeholder={l("Working keyword", "工作关键字名称")}
                  aria-label={l("Working keyword", "工作关键字名称")}
                  onChange={(e) => setEntry({ ...entry, key: e.target.value })}
                />
                <button disabled={!entry.key.trim() || busy || !selected.length}>
                  {entry.old ? l("Rename", "重命名") : l("Add to selection", "添加到勾选样本")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEntry(undefined);
                    tell("");
                  }}
                >
                  {l("Cancel", "取消")}
                </button>
              </form>
            )}
            {working && (
              <section className="sd-tools sd-working">
                <span className="sd-grow">
                  {changes.length
                    ? zh
                      ? `已改 ${changes.length} 个样本`
                      : `${changes.length} edited`
                    : l("Original files stay unchanged.", "原始文件保持不变。")}
                </span>
                <button
                  className="sd-save"
                  disabled={!changes.length || busy}
                  onClick={save}
                  title={l("Apply to all edited samples", "应用到所有修改过的样本") + " · Ctrl / ⌘ + Enter"}
                  aria-keyshortcuts="Control+Enter Meta+Enter"
                >
                  <Save size={13} />
                  {l("Apply edits", "应用修改")}
                </button>
                <input
                  type="file"
                  hidden
                  ref={file}
                  accept=".json,application/json"
                  onChange={(e) => {
                    const v = e.target.files?.[0];
                    e.target.value = "";
                    if (v) void notesFile(v);
                  }}
                />
                <button
                  ref={loadNotesButton}
                  className="sd-import"
                  disabled={busy || !selected.length}
                  onClick={() => file.current?.click()}
                >
                  <FileUp size={13} />
                  {l("Load JSON", "读入 JSON")}
                </button>
                <button
                  className="sd-download"
                  disabled={busy || !selected.length}
                  onClick={() => void notesFile()}
                >
                  <FileDown size={13} />
                  {l("Save JSON", "保存 JSON")}
                </button>
              </section>
            )}
            {grid && selected.length ? (
              columns.length ? (
                <KeywordGrid
                  samples={selected.map((s) => s.sample)}
                  draft={draft}
                  update={update}
                  zh={zh}
                  disabled={busy}
                  columns={columns}
                  statistics={linked.length ? statistics : undefined}
                  headerProps={keyMenu}
                  clearColumn={() => markColumn(undefined)}
                />
              ) : (
                <section className="sd-empty">
                  {l("Add a keyword or read fields from the source.", "新建关键字，或从原始记录读取字段。")}
                </section>
              )
            ) : (
              <div className="sd-table" ref={surface}>
                {!selected.length || !rows.length ? (
                  <section className="sd-empty">
                    {!selected.length
                      ? l("Select a sample to view.", "请选择要查看的样本。")
                      : tab === "merge"
                        ? l("No merge history was supplied.", "未提供合并来源记录。")
                        : l("No matching fields.", "没有匹配的字段。")}
                  </section>
                ) : (
                  <table
                    className={sheet.matrix ? "sd-matrix" : "sd-list"}
                    aria-label={l("Sample information", "样本信息")}
                  >
                    <thead>
                      <tr>
                        {sheet.headers.map((h, i) => (
                          <th key={i} scope="col" title={h}>
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, i) => (
                        <tr
                          key={row.local ? "local:" + row.local : "row:" + i}
                          data-local={!!row.local || !!row.note}
                        >
                          {row.cells.map((value, j) =>
                            j === 0 ? (
                              <th
                                key={j}
                                scope="row"
                                {...(row.statistic
                                  ? keyMenu(row.statistic, true)
                                  : row.local
                                    ? keyMenu(row.local)
                                    : {})}
                              >
                                <span>{value}</span>
                                {row.tag && tab !== "keywords" && <small>{row.tag}</small>}
                                {tab === "keywords" && row.tag && checkKey(row.tag, []) === row.tag && (
                                  <span className="sd-key-actions">
                                    <button
                                      title={copyText}
                                      aria-label={copyText + " " + row.tag}
                                      disabled={busy}
                                      onClick={() => copyField(row.tag!)}
                                    >
                                      <Copy size={12} />
                                    </button>
                                  </span>
                                )}
                                {(row.local || row.statistic) && (
                                  <span className="sd-key-actions">
                                    {row.statistic && (
                                      <button
                                        title={sourceText}
                                        className="sd-source"
                                        aria-label={sourceText + " " + row.statistic}
                                        disabled={busy}
                                        onClick={() => changeSource(row.statistic!)}
                                      >
                                        <Sigma size={13} />
                                      </button>
                                    )}
                                    <button
                                      title={l("Rename", "重命名")}
                                      aria-label={l("Rename ", "重命名 ") + (row.local ?? row.statistic)}
                                      disabled={busy}
                                      onClick={() => rename((row.local ?? row.statistic)!, !!row.statistic)}
                                    >
                                      <Pencil size={12} />
                                    </button>
                                    <button
                                      title={l("Remove", "移除")}
                                      aria-label={l("Remove ", "移除 ") + (row.local ?? row.statistic)}
                                      disabled={busy}
                                      onClick={() =>
                                        setKey(row.local ?? row.statistic, undefined, !!row.statistic)
                                      }
                                    >
                                      <Trash2 size={12} />
                                    </button>
                                  </span>
                                )}
                              </th>
                            ) : (
                              <td key={j}>{cell(row, j)}</td>
                            ),
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
            <section className="sd-tools sd-count">
              <small className="sd-grow">
                {working
                  ? props.source
                    ? l("Saved with the well", "随孔位保存")
                    : l("Saved with the project", "随项目保存")
                  : l("— Not recorded or unavailable", "— 未记录或不可用")}
              </small>
              <small>
                {grid ? selected.length : filtered.length} {l("rows", "行")}
              </small>
              {!grid && pages > 1 && (
                <>
                  <button
                    aria-label={l("Previous rows", "上一页")}
                    disabled={!index}
                    onClick={() => {
                      go(index - 1);
                      surface.current?.scrollTo(0, 0);
                    }}
                  >
                    ‹
                  </button>
                  <small>
                    {index + 1} / {pages}
                  </small>
                  <button
                    aria-label={l("Next rows", "下一页")}
                    disabled={index + 1 >= pages}
                    onClick={() => {
                      go(index + 1);
                      surface.current?.scrollTo(0, 0);
                    }}
                  >
                    ›
                  </button>
                </>
              )}
            </section>
          </main>
        </section>
      )}
      <footer>
        <span role="status">
          {message ||
            (live.pending ? (
              l("Updating statistics…", "正在更新统计…")
            ) : live.failed ? (
              <>
                {l("Some statistics are unavailable (—).", "部分统计不可用（—）。")}{" "}
                <button onClick={live.retry}>{l("Retry", "重试")}</button>
              </>
            ) : (
              ""
            )) ||
            (allTabs
              ? l(
                  "All tabs for the selected samples, including notes and keywords. Filters are ignored.",
                  "包含勾选样本的全部类别、备注和关键字，忽略搜索条件。",
                )
              : changes.length
                ? l("Apply edits", "应用修改") + " · Ctrl / ⌘ + Enter"
                : grid
                  ? activeColumn
                    ? (activeColumn.statistic ? "Σ " : "") + activeColumn.name + " · F2 / Delete"
                    : l("Select a heading · F2 / Delete", "选择列标题 · F2 / Delete")
                  : l("Copy / CSV · all matching rows", "复制 / CSV · 全部匹配行"))}
        </span>
        <button onClick={finish} disabled={busy}>
          {closeText}
        </button>
      </footer>
      {menu && ready && !busy && (
        <GateMenu label={menu.name} point={menu.point} close={dismissMenu}>
          <GateChoice
            label={l("Rename", "重命名")}
            detail="F2"
            action={() => rename(menu.name, menu.statistic)}
          />
          {menu.statistic && <GateChoice label={sourceText} action={() => changeSource(menu.name)} />}
          <GateChoice
            label={l("Remove", "移除")}
            action={() => {
              dismissMenu();
              menu.point.trigger.focus({preventScroll: true});
              void setKey(menu.name, undefined, menu.statistic);
            }}
          />
        </GateMenu>
      )}
      {chooser &&
        ready &&
        (typeof chooser === "object" ? (
          <StatisticKeywords
            editKey={chooser.statistic}
            workspace={workspace}
            tables={props.tables}
            fitRecords={props.fitRecords}
            subjects={selected}
            draft={draft}
            zh={zh}
            close={() => choose(undefined)}
            apply={(next) => {
              update(next);
              change("keywords");
              setCategory("statistics");
            }}
          />
        ) : (
          <KeywordPicker
            mode={chooser}
            subjects={selected}
            draft={draft}
            zh={zh}
            close={() => choose(undefined)}
            apply={(next) => {
              update(next);
              change("keywords");
              setCategory("local");
            }}
          />
        ))}
    </dialog>
  );
}
