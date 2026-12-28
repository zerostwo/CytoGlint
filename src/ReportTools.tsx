import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, FileText, X } from "lucide-react";
import {
  archiveReports,
  changeReports,
  readReports,
  reportState,
  travelReports,
  type ArchivedReports,
  type ReportState,
} from "./report-library";
import { applyReport, automaticReport, copyReport, fileReport, sampleTemplate, saveSampleTemplate, type ReportClip } from "./report-transfer";
import { nextTreeCopy } from "./scope-tree";
import { sampleOptionKey } from "./report-preferences";
import type { ScopeOptions } from "./scope-layout";
import type { ReportLayout } from "./report-layout";
import type { Sample, Workspace } from "./types";
import "./styles/ReportTools.css";

export type ReportTools = {
  has: (id: string) => boolean;
  canPaste: boolean;
  copyOrder?: number;
  source?: string;
  canUndo: boolean;
  canRedo: boolean;
  open: (id: string, print?: boolean | "pdf", insert?: import("./report-insert").ReportInsert) => void;
  copy: (id: string, doc?: ReportLayout) => void;
  paste: (ids: string[], sourceId?: string, accept?: (doc: ReportLayout) => void) => void;
  importFile: (ids: string[]) => void;
  exportFile?: (id: string) => void;
  reset: (ids: string[]) => void;
  undo: () => void;
  redo: () => void;
  read: (id: string) => ReportLayout | undefined;
  record: (id: string, layout?: ReportLayout) => void;
};

type Row = { id: string; name: string; pages?: number; changed: boolean; error?: string };
type Pending = {
  rows: Row[];
  clip?: ReportClip;
  error?: string;
  scope: string;
  workspace: Workspace;
  before: ReportState;
  next: ReportState;
  accept?: (doc: ReportLayout) => void;
};

