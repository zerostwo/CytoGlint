import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { CheckCheck, Search, X } from "lucide-react";
import type { Sample, Workspace } from "./types";
import { reportView } from "./report-batch";
import { reportPlotKey } from "./report-bindings";
import {
  gateColumnNames,
  standardPlotColumns,
  plotColumnNames,
  reportGatePaths,
  reportPlotBranches,
  reportNamePreview,
  type ReportSelection as Selection,
} from "./report-selection";
import "./styles/ReportSelection.css";

type Props = {
  w?: Workspace;
  samples: Sample[];
  sampleOnly: boolean;
  zh: boolean;
  value?: Selection;
  onChange: (next: Selection | undefined) => void;
};
type Tab = keyof Selection;
type Choice = { key: string; label: string; suffix?: string; name?: string; owner?: string; sampleId?: string; plotId?: string; axes?: string };
const groups = [
  ["plots", "Plots", "选择图"],
  ["plotNames", "By name", "按图名"],
  ["plotColumns", "Plot columns", "图统计列"],
  ["gateColumns", "Sample columns", "样本统计列"],
  ["gatePaths", "Sample rows", "样本统计行"],
] as const;

function choices(w: Workspace | undefined, samples: Sample[], tab: Tab, zh: boolean) {
  let skipped = 0;
  const rows: Choice[] = [];
  const sources: Choice[] = [];
  const lang = zh ? 1 : 0;
  if (tab === "plotColumns" || tab === "gateColumns") {
    for (const [key, names] of tab === "gateColumns" ? Object.entries(gateColumnNames) : plotColumnNames)
      rows.push({ key, label: names[lang] + (key === "absolute" ? (zh ? " + 单位" : " + unit") : "") });
  } else if (w) {
    const counts = new Map<string, number>();
    const count = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
    for (const s of samples) {
      if (tab === "gatePaths") {
        for (const path of reportGatePaths(s)) {
          if (path) count(path);
          else skipped++;
        }
        continue;
      }
      const ids = new Set<string>(),
        duplicates = new Set<string>();
      for (const p of s.plots) {
        if (ids.has(p.id)) duplicates.add(p.id);
        ids.add(p.id);
      }
      for (const [i, p] of s.plots.entries()) {
        if (!p.visible || p.kind === "spectrum") continue;
        if (duplicates.has(p.id) || !reportView(w, s, p)) {
          skipped++;
          continue;
        }
        if (tab === "plotNames") {
          if (p.name?.trim()) count(p.name);
          else skipped++;
        }
        const names = [p.settings.x, ...(p.kind === "histogram" ? [] : [p.settings.y])]
          .map((j) => s.channels[j]?.name)
          .filter(Boolean);
        const owner = [s.location?.well, s.display_name || s.name || s.id].filter(Boolean).join(" · ");
        sources.push({
          key: reportPlotKey(s.id, p.id),
          owner, sampleId: s.id, plotId: p.id, axes: names.join(" × "),
          label: p.name || p.id,
          name: p.name,
          suffix: ["#" + (i + 1), ...(samples.length > 1 ? [owner] : []), names.join(" × "), s.id]
            .filter(Boolean)
            .join(" · "),
        });
      }
    }
    for (const [key, n] of counts)
      rows.push({
        key,
        label:
          tab === "gatePaths"
            ? (JSON.parse(key) as string[])
                .map((name) => (name.includes("›") ? JSON.stringify(name) : name))
                .join(" › ")
            : key,
        suffix: "× " + n,
      });
  }
  return { rows: tab === "plots" ? sources : rows, sources, skipped };
}

