import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Trash2, X } from "lucide-react";
import { keywordId, shiftNameFields, type NameField } from "./event-export";

type Props = {
  label: (en: string, zh: string) => string;
  options: NameField[];
  selected: NameField[];
  coverage: Map<string, number>;
  samples: { id: string; name: string }[];
  first: boolean;
  preview: (keys: NameField[], first: boolean) => Map<string,string>;
  apply: (keys: NameField[], first: boolean) => void;
  close: () => void;
};

// Edits belong to this modal until OK. Use exactly the same name planner
// as the export table, including sanitisation and duplicate name suffixes.
export default function ExportKeywordDialog({
  label: l, options, selected, coverage, samples, first, preview, apply, close,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(selected);
  const [prefix, setPrefix] = useState(first);
  const [sample, setSample] = useState(samples[0]?.id);
  const names = useMemo(() => preview(draft, prefix), [preview, draft, prefix]);
  const name = names.get(sample) ?? "";
  const title = l("Select keywords", "选择关键字");
  // Closing before removal restores keyboard focus to the invoking control.
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  return (
    <dialog ref={dialog} className="ff-preferences event-files ef-keyword-dialog"
      aria-label={title}
      onKeyDown={e => e.stopPropagation()}
      onCancel={e => { e.preventDefault(); close(); }}>
      <header>
        <strong>{title}</strong>
        <span>{l("File name", "文件名")}</span>
        <button type="button" aria-label={l("Close", "关闭")} onClick={close}><X size={14}/></button>
      </header>
      <fieldset>
        <KeywordNames options={options} selected={draft} total={samples.length}
          coverage={coverage} change={setDraft} l={l} />
        <div className="ef-options ef-name-options">
          <b>{l("Position", "位置")}</b>
          <div className="ef-position">
            <label><input type="radio" name="ef-position" value="first"
              checked={prefix} onChange={() => setPrefix(true)} />{l("Prefix", "置于开头")}</label>
            <label><input type="radio" name="ef-position" value="last"
              checked={!prefix} onChange={() => setPrefix(false)} />{l("Suffix", "置于末尾")}</label>
          </div>
        </div>
        <div className="ef-file-preview">
          <label>
            {l("Preview", "预览")}
            <select aria-label={l("Preview sample", "预览样本")} disabled={samples.length < 2}
              value={sample} onChange={e => setSample(e.target.value)}>
              {samples.map((s,i) =>
                <option key={s.id} value={s.id}>{i + 1} · {s.name}</option>
              )}
            </select>
          </label>
          <output title={name}>{name}</output>
        </div>
      </fieldset>
      <footer>
        <button type="button" className="secondary" onClick={close}>{l("Cancel", "取消")}</button>
        <button type="button" onClick={() => apply(draft, prefix)}>{l("OK", "确定")}</button>
      </footer>
    </dialog>
  );
}


function KeywordNames({
  options,
  coverage,
  total,
  selected,
  change,
  l,
}: {
  options: NameField[];
  coverage: Map<string, number>;
  total: number;
  selected: NameField[];
  change: (next: NameField[]) => void;
  l: (en: string, zh: string) => string;
}) {
  const [query, search] = useState("");
  const [left, mark] = useState<string[]>([]);
  const [right, highlight] = useState<string[]>([]);
  const anchor = useRef("");
  const [common, onlyCommon] = useState(false);
  const chosen = new Set(selected.map(keywordId));
  const label = (k: NameField) =>
    (k.statistic
      ? l("Statistics", "统计")
      : k.working
        ? l("Working", "工作")
        : l("Source", "来源")) +
    " · " +
    k.name;
  const term = query.trim().toLowerCase();
  const visible = options.filter((k) =>
    (!common || coverage.get(keywordId(k)) === total) &&
    (!term || label(k).toLowerCase().includes(term))
  );
  const visibleIds = visible.map(keywordId);
  const available = new Set(visibleIds);
  const highlighted = new Set(left);
  const marked = left.filter((id) => available.has(id));
  // A selection is associated with its field identity, never a list index.
  const scope = JSON.stringify(visibleIds);
  useEffect(() => {
    mark([]);
    anchor.current = "";
  }, [scope]);
  const noValue = l("No value in selected samples", "已选样本均无值");
  const shifted = (delta: -1 | 1) => shiftNameFields(selected, right, delta);
  const canShift = (delta: -1 | 1) =>
    right.length > 0 && shifted(delta).some((v, i) => v !== selected[i]);
  const order = (delta: -1 | 1, title: string) => (
    <button
      type="button"
      aria-label={title}
      title={title + (delta < 0 ? " · Alt+↑" : " · Alt+↓")}
      disabled={!canShift(delta)}
      onClick={() => change(shifted(delta))}
    >
      {delta < 0 ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
    </button>
  );
  const add = (ids: string[]) => {
    change([
      ...selected,
      ...options.filter(
        (k) => ids.includes(keywordId(k)) && !chosen.has(keywordId(k)),
      ),
    ]);
    mark([]);
    highlight([]);
  };
  const remove = (ids: string[]) => {
    change(selected.filter((k) => !ids.includes(keywordId(k))));
    highlight([]);
    mark([]);
  };
  return (
    <div className="ef-keywords">
      <div>
        <div className="ef-find">
          <input
            type="search"
            placeholder={l("Filter keywords", "筛选关键字")}
            aria-label={l("Filter keywords", "筛选关键字")}
            value={query}
            onChange={(e) => {
              search(e.target.value);
            }}
          />
          <small title={l("Matching keywords", "匹配的关键字")}>
            {visible.length}/{options.length}
          </small>
        </div>
        <div className="ef-all" role="group" aria-label={l("All keywords", "全部关键字")}
          onKeyDown={e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
              e.preventDefault();
              e.stopPropagation();
              mark(visibleIds);
              anchor.current = visibleIds[0] ?? "";
            } else if (e.key === "Enter" && marked.length) {
              e.preventDefault();
              e.stopPropagation();
              add(marked);
            }
          }}>
          {!visible.length && (
            <small role="status">{total ? l("No match", "无匹配") : l("Select samples", "请选择样本")}</small>
          )}
          {visible.map((k, i) => {
            const id = keywordId(k);
            return (
              <label
                key={id}
                className={highlighted.has(id) ? "ef-highlight" : ""}
              >
                <input
                  type="checkbox"
                  checked={chosen.has(id)}
                  onChange={(e) =>
                    e.target.checked ? add([id]) : remove([id])
                  }
                />
                <span
                  title={label(k)}
                  onClick={(e) => {
                    e.preventDefault();
                    e.currentTarget.parentElement?.querySelector("input")?.focus({preventScroll:true});
                    const first = visibleIds.indexOf(anchor.current);
                    if (e.shiftKey && first >= 0)
                      mark(visibleIds.slice(Math.min(i, first), Math.max(i, first) + 1));
                    else {
                      anchor.current = id;
                      mark(
                        e.ctrlKey || e.metaKey
                          ? left.includes(id)
                            ? left.filter((item) => item !== id)
                            : [...left, id]
                          : [id],
                      );
                    }
                  }}
                  onDoubleClick={() => add([id])}
                >
                  {label(k)}
                </span>
                <small
                  title={l(
                    "Selected samples with a value. Missing values are skipped.",
                    "已选样本中有值的数量，空值会跳过。",
                  )}
                >
                  {coverage.get(id) ?? 0}/{total}
                </small>
              </label>
            );
          })}
        </div>
      </div>
      <div className="ef-transfer">
        <button
          type="button"
          disabled={!marked.some((id) => !chosen.has(id))}
          onClick={() => add(marked)}
        >
          {l("Add", "添加")}
          <ArrowRight size={13} />
        </button>
        <button
          type="button"
          disabled={!right.length}
          onClick={() => remove(right)}
        >
          <ArrowLeft size={13} />
          {l("Remove", "移除")}
        </button>
      </div>
      <div>
        <div className="ef-order">
          <b>
            {l("Selected", "已选")} · {selected.length}
          </b>
          {order(-1, l("Move up", "上移"))}
          {order(1, l("Move down", "下移"))}
          <button
            type="button"
            aria-label={l("Remove all", "全部移除")}
            title={l("Remove all", "全部移除")}
            disabled={!selected.length}
            onClick={() => remove([...chosen])}
          >
            <Trash2 size={13} />
          </button>
        </div>
        <select
          multiple
          aria-label={l("Selected keywords", "已选关键字")}
          value={right}
          onKeyDown={(e) => {
            if (e.key === "Delete" && right.length) {
              e.preventDefault();
              e.stopPropagation();
              remove(right);
              return;
            }
            if (!e.altKey || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
            e.preventDefault();
            const delta = e.key === "ArrowUp" ? -1 : 1;
            if (canShift(delta)) change(shifted(delta));
          }}
          onChange={(e) =>
            highlight([...e.target.selectedOptions].map((o) => o.value))
          }
          onDoubleClick={(e) => {
            if (e.target instanceof HTMLOptionElement) remove([e.target.value]);
          }}
        >
          {selected.map((k) => {
            const id = keywordId(k);
            const missing = !coverage.has(id);
            return (
              <option key={id} value={id} data-missing={missing || undefined}
                title={missing ? label(k) + " · " + noValue : label(k)}>
                {missing ? "0/" + total + " · " + label(k) : label(k)}
              </option>
            );
          })}
        </select>
      </div>
      <label className="ef-common" title={l("Show only fields with a value in every selected sample", "仅显示所有已选样本均有值的关键字")}>
        <input type="checkbox" checked={common} onChange={(e) => onlyCommon(e.target.checked)} />
        {l("Shared fields", "仅显示共有项")}
      </label>
    </div>
  );
}