function Preview({
  pending: p,
  zh,
  apply,
  close,
}: {
  pending: Pending;
  zh: boolean;
  apply: () => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const l = (en: string, cn: string) => (zh ? cn : en);
  const errors = p.rows.filter((r) => r.error).length;
  const count = p.rows.length;
  return createPortal(
    <dialog
      className="ff-preferences report-transfer"
      aria-labelledby="rt-title"
      ref={ref}
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <strong id="rt-title">
          {p.clip
            ? l("Paste report template", "粘贴报告模板")
            : l("Restore automatic reports", "恢复自动报告")}
        </strong>
        <button aria-label={l("Close", "关闭")} onClick={close}>
          <X size={14} />
        </button>
      </header>
      <div className="rt-content">
        {p.clip && (
          <div className="rt-source">
            <FileText size={15} />
            <b title={p.clip.name}>{p.clip.name}</b>
            <span>
              {p.clip.pages} {l("pages", "页")}
            </span>
            <ArrowRight size={14} />
            <strong>
              {count} {l("samples", "个样本")}
            </strong>
          </div>
        )}
        <div className="rt-scroll">
          <table>
            <thead>
              <tr>
                <th>{l("Sample", "样本")}</th>
                <th>{l("Current report", "当前报告")}</th>
                <th>{l("After applying", "应用后")}</th>
              </tr>
            </thead>
            <tbody>
              {p.rows.map((r) => (
                <tr key={r.id} data-sample-id={r.id} data-error={!!r.error}>
                  <td>{r.name}</td>
                  <td>{r.changed ? l("Custom", "自定义") : l("Automatic", "自动")}</td>
                  <td>
                    {r.error ||
                      (p.clip
                        ? l("Replace", "替换") + " · " + r.pages + l(" pages", " 页")
                        : l("Automatic", "自动"))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {p.clip?.staticContent && (
          <div className="rt-note">
            {l(
              "Fixed text and pictures stay the same. Check sample labels.",
              "固定文字和图片保持原样，请核对样本标注。",
            )}
          </div>
        )}
        {(errors > 0 || p.error) && (
          <div role="alert">
            {p.error ||
              l(errors + " incompatible. No reports changed.", errors + " 项不匹配，未修改任何报告。")}
          </div>
        )}
      </div>
      <footer>
        <span>{l("Analysis and events are unchanged.", "分析和事件保持不变。")}</span>
        <button className="rt-cancel" onClick={close}>
          {l("Cancel", "取消")}
        </button>
        <button className="rt-apply" disabled={!!p.error || !!errors} onClick={apply}>
          {p.clip ? l("Apply", "应用") : l("Restore", "恢复")} ({count})
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}

type Options = {
  workspace?: Workspace | null;
  readOptions: (key: string) => ScopeOptions;
  projectViews: (owner: Workspace) => Workspace;
  well?: string;
  zh: boolean;
  notify: (message: string) => void;
  fail: (message: string) => void;
  validate: (reports?: ArchivedReports) => void;
  open: ReportTools["open"];
};

export function useReportTools({ workspace, readOptions, projectViews, well, zh, notify, fail, validate, open }: Options) {
  const scope = well ?? "";
  const l = (en: string, cn: string) => (zh ? cn : en);
  const [books, replace] = useState(() => new Map<string, ReportState>());
  const [pending, preview] = useState<Pending>();
  const [clipboard, put] = useState<{ scope: string; order: number; clip?: ReportClip }>();
  const clip = clipboard?.scope === scope ? clipboard.clip : undefined;
  const [empty] = useState(() => reportState());
  const state = books.get(scope) ?? empty;
  const latest = useRef({ workspace, state, scope });
  useLayoutEffect(() => {
    latest.current = { workspace, state, scope };
  });
  const samples = new Map(workspace?.samples.map((s) => [s.id, s]));
  const available = new Set(samples.keys());
  const archive = useMemo(
    () => (workspace ? archiveReports(workspace, state.docs) : undefined),
    [workspace, state.docs],
  );
  const message = (e: unknown) => String(e instanceof Error ? e.message : e);
  const missing = l("Report source changed. Reopen the report.", "报告来源已变化，请重新打开。");
  const check = (before: ReportState, next: ReportState) => {
    if (
      !workspace ||
      latest.current.workspace !== workspace ||
      latest.current.scope !== scope ||
      latest.current.state !== before
    )
      throw Error(missing);
    try {
      validate(archiveReports(workspace, next.docs));
    } catch {
      throw Error(
        l(
          "Project settings exceed 1 MiB. Reduce report images or saved views.",
          "项目设置超过 1 MiB，请缩小插图或减少保存的视图。",
        ),
      );
    }
  };
  const save = (before: ReportState, next: ReportState) => {
    check(before, next);
    replace((old) => new Map(old).set(scope, next));
  };
  const template = (id: string, doc?: ReportLayout) => {
    if (!workspace || latest.current.workspace !== workspace ||
        latest.current.scope !== scope || latest.current.state !== state) throw Error(missing);
    const projected = projectViews(workspace);
    const owners = projected.samples.filter(s => s.id === id);
    if (owners.length !== 1) throw Error(missing);
    const sample = owners[0], options = readOptions(sampleOptionKey(id));
    const layout = doc ?? state.docs.get(id) ?? automaticReport(sample, projected, options);
    return { sample, layout: sampleTemplate(layout, options) };
  };
  const source = (id: string, doc?: ReportLayout) => {
    const { sample, layout } = template(id, doc);
    return copyReport(layout, sample, zh);
  };
  const prepare = (ids: string[], from?: ReportClip, accept?: Pending["accept"]) => {
    if (
      !workspace ||
      latest.current.workspace !== workspace ||
      latest.current.state !== state ||
      latest.current.scope !== scope
    )
      return fail(missing);
    const targets = [...new Set(ids)].filter((id) =>
      from ? ids.length === 1 || from.sourceId !== id : state.docs.has(id),
    );
    if (!targets.length) return fail(l("No report targets.", "没有可应用的目标报告。"));
    const changes = new Map<string, ReportLayout | undefined>();
    const rows: Row[] = [];
    const projected = new Map(projectViews(workspace).samples.map(s => [s.id, s]));
    for (const id of targets) {
      const sample = projected.get(id);
      const row: Row = { id, name: sample ? sampleName(sample) : id, changed: state.docs.has(id) };
      try {
        if (!sample) throw Error(missing);
        const doc = from ? applyReport(from, sample, zh) : undefined;
        changes.set(id, doc);
        row.pages = doc?.pages.length;
      } catch (e) {
        row.error = message(e);
      }
      rows.push(row);
    }
    const next = changeReports(state, changes);
    let error: string | undefined;
    if (changes.size === rows.length) {
      try {
        check(state, next);
      } catch (e) {
        error = message(e);
      }
    }
    preview({ rows, clip: from, scope, workspace, before: state, next, error, accept });
  };
  const travel = (redo: boolean) => {
    const next = travelReports(state, available, redo);
    if (!next) return fail(missing);
    try {
      save(state, next);
      notify(
        redo ? l("Report change redone", "已重做报告更改") : l("Report change undone", "已撤销报告更改"),
      );
    } catch (e) {
      fail(message(e));
    }
  };
  const tools: ReportTools = {
    has: (id) => state.docs.has(id),
    read: (id) => state.docs.get(id),
    canPaste: !!clip,
    copyOrder: clipboard?.order,
    source: clip?.sourceId,
    canUndo: !!state.past.at(-1)?.every((r) => available.has(r.id)),
    canRedo: !!state.future.at(-1)?.every((r) => available.has(r.id)),
    open,
    record(id, doc) {
      if (!available.has(id)) throw Error(missing);
      save(state, changeReports(state, new Map([[id, doc]]), true));
    },
    copy(id, doc) {
      const order = nextTreeCopy();
      try {
        const copy = source(id, doc);
        put({ scope, order, clip: copy });
        if (!doc) notify(l("Report template copied", "已复制报告模板"));
      } catch (e) {
        put({ scope, order });
        if (doc) throw e;
        fail(message(e));
      }
    },
    paste(ids, sourceId, accept) {
      try {
        const from = sourceId ? source(sourceId) : clip;
        if (!from) return fail(l("Copy a report first.", "请先复制报告。"));
        prepare(ids, from, accept);
      } catch (e) {
        fail(message(e));
      }
    },
    reset: (ids) => prepare(ids),
    exportFile(id) {
      try {
        const { layout, sample } = template(id);
        saveSampleTemplate(layout, sample, zh, notify);
      } catch (e) {
        fail(message(e));
      }
    },
    importFile(ids) {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "application/json,.json";
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          if (file.size > 16_000_000) throw Error(l("Template too large", "报告模板过大"));
          prepare(ids, { ...fileReport(await file.text(), zh), name: file.name });
        } catch (e) {
          fail(message(e));
        }
      };
      input.click();
    },
    undo: () => travel(false),
    redo: () => travel(true),
  };
  const confirm = () => {
    if (!pending || pending.error || pending.rows.some((r) => r.error)) return;
    try {
      if (pending.scope !== scope || pending.workspace !== workspace) throw Error(missing);
      if (pending.accept) {
        check(pending.before, pending.next);
        pending.accept(pending.next.docs.get(pending.rows[0].id)!);
      } else {
        save(pending.before, pending.next);
        notify(l("Reports updated", "已更新报告") + " · " + pending.rows.length);
      }
      preview(undefined);
    } catch (e) {
      preview({ ...pending, error: message(e) });
    }
  };
  return {
    archive,
    tools,
    dialog: pending && (
      <Preview pending={pending} zh={zh} apply={confirm} close={() => preview(undefined)} />
    ),
    clear() {
      replace(new Map());
      put(undefined);
      preview(undefined);
    },
    restore(w: Workspace, raw: unknown, key?: string) {
      const { docs, skipped } = readReports(w, raw);
      replace((old) => new Map(old).set(key ?? "", reportState(docs)));
      return skipped;
    },
  };
}
function sampleName(s: Sample) {
  return [s.location?.well, s.display_name || s.name || s.id].filter(Boolean).join(" · ");
}