export default function ReportSelection({ w, samples, sampleOnly, zh, value, onChange }: Props) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const [page, setPage] = useState<Tab>(!w ? "plotColumns" : !sampleOnly && value?.plotNames ? "plotNames" : "plots");
  const tab = sampleOnly && page === "plotNames" ? "plots" : page;
  const [filter, search] = useState("");
  const [grouped, group] = useState(false);
  const namesTab = useRef<HTMLButtonElement>(null);
  const [review, showReview] = useState(false);
  const { rows, sources, skipped } = useMemo(() => choices(w, samples, tab, zh), [w, samples, tab, zh]);
  const query = filter.trim().toLowerCase();
  const visible = query
    ? rows.filter((r) => [r.label, r.suffix].join(" ").toLowerCase().includes(query))
    : rows;
  const plotsTab = tab === "plots" || tab === "plotNames";
  const canGroup = tab === "plots" && !sampleOnly && samples.length > 1;
  const canConvert = !sampleOnly && plotsTab && !!value?.plots?.length;
  const preview = useMemo(() => canConvert && value ? reportNamePreview(sources, value) : undefined,
    [canConvert, sources, value]);
  const names = value?.plotNames && new Set(value.plotNames);
  const changingToNames = tab === "plotNames" && value?.plots !== undefined;
  const matchPlot = tab === "plotColumns" && !value?.plotColumns;
  const active = new Set(
    value?.[tab] ??
      (changingToNames || matchPlot
        ? []
        : rows.filter((r) => tab !== "plots" || !names || names.has(r.name!)).map((r) => r.key)),
  );
  const n = rows.filter((r) => active.has(r.key)).length;
  const missing = active.size - n - Number(active.has("unit") && tab === "plotColumns");
  const known = missing > 0 && (plotsTab || tab === "gatePaths") && new Set(rows.map(r => r.key));
  const unmatched = known ? [...active].filter(key => !known.has(key)) : [];
  const update = (items?: Set<string>) => {
    const next = { ...value };
    if (tab === "plots" || tab === "plotNames") {
      delete next.plots;
      delete next.plotNames;
    }
    if (tab === "plotColumns" && items) {
      if (items.has("absolute")) items.add("unit");
      else items.delete("unit");
    }
    if (items) next[tab] = [...items];
    else delete next[tab];
    onChange(Object.keys(next).length ? next : undefined);
  };
  const toggle = (rows: Choice[], checked: boolean) => {
    const next = new Set(active);
    for (const { key } of rows) {
      if (checked) next.add(key);
      else next.delete(key);
    }
    update(next);
  };
  const all = () => {
    if (query) toggle(visible, true);
    else if (tab === "plotColumns") update(new Set(rows.map((r) => r.key)));
    else update();
  };
  const tip =
    tab === "plotColumns"
      ? l("X/Y use each plot’s axes. Histograms omit Y.", "X/Y 取各图当前通道，直方图不含 Y。")
      : tab === "gatePaths"
        ? l("Match the full gate path.", "按完整门路径匹配。")
        : changingToNames
          ? l("Choosing a name replaces individual plots.", "选图名后将替换逐图选择。")
          : tab === "plotNames"
            ? l("Includes all exact matches.", "包含全部同名图。")
            : tab === "plots" && names
              ? l("Editing replaces the name rule.", "更改后将替换按图名规则。")
              : "";
  const tree = grouped && canGroup;
  const leaf = (row: Choice) => (
    <label key={row.key} title={[row.label, row.suffix].filter(Boolean).join(" · ")}>
      <input
        type="checkbox"
        data-select-key={row.key}
        checked={active.has(row.key)}
        onChange={(e) => toggle([row], e.target.checked)}
      />
      <span>{row.label}</span>
      {row.suffix && <small>{tree ? [row.plotId, row.axes].filter(Boolean).join(" · ") : row.suffix}</small>}
    </label>
  );
  const parent = (entries: Choice[], label: string, id: string, level: "specimen" | "sample") => {
    const count = entries.filter(r => active.has(r.key)).length;
    const hint = query ? l("Matching plots only", "仅筛选结果") : l("All plots", "全部图");
    return <label className="rs-parent" data-level={level} title={label + " · " + hint}>
      <input type="checkbox" data-owner={id} checked={count === entries.length}
        aria-label={label + " · " + hint}
        ref={node => { if (node) node.indeterminate = count > 0 && count < entries.length; }}
        onChange={e => toggle(entries, e.target.checked)}/>
      <span>{label}</span><small>{count}/{entries.length}</small>
    </label>;
  };
  return (
    <div className="report-selection" data-section={tab}>
      <div className="rs-bar">
        <div className="rs-tabs" role="group" aria-label={l("Select content", "筛选内容")}>
          {groups.map(([key, en, cn]) =>
            (!w && key !== "gateColumns" && key !== "plotColumns") || (sampleOnly && key === "plotNames") ? null : (
              <button
                type="button"
                key={key}
                ref={key === "plotNames" ? namesTab : undefined}
                data-select-tab={key}
                aria-pressed={key === tab}
                onClick={() => {
                  setPage(key);
                  search("");
                }}
              >
                {l(en, cn)}
              </button>
            ),
          )}
        </div>
        <label className="rs-search">
          <Search size={13} aria-hidden />
          <input
            type="search"
            value={filter}
            aria-label={l("Filter choices", "筛选选项")}
            placeholder={l("Filter", "筛选")}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <span className="rs-count" aria-live="polite">
          {matchPlot ? "—" : n + " / " + rows.length}
        </span>
        <div className="ro-bulk">
          {canGroup && <button type="button" className="rs-group" aria-pressed={grouped}
            onClick={() => group(!grouped)}>{l("Group by sample", "按样本分组")}</button>}
          {canConvert && <button type="button" className="rs-from-selection" aria-haspopup="dialog"
            disabled={!preview} onClick={() => showReview(true)}
            title={preview ? l("Preview all exact name matches", "预览全部同名图") :
              l("Deselect unavailable or unnamed plots first", "请先移除不可用或无名称的选图")}>
            {l("Use selected names…", "沿用选中图名…")}
          </button>}
          {tab === "plotColumns" && (
            <button type="button" className="rs-default" aria-pressed={matchPlot} onClick={() => update()}>
              {l("Use plot settings", "沿用图设置")}
            </button>
          )}
          {tab === "plotColumns" && (
            <button type="button" className="rs-standard"
              title={l("Gate, count, % parent and X/Y means", "门、事件数、占父群比例和 X/Y 均值")}
              aria-pressed={active.size === standardPlotColumns.length && standardPlotColumns.every(id => active.has(id))}
              onClick={() => update(new Set(standardPlotColumns))}>
              {l("Standard", "标准列")}
            </button>
          )}
          <button type="button" className="rs-all" disabled={!!query && !visible.length} onClick={all}>
            <CheckCheck size={14} aria-hidden />
            {query ? l("Select matches", "选中匹配项") : l("Select all", "全选")}
          </button>
          <button
            type="button"
            className="rs-none"
            disabled={!!query && !visible.length}
            onClick={() => (query ? toggle(visible, false) : update(new Set()))}
          >
            <X size={14} aria-hidden />
            {query ? l("Clear matches", "清除匹配项") : l("Clear all", "全不选")}
          </button>
        </div>
      </div>
      <div className="rs-rows" key={tab + tree} data-grouped={tree || undefined}>
        {tree ? reportPlotBranches(visible, w?.experiment_hierarchy?.nodes ?? []).map(({specimen, rows, tubes}) => (
          <div className="rs-branch" key={JSON.stringify(specimen?.id) ?? "other"}>
            {specimen && parent(rows, specimen.name + " · " + specimen.id, specimen.id, "specimen")}
            {[...tubes].map(([id, entries]) => (
              <div className="rs-tube" key={id}>
                {parent(entries, id + " · " + entries[0].owner, id, "sample")}
                {entries.map(leaf)}
              </div>
            ))}
          </div>
        )) : visible.map(leaf)}
        {!visible.length && <small>{l("No matches", "无匹配项")}</small>}
      </div>
      {(tip || missing > 0 || skipped > 0) && (
        <div className="rs-note">
          {tip}
          {skipped > 0 && (
            <span>
              {tab === "gatePaths"
                ? l("Ambiguous or invalid gate paths", "重名或无效门路径")
                : l("Unavailable plots", "不可用图")}{" "}
              · {skipped}
            </span>
          )}
          {missing > 0 && (
            <span>
              {l("Unmatched selections", "已选未匹配")} · {missing}
            </span>
          )}
        </div>
      )}

      {unmatched.length > 0 && <div className="rs-unmatched ro-bulk">
        {unmatched.map(key => {
          // Stored plot IDs and gate paths use JSON tuples. Show their components.
          const label = tab === "plotNames" ? key : JSON.parse(key).join(tab === "plots" ? " / " : " › ");
          const title = l("Remove selection", "移除选项") + " · " + label;
          return <button key={key} type="button" title={title} aria-label={title}
            onClick={() => { const next = new Set(active); next.delete(key); update(next); }}>
            <span>{label}</span><X aria-hidden size={12}/>
          </button>;
        })}
      </div>}
      {review && preview && <NameReview preview={preview} samples={samples} zh={zh} close={() => showReview(false)}
        apply={() => {
          showReview(false);
          setPage("plotNames");
          search("");
          onChange(preview.next);
          requestAnimationFrame(() => namesTab.current?.focus({ preventScroll: true }));
        }}/>}
    </div>
  );
}

