import { askConfirmation } from "./ask-confirmation";
import {preferences as spacePreferences} from "./space-context.ts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpen, FileInput, Plus, Search, Trash2, X } from "lucide-react";
import type { LocalNotes, Subject } from "./sample-details";
import { maxKeys, maxValue } from "./sample-annotations";
import {
  addKeywords,
  decodeLibrary,
  defaultAlias,
  readAliases,
  define,
  encodeLibrary,
  KeywordError,
  libraryKey,
  sourceFields,
  type Addition,
  type Definition,
} from "./keyword-library";
import "./styles/KeywordPicker.css";

type Props = {
  mode: "library" | "read";
  subjects: Subject[];
  draft: Map<string, LocalNotes>;
  apply: (next: Map<string, LocalNotes>) => void;
  close: () => void;
  zh: boolean;
};

function localDefinitions() {
  try {
    const raw = spacePreferences.getItem(libraryKey);
    return { raw, items: decodeLibrary(raw) };
  } catch {
    return null;
  }
}

const pageSize = 64;

export default function KeywordPicker({ mode, subjects, draft, apply, close, zh }: Props) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const reading = mode === "read";
  const title = reading ? l("Read keywords", "读取关键字") : l("Keyword library", "关键字库");
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLElement>(null);
  const newName = useRef<HTMLInputElement>(null);
  const [library, setLibrary] = useState(() => (reading ? null : localDefinitions()));
  const fields = useMemo(() => (reading ? sourceFields(subjects) : []), [reading, subjects]);
  const suggested = useMemo(
    () => (fields.length ? readAliases(fields, draft, subjects) : undefined),
    [fields, draft, subjects],
  );
  const rows = reading ? fields : (library?.items ?? []);
  const [category, setCategory] = useState<"standard" | "user" | "checked">(
    reading && fields.some((f) => f.name.startsWith("$")) ? "standard" : "user",
  );
  const [selection, select] = useState(new Set<string>());
  const [aliases, rename] = useState(new Map<string, string>());
  const alias = (name: string) => aliases.get(name) ?? suggested?.get(name) ?? defaultAlias(name);
  const [keyword, setKeyword] = useState("");
  const [prefix, setPrefix] = useState("");
  const [description, setDescription] = useState("");
  const [preview, setPreview] = useState(subjects[0]?.sample.id ?? "");
  const [query, search] = useState("");
  const [page, go] = useState(0);
  const [error, setError] = useState("");
  const [added, setAdded] = useState(0);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const term = query.trim().toUpperCase();
  const filtered = rows.filter((row) => {
    if (category === "checked") {
      if (!selection.has(row.name)) return false;
    } else if (reading && (category === "standard") !== row.name.startsWith("$")) return false;
    return (
      !term ||
      row.name.toUpperCase().includes(term) ||
      ("description" in row && row.description.toUpperCase().includes(term))
    );
  });
  const pages = Math.ceil(filtered.length / pageSize);
  const index = Math.min(page, Math.max(0, pages - 1));
  const visible = filtered.slice(index * pageSize, (index + 1) * pageSize);
  const n = visible.filter((row) => selection.has(row.name)).length;
  const pick = (names: string[], on: boolean) => {
    const next = new Set(selection);
    for (const name of names) on ? next.add(name) : next.delete(name);
    select(next);
    setError("");
  };
  const changePage = (next: number) => {
    go(next);
    list.current?.scrollTo(0, 0);
  };
  const action = (fn: () => void) => {
    setError("");
    try {
      fn();
    } catch (e) {
      const reasons: Record<string, string> = {
        name: l("Invalid or reserved name (1–80 characters)", "名称无效或保留，限 1–80 个字符"),
        duplicate: l("Name already exists", "名称已存在"),
        full: l("Maximum fields per sample", "单个样本最多可用字段数") + " · " + maxKeys,
        value: l("Invalid or overlong text", "文本无效或超长") + " · " + maxValue,
        scope: l("Sample selection changed. Reopen this window.", "样本选择已变化，请重开此窗口。"),
        ambiguous: l("Conflicting source values", "来源字段有歧义"),
        changed: l("Library changed. Reopen this window.", "关键字库已变化，请重开此窗口。"),
      };
      setError(
        e instanceof KeywordError && reasons[e.message]
          ? [reasons[e.message], e.field].filter(Boolean).join(" · ")
          : l("Cannot save the library on this device.", "无法在本机保存关键字库。"),
      );
    }
  };
  const store = (items: Definition[]) => {
    if (!library || spacePreferences.getItem(libraryKey) !== library.raw) throw new KeywordError("changed");
    const raw = encodeLibrary(items);
    spacePreferences.setItem(libraryKey, raw);
    setLibrary({ raw, items });
  };
  const remove = async () => {
    if (!library || !selection.size || !(await askConfirmation(
      l("Remove selected names from this library?", "从本机关键字库移除勾选的名称？"),
      { title, action: l("Remove", "移除"), zh, danger: true, owner: dialog.current },
    )) || !dialog.current?.open) return;
    // Keep the storage compare-and-set and error handling together after confirmation.
    action(() => {
      store(library.items.filter((row) => !selection.has(row.name)));
      select(new Set());
      setCategory("user");
      changePage(0);
      newName.current?.focus();
    });
  };
  const saveDefinition = () =>
    action(() => {
      const item = define(keyword, description, prefix);
      if (!library) return;
      store([item, ...library.items]);
      setKeyword("");
      setDescription("");
      setPrefix("");
      search("");
      setCategory("user");
      changePage(0);
      pick([item.name], true);
      newName.current?.focus();
    });
  const commit = (items: Addition[]) => {
    const next = addKeywords(draft, subjects, items);
    apply(next);
    if (reading) return close();
    // Add to the working copy immediately. Leave the library open for
    // further additions, including fields that are never stored locally.
    setAdded(n => n + items.length);
  };
  const addNew = () => action(() => {
    commit([define(keyword, "", prefix)]);
    setKeyword("");
    setDescription("");
    setPrefix("");
    newName.current?.focus();
  });
  const addSelected = () =>
    action(() => {
      const selected = rows.filter((row) => selection.has(row.name));
      if (selected.length !== selection.size) throw new KeywordError("scope");
      commit(
        selected.map((row) =>
          "values" in row
            ? { name: alias(row.name), source: row }
            : { name: row.name },
        ),
      );
      if (!reading) {
        select(new Set());
        setCategory("user");
      }
    });
  const allText = l("Select page", "选择本页");
  const count = l("Samples", "样本") + " · " + subjects.length;
  const tab = (key: typeof category, text: string) => (
    <button
      type="button"
      aria-pressed={category === key}
      data-category={key}
      onClick={() => {
        setCategory(key);
        search("");
        changePage(0);
      }}
    >
      {text}
    </button>
  );
  return createPortal(
    <dialog
      className="ff-preferences keyword-picker"
      data-mode={mode}
      aria-label={title}
      ref={dialog}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (selection.size) addSelected();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <header>
        {reading ? <FileInput size={15} /> : <BookOpen size={15} />}
        <strong>{title}</strong>
        <small>{count}</small>
        <button type="button" aria-label={l("Close", "关闭")} onClick={close}>
          <X size={15} />
        </button>
      </header>
      <section className="kp-tools">
        {reading ? (
          <>
            {tab("standard", l("FCS standard", "FCS 标准"))}
            {tab("user", l("User-defined", "自定义"))}
          </>
        ) : (
          tab("user", l("On this device", "本机保存"))
        )}
        {tab("checked", l("Checked", "已选") + " · " + selection.size)}
        <label className="kp-search">
          <Search size={13} />
          <input
            type="search"
            value={query}
            placeholder={l("Filter", "筛选")}
            aria-label={l("Filter keywords", "筛选关键字")}
            onChange={(e) => {
              search(e.target.value);
              changePage(0);
            }}
          />
        </label>
        {!reading && (
          <button type="button" className="kp-remove" disabled={!selection.size} onClick={remove}>
            <Trash2 size={13} />
            {l("Remove", "移除")}
          </button>
        )}
      </section>
      <section className="kp-list" ref={list}>
        <table>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  aria-label={allText}
                  title={allText}
                  checked={!!visible.length && n === visible.length}
                  ref={(el) => {
                    if (el) el.indeterminate = n > 0 && n < visible.length;
                  }}
                  disabled={!visible.length}
                  onChange={(e) =>
                    pick(
                      visible.map((row) => row.name),
                      e.target.checked,
                    )
                  }
                />
              </th>
              <th>{reading ? l("Source field", "来源字段") : l("Keyword", "关键字")}</th>
              {reading ? (
                <>
                  <th>{l("Working name", "工作字段名")}</th>
                  <th>
                    <select
                      className="kp-preview"
                      aria-label={l("Preview sample", "预览样本")}
                      value={preview}
                      onChange={(e) => setPreview(e.target.value)}
                    >
                      {subjects.map(({ sample: s }) => (
                        <option key={s.id} value={s.id}>
                          {s.id} · {s.name}
                        </option>
                      ))}
                    </select>
                  </th>
                </>
              ) : (
                <th>{l("Description", "说明")}</th>
              )}
            </tr>
          </thead>
          <tbody>
            {!visible.length && (
              <tr>
                <td className="kp-empty" colSpan={reading ? 4 : 3}>
                  {!reading && !library
                    ? l("Local library unavailable", "本机关键字库不可用")
                    : !reading && !rows.length
                      ? l("Add your first keyword below.", "在下方添加常用关键字。")
                      : l("No matching keywords", "没有匹配的关键字")}
                </td>
              </tr>
            )}
            {visible.map((row) => {
              const name = row.name;
              const value = "values" in row ? row.values.get(preview) : row.description;
              const text = value === null ? l("Ambiguous", "有歧义") : value || "—";
              return (
                <tr key={name} data-field={name}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={name}
                      checked={selection.has(name)}
                      onChange={(e) => pick([name], e.target.checked)}
                    />
                  </td>
                  <td title={name}>
                    <button type="button" onClick={() => pick([name], !selection.has(name))}>
                      {name}
                    </button>
                  </td>
                  {reading && (
                    <td>
                      <input
                        type="text"
                        aria-label={l("Working name", "工作字段名") + " · " + name}
                        value={alias(name)}
                        data-suggested={!aliases.has(name) && alias(name) !== defaultAlias(name) || undefined}
                        title={alias(name)}
                        onChange={(e) => {
                          rename(new Map(aliases).set(name, e.target.value));
                          pick([name], true);
                        }}
                      />
                    </td>
                  )}
                  <td title={text}>{text}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      {pages > 1 && (
        <section className="kp-pages">
          <button
            type="button"
            aria-label={l("Previous page", "上一页")}
            disabled={!index}
            onClick={() => changePage(index - 1)}
          >
            ‹
          </button>
          <span>
            {index + 1} / {pages}
          </span>
          <button
            type="button"
            aria-label={l("Next page", "下一页")}
            disabled={index === pages - 1}
            onClick={() => changePage(index + 1)}
          >
            ›
          </button>
        </section>
      )}
      {!reading && (
        <form
          className="kp-create"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            saveDefinition();
          }}
        >
          <label>
            {l("Prefix", "前缀")}
            <select
              value={prefix}
              onChange={(e) => {
                setPrefix(e.target.value);
                setError("");
              }}
            >
              <option value="">{l("None", "无")}</option>
              <option>@</option>
              <option>#</option>
            </select>
          </label>
          <label>
            {l("New keyword", "新关键字")}
            <input
              ref={newName}
              className="kp-name"
              type="text"
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value);
                setError("");
              }}
            />
          </label>
          <label>
            {l("Library description", "库内说明")}
            <input
              type="text"
              className="kp-description"
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                setError("");
              }}
            />
          </label>
          <span>
            <button className="kp-save" type="submit" disabled={!library || !keyword.trim()}>
              <Plus size={13} />
              {l("Add to library", "加入库")}
            </button>
            <button
              className="kp-direct"
              type="button"
              disabled={!keyword.trim() || !subjects.length}
              onClick={addNew}
            >
              {l("Add new to samples", "直接加入样本")}
            </button>
          </span>
        </form>
      )}
      <footer>
        <span role="status" data-error={!!error}>
          {error ||
            (reading
              ? l("Missing values stay blank.", "缺失值留空。")
              : added ? l("Added to draft", "已加入草稿") + " · " + added
              : l("Library stores names and descriptions only.", "本机仅保存名称和说明。"))}
        </span>
        <button type="button" className="secondary" onClick={close}>
          {reading ? l("Close", "关闭") : l("OK", "确定")}
        </button>
        <button
          type="button"
          className="kp-apply"
          onClick={addSelected}
          disabled={!selection.size || !subjects.length}
          aria-keyshortcuts="Control+Enter Meta+Enter"
        >
          {l("Add checked", "添加已选")} · {selection.size}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
