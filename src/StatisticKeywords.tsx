import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search, Sigma, X } from "lucide-react";
import type { StoredFit } from "./fit-record";
import type { Workspace } from "./types";
import type { LocalNotes, Subject } from "./sample-details";
import { useReportTables, type ReportTablesOptions } from "./ReportTables";
import {
  addStatistics,
  StatisticNameError,
  readStatisticGroups,
  rebindStatistic,
  sameSource,
  statisticOwners,
  statisticValues,
  type Selection,
} from "./statistic-keywords";
import "./styles/StatisticKeywords.css";

type Props = {
  workspace: Workspace;
  tables: ReportTablesOptions;
  fitRecords: readonly StoredFit[];
  subjects: Subject[];
  draft: Map<string, LocalNotes>;
  apply: (next: Map<string, LocalNotes>) => void;
  close: () => void;
  zh: boolean;
  editKey?: string;
};

type Read = Awaited<ReturnType<typeof readStatisticGroups>>;
const empty: Read = { groups: [], failed: false };

function useGroups(
  workspace: Workspace | null,
  tables: ReportTablesOptions,
  fitRecords: readonly StoredFit[],
  zh: boolean,
  enabled: boolean,
  wanted?: Set<string>,
) {
  const active = enabled && !!workspace && (!wanted || wanted.size > 0);
  // Disabled registries never access the workspace. Its member dependencies
  // (session, scope, settings) are stable even when 'tables' is rebuilt.
  const { catalogs, l, reload } = useReportTables(workspace!, tables, fitRecords, zh, active, 0);
  const [ready, finish] = useState<{ catalogs: typeof catalogs; wanted?: Set<string>; data: Read }>();
  useEffect(() => {
    if (!active || !catalogs) return;
    const catalog = catalogs.find((c) => !c.source.saved);
    let current = true;
    const done = (data: Read) => {
      if (current) finish({ catalogs, wanted, data });
    };
    const fail = () => done({ groups: [], failed: true });
    if (catalog) readStatisticGroups(catalog, l, wanted).then(done, fail);
    else fail();
    return () => {
      current = false;
    };
  }, [catalogs, active, l, wanted]);
  const data = !active
    ? empty
    : ready && ready.catalogs === catalogs && ready.wanted === wanted
      ? ready.data
      : undefined;
  return { l, data, retry: reload };
}

export function useStatisticKeywords(
  workspace: Workspace | null,
  tables: ReportTablesOptions,
  fitRecords: readonly StoredFit[],
  zh: boolean,
  enabled: boolean,
) {
  const wanted = useMemo(
    () =>
      new Set(
        workspace?.samples.flatMap((s) => Object.values(s.annotations?.statistics ?? {}).map((r) => r.uid)),
      ),
    [workspace],
  );
  const { data, retry } = useGroups(workspace, tables, fitRecords, zh, enabled, wanted);
  return useMemo(() => {
    const { values, failed } = statisticValues(
      data && data !== empty ? (workspace?.samples ?? []) : [],
      data?.groups ?? [],
    );
    return { values, pending: !data, failed: failed || !!data?.failed, retry };
  }, [data, workspace, retry]);
}