function NameReview({preview, samples, zh, close, apply}: {
  samples: Sample[];
  preview: NonNullable<ReturnType<typeof reportNamePreview<Choice>>>;
  zh: boolean; close: () => void; apply: () => void;
}) {
  const box = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = box.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const l = (en: string, cn: string) => zh ? cn : en;
  const { matches, selected } = preview;
  const covered = new Set(matches.map(r => r.sampleId));
  const omitted = samples.filter(sample => !covered.has(sample.id));
  const title = l("Select plots by name", "按图名选择");
  return <dialog className="rs-review" ref={box} aria-label={title}
    onCancel={e => { e.preventDefault(); e.stopPropagation(); close(); }}>
    <strong>{title}</strong>
    <div className="rs-summary">{l("This report", "当前报告")} · {selected.size} → {matches.length}
      {" · "}{l("Added", "新增")} {matches.length - selected.size}</div>
    {omitted.length > 0 && <details className="rs-omitted">
      <summary>{l("Samples without a match", "未匹配样本")} · {omitted.length}</summary>
      <div>{omitted.map(s => <div key={s.id}>{s.id} · {s.display_name || s.name}</div>)}</div>
    </details>}
    <ul>
      {matches.map(r => <li key={r.key} data-added={!selected.has(r.key)}>
        <span>{r.sampleId} / {r.plotId} · {r.owner}</span>
        <b>{r.name}</b>{!selected.has(r.key) && <em>{l("Added", "新增")}</em>}
      </li>)}
    </ul>
    <div className="ro-bulk">
      <button type="button" className="rs-cancel" onClick={close}>{l("Cancel", "取消")}</button>
      <button type="button" className="rs-accept" onClick={apply}>{l("Use names", "改用图名")}</button>
    </div>
  </dialog>;
}
