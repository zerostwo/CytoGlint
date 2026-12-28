import { useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { FolderTree, Grid3X3, LayoutGrid, SlidersHorizontal, PanelsTopLeft, Plus, Search, Table2, X } from "lucide-react";
import { insertBinding, insertKey, type ReportInsert, type InsertOwner } from "./report-insert";
import type { Workspace } from "./types";
import "./styles/ReportSources.css";

type Props = {
  workspace: Workspace;
  owners: ReadonlyMap<string, InsertOwner>;
  zh: boolean;
  stats: boolean;
  locked: boolean;
  pending?: ReportInsert;
  cancel: () => void;
  close: () => void;
  arm: (item: ReportInsert) => void;
  apply: (item: ReportInsert) => void;
  start: (event: DragEvent<HTMLButtonElement>, item: ReportInsert) => void;
  end: () => void;
};

export default function ReportSources({
  workspace,
  owners,
  zh,
  stats,
  locked,
  pending,
  cancel,
  close,
  arm,
  apply,
  start,
  end,
}: Props) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const [tree, showTree] = useState(pending?.kind === "gates" && !!pending.gateId);
  const [filter, search] = useState("");
  const query = filter.trim().toLowerCase();
  const list = useRef<HTMLDivElement>(null);
  const pointerChoice = useRef<EventTarget | null>(null);
  const target = pending && insertBinding(owners, pending, stats);
  const pendingKey = pending && insertKey(pending);
  const label = (item: ReportInsert) =>
    item.kind === "matrix" ? l("Compensation matrix", "补偿矩阵")
      : item.kind === "gains" ? l("Detector gains", "检测器增益")
      : item.kind === "gates"
      ? l("Gate statistics", "门统计")
      : item.kind === "plotStats"
        ? l("Plot statistics", "图统计")
        : item.kind === "plotWithStats"
          ? l("Plot and statistics", "图及统计")
          : l("Plot", "图");
  const matches = (...text: string[]) => !query || text.join(" ").toLowerCase().includes(query);
  const summary =
    target && pending
      ? [label(pending), target.source.sample.id, target.source.sample.name, target.label].filter(Boolean).join(" · ")
      : "";
  useLayoutEffect(() => {
    const selected = list.current?.querySelector<HTMLElement>("[aria-pressed=true]");
    const clicked = pointerChoice.current;
    pointerChoice.current = null;
    // Keep partially visible rows under the pointer between clicks.
    if (selected && selected !== clicked) {
      const parent = selected.closest("details");
      if (parent) parent.open = true;
      selected.scrollIntoView({ block: "nearest" });
    }
  }, [tree, pendingKey]);
  const props = (item: ReportInsert, name: string) => {
    const description = label(item) + " · " + name;
    return {
      title: description,
      "aria-label": description,
      "aria-pressed": pendingKey === insertKey(item),
      "data-source-kind": item.kind,
      "data-sample-id": item.sampleId,
      "data-plot-id": "plotId" in item ? item.plotId : undefined,
      "data-gate-id": item.kind === "gates" ? item.gateId : undefined,
      disabled: locked,
      draggable: !locked,
      onDragStart: (e: DragEvent<HTMLButtonElement>) => start(e, item),
      onDragEnd: end,
      onClick: (e: React.MouseEvent) => {
        if (!e.detail) apply(item);
        else if (e.detail === 1) {
          if (pendingKey !== insertKey(item)) pointerChoice.current = e.currentTarget;
          arm(item);
        }
      },
      onDoubleClick: () => apply(item),
    };
  };
  const sections = Array.from(owners.values()).map(({ source: { sample: s }, plots, gates, tables }) => {
    const specimen = workspace.experiment_hierarchy?.nodes.find(
      (n) => n.kind === "specimen" && n.sample_ids.includes(s.id),
    );
    const header = [s.location?.well, s.name, s.id].filter(Boolean).join(" · ");
    const title = [specimen?.name, header].filter(Boolean).join(" / ");
    const visible = plots.filter((p) => matches(title, p.label, p.source.plot.id));
    const showGate = (g: InsertOwner["gates"][number]) => (
      <button
        type="button"
        key={g.id}
        className="ri-gate"
        {...props({ kind: "gates", sampleId: s.id, gateId: g.id }, header + " · " + g.label + " · " + g.id)}
      >
        <span>{g.label}</span>
        <small>{g.id}</small>
      </button>
    );
    const parents = new Map(s.gates.map((g) => [g.id, g.owner_plot_id]));
    const available = gates.filter((g) => matches(title, g.label, g.id));
    const all: ReportInsert = { kind: "gates", sampleId: s.id };
    const whole = !!gates.length && matches(title, label(all)) && insertBinding(owners, all, stats);
    const dataTables = tables.map(kind => ({kind, sampleId: s.id})).filter(item =>
      matches(title, label(item), item.kind));
    if (!visible.length && !whole && !dataTables.length && !(tree && available.length)) return null;
    return (
      <details open key={s.id}>
        <summary title={title}>
          <span>{header}</span>
        </summary>
        {visible.map((p) => {
          const plot = p.source.plot;
          const row = { sampleId: s.id, plotId: plot.id };
          const duplicate = plots.some((other) => other !== p && other.source.plot.name === plot.name);
          const name = plot.name + (duplicate ? " · " + plot.id : "");
          const desc = [header, p.label, plot.id].join(" · ");
          return (
            <div key={p.key}>
              <div className="ri-row">
                <button type="button" className="ri-plot" {...props({ ...row, kind: "plot" }, desc)}>
                  {!tree && <img alt="" src={p.url} draggable={false} loading="lazy" />}
                  <span>{name}</span>
                </button>
                {stats && (
                  <button type="button" className="ri-pair" {...props({ ...row, kind: "plotWithStats" }, desc)}>
                    <PanelsTopLeft size={14} aria-hidden />
                  </button>
                )}
                {stats && (
                  <button type="button" className="ri-stats" {...props({ ...row, kind: "plotStats" }, desc)}>
                    <Table2 size={14} aria-hidden />
                  </button>
                )}
              </div>
              {tree && available.filter((g) => parents.get(g.id) === plot.id).map(showGate)}
            </div>
          );
        })}
        {dataTables.map(item => {
          const Icon = item.kind === "matrix" ? Grid3X3 : SlidersHorizontal;
          return (
            <button type="button" key={item.kind} className="ri-data" {...props(item, header)}>
              <Icon size={13} aria-hidden />
              <span>{label(item)}</span>
            </button>
          );
        })}
        {whole && (
          <button type="button" className="ri-gates" {...props(all, header)}>
            <Table2 size={13} aria-hidden />
            <span>
              {label(all)} · {s.gates.length}
            </span>
          </button>
        )}
        {tree &&
          available.filter((g) => !visible.some((p) => p.source.plot.id === parents.get(g.id))).map(showGate)}
      </details>
    );
  });
  return (
    <aside
      className="report-sources"
      data-pending={!!pending}
      data-view={tree ? "tree" : "workspace"}
      aria-label={l("Report sources", "报告来源")}
    >
      <div className="ri-tabs">
        <button
          type="button"
          data-source-tab="workspace"
          aria-pressed={!tree}
          onClick={() => showTree(false)}
        >
          <LayoutGrid size={13} aria-hidden />
          {l("Workspace", "工作区")}
        </button>
        <button type="button" data-source-tab="tree" aria-pressed={tree} onClick={() => showTree(true)}>
          <FolderTree size={13} aria-hidden />
          {l("Tree", "实验树")}
        </button>
        <button
          type="button"
          className="ri-close"
          aria-label={l("Close sources", "收起来源")}
          onClick={close}
        >
          <X size={14} />
        </button>
      </div>
      <label className="ri-filter">
        <Search size={13} aria-hidden />
        <input
          type="search"
          aria-label={l("Filter sources", "筛选来源")}
          placeholder={l("Filter sources", "筛选来源")}
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <div className="ri-prompt" role="status">
        {locked ? (
          <span>{l("Unlock position to insert.", "请先解除位置锁定。")}</span>
        ) : pending ? (
          <>
            <span title={summary}>
              {target ? (
                <>
                  {summary}
                  <br />
                  {l("Click page · Esc cancels", "单击纸张放置 · Esc 取消")}
                </>
              ) : (
                l("Source unavailable", "来源不可用")
              )}
            </span>
            <button
              type="button"
              className="ri-apply"
              disabled={!target}
              aria-label={l("Insert now", "立即插入")}
              title={l("Insert now", "立即插入")}
              onClick={() => apply(pending)}
            >
              <Plus size={15} />
            </button>
            <button
              type="button"
              className="ri-cancel"
              aria-label={l("Cancel placement", "取消放置")}
              onClick={cancel}
            >
              <X size={14} />
            </button>
          </>
        ) : (
          <span>
            {l("Drag onto page · Click to place", "拖至纸张 · 单击待放置")}
            <br />
            {l("Double-click or Enter to insert", "双击或按 Enter 直接插入")}
          </span>
        )}
      </div>
      <div ref={list} className="ri-list">
        {sections.some(Boolean) ? sections : <small>{l("No available sources", "无可用来源")}</small>}
      </div>
    </aside>
  );
}