export default function StatisticKeywords({
  workspace,
  tables,
  fitRecords,
  subjects,
  draft,
  apply,
  editKey,
  close,
  zh,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { data, retry, l } = useGroups(workspace, tables, fitRecords, zh, true);
  const [key, setKey] = useState(editKey ?? "");
  const names = useMemo(
    () =>
      [
        ...new Set(subjects.flatMap(({ sample }) => Object.keys(draft.get(sample.id)?.statistics ?? {}))),
      ].sort(),
    [draft, subjects],
  );
  const owners = useMemo(() => statisticOwners(draft, subjects, key), [draft, subjects, key]);
  const ids = useMemo(
    () => (key ? owners.map((o) => o.id) : subjects.map(({ sample }) => sample.id)),
    [key, owners, subjects],
  );
  type Field = Selection["field"];
  const [query, filter] = useState("");
  const [checkedOnly, showChecked] = useState(false);
  const [selection, setSelection] = useState(new Set<Field>());
  const [aliases, setAliases] = useState(new Map<Field, string>());
  const [error, setError] = useState<{ text: string; field?: Field }>();
  useLayoutEffect(() => {
    if (!error?.field) return;
    const input = dialog.current?.querySelector<HTMLInputElement>('input[aria-invalid=true]');
    input?.focus();
    input?.select();
  }, [error]);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    setSelection(new Set());
    filter("");
    showChecked(false);
    setAliases(new Map());
    setError(undefined);
  }, [data, key]);
  const visible = useMemo(
    () =>
      data?.groups
        .map((group) => ({
          ...group,
          columns: group.columns.filter((c) => ids.some((id) => c.cells.has(id))),
        }))
        .filter((g) => g.columns.length),
    [data, ids],
  );

  const term = query.trim().toUpperCase();
  // Keep references intact. Filtering must not change which source a
  // checkbox belongs to, even if several tables have the same labels.
  const matches = visible?.map(group => ({
    ...group,
    columns: group.columns.filter(field =>
      (!checkedOnly || selection.has(field)) &&
      (!term || [group.table, field.name, aliases.get(field)].some(text => text?.toUpperCase().includes(term))),
    ),
  })).filter(group => group.columns.length);
  function pick(fields: Field[], checked: boolean) {
    setError(undefined);
    const next = key ? new Set<Field>() : new Set(selection);
    for (const field of fields) checked ? next.add(field) : next.delete(field);
    setSelection(next);
    if (!next.size) showChecked(false);
  }
  const candidate = selection.values().next().value;
  const canApply = !!data && !!candidate && (!key || owners.some(({ ref }) => !sameSource(ref, candidate)));
  const previous = owners[0]?.ref;
  const mixed = previous && owners.some(({ ref }) => !sameSource(ref, previous));
  const current =
    previous && !mixed
      ? visible?.flatMap((g) => g.columns).find((field) => sameSource(field, previous))
      : undefined;
  const source = !data
    ? l("Loading…", "读取中…")
    : mixed
      ? l("Multiple sources", "多个来源")
      : current
        ? current.table + " · " + current.name
        : [previous?.table, l("Unavailable", "不可用")].filter(Boolean).join(" · ");

  function submit() {
    if (!canApply) return;
    try {
      apply(
        key
          ? rebindStatistic(draft, subjects, key, candidate, data.groups)
          : addStatistics(draft, subjects, Array.from(selection, field => ({
              field, alias: aliases.get(field) ?? "",
            }))),
      );
      close();
    } catch (e) {
      if (e instanceof StatisticNameError) {
        // An invalid name can be in a previously checked, filtered-out table.
        filter("");
        showChecked(false);
        const reason = e.reason === "duplicate"
          ? l("Duplicate selection", "所选名称重复")
          : e.reason === "existing"
            ? l("Keyword already exists", "关键字已存在")
            : l("Invalid keyword", "名称无效");
        setError({ text: [reason, e.keyword, e.field.table].join(" · "), field: e.field });
      } else {
        setError({ text: e instanceof Error && e.message === "too-many"
          ? l("Keyword limit reached.", "已达关键字数量上限。")
          : l("Choose a current source.", "请选择可用的统计来源。") });
      }
    }
  }
  const label = l("Statistical keywords", "统计关键字");
  return createPortal(
    <dialog
      className="ff-preferences stat-keywords"
      ref={dialog}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (
          e.key === "Enter" &&
          e.target instanceof HTMLInputElement &&
          (e.target.type === "text" || e.target.type === "radio") &&
          !e.nativeEvent.isComposing
        ) {
          e.preventDefault();
          submit();
        }
      }}
    >
      <header>
        <Sigma size={15} />
        <strong>{label}</strong>
        <span title={key ? l("Linked samples / selected samples", "已有引用的样本 / 勾选样本") : undefined}>
          {key ? l("Linked", "有引用") : l("Samples", "样本")} · {key ? ids.length + " / " : ""}
          {subjects.length}
        </span>
        <button aria-label={l("Close", "关闭")} onClick={close}>
          <X size={15} />
        </button>
      </header>
      {!!names.length && (
        <div className="sk-target">
          <label>
            {l("Keyword", "关键字")}
            <select value={key} onChange={(e) => setKey(e.target.value)}>
              <option value="">{l("Add new…", "新建…")}</option>
              {names.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {key && (
            <span title={source}>
              {l("Current", "当前")} · {source}
            </span>
          )}
        </div>
      )}
      {!!visible?.length && (
        <div className="sk-tools">
          <label>
            <Search size={13} />
            <input
              type="search"
              aria-label={l("Filter statistics", "筛选统计量")}
              placeholder={l("Table or statistic", "表名或统计量")}
              value={query}
              onChange={e => filter(e.target.value)}
            />
          </label>
          {!key && <>
            <button
              type="button"
              aria-pressed={checkedOnly}
              disabled={!selection.size}
              onClick={() => showChecked(!checkedOnly)}
            >
              {l("Checked", "已选")} · {selection.size}
            </button>
            <button type="button" disabled={!selection.size} onClick={() => pick([...selection], false)}>
              {l("Clear", "清空")}
            </button>
          </>}
        </div>
      )}
      <section aria-busy={!data}>
        {!matches?.length ? (
          <p role="status">
            {!data
              ? l("Loading…", "读取中…")
              : visible?.length ? l("No matching statistics.", "没有匹配的统计量。")
              : l(
                  "Save a Samples or Gates as columns view to select statistics.",
                  "暂无可用列，请先保存「样本表」或「门为列」视图。",
                )}
          </p>
        ) : (
          <table>
            <thead>
              <tr>
                <th scope="col">{l("Statistic", "统计量")}</th>
                <th scope="col" className="sk-count" title={l("Samples with values", "有值样本数")}>{l("Coverage", "有值样本")}</th>
                {!key && <th scope="col">{l("Keyword name", "关键字名称")}</th>}
              </tr>
            </thead>
            {matches.map((g) => {
              const count = g.columns.filter(field => selection.has(field)).length;
              return (
                <tbody key={g.uid}>
                  <tr>
                    <th colSpan={key ? 2 : 3} scope="rowgroup">
                      {key ? g.table : (
                        <label>
                          <input
                            type="checkbox"
                            aria-label={(term || checkedOnly ? l("Select visible", "选择可见列") : l("Select table", "选择整表")) + " · " + g.table}
                            checked={count === g.columns.length}
                            ref={el => { if (el) el.indeterminate = !!count && count < g.columns.length; }}
                            onChange={e => pick(g.columns, e.target.checked)}
                          />
                          {g.table}
                        </label>
                      )}
                    </th>
                  </tr>
                  {g.columns.map((field) => {
                    const selected = selection.has(field);
                    return (
                      <tr key={field.column} data-column={field.column}>
                        <td>
                          <label title={field.name}>
                            <input
                              type={key ? "radio" : "checkbox"}
                              name={key ? "statistic-source" : undefined}
                              checked={key ? (candidate ?? current) === field : selected}
                              onChange={e => pick([field], e.target.checked)}
                            />
                            <span>{field.name}</span>
                          </label>
                        </td>
                        <td className="sk-count">
                          <span className="sk-coverage">
                            {ids.filter((id) => field.cells.has(id)).length} / {ids.length}
                          </span>
                        </td>
                        {!key && <td>
                            <input
                              type="text"
                              maxLength={80}
                              placeholder={field.name}
                              disabled={!selected}
                              aria-invalid={error?.field === field || undefined}
                              aria-label={[l("Keyword", "关键字"), g.table, field.name].join(" · ")}
                              value={aliases.get(field) ?? ""}
                              onChange={(e) => {
                                setError(undefined);
                                setAliases(new Map(aliases).set(field, e.target.value));
                              }}
                            />
                        </td>}
                      </tr>
                    );
                  })}
                </tbody>
              );
            })}
          </table>
        )}
      </section>
      <footer>
        {error ? (
          <span role="alert">{error.text}</span>
        ) : data?.failed ? (
          <span role="alert">{l("Some views are unavailable.", "部分视图不可用。")}</span>
        ) : (
          <span>
            {key
              ? l("Only existing links change", "仅修改已有引用")
              : l("Tables", "统计表") + " · " + (matches?.length ?? 0) + " / " + (visible?.length ?? 0)}
          </span>
        )}
        {data?.failed && (
          <button className="sk-secondary" onClick={retry}>
            {l("Retry", "重试")}
          </button>
        )}
        <button className="sk-secondary" onClick={close}>
          {l("Cancel", "取消")}
        </button>
        <button className="sk-apply" disabled={!canApply} onClick={submit}>
          {key ? l("Change source", "更改来源") : l("Apply", "应用")}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
