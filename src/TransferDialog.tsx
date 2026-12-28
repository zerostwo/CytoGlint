import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, Link2, Unlink, X } from "lucide-react";
import { useI18n } from "./i18n";
import { useOrdinaryGainCheck } from "./OrdinaryGainCheck";
import { applyCompensationTransfer, previewCompensationTransfer } from "./bridge";
import {
  checkedTransfer,
  copyFreezesFit,
  linkSource,
  transferInput,
  type CompensationAction,
  type TransferInput,
  type TransferMode,
  type TransferPreview,
} from "./compensation-tree";
import { formatFieldValue, formatNumber } from "./display-number";
import { hierarchyPath } from "./experiment-hierarchy";
import type { Workspace } from "./types";
import "./styles/TransferDialog.css";
import OrdinaryLinkDialog from "./OrdinaryLinkDialog";

export type TransferProps = {
  workspace: Workspace;
  action: CompensationAction;
  busy: boolean;
  close: () => void;
  run: (action: () => Promise<Workspace>, message?: string) => Promise<boolean>;
  reviewedGains?: ReturnType<typeof useOrdinaryGainCheck>;
};
type Preview = { input: TransferInput; result: TransferPreview };
const percent = (v: number | null, peer: number | null) =>
  v === null ? "—" : formatFieldValue(String(v), peer === null ? undefined : String(peer), 2) + "%";
export default function TransferDialog(props: TransferProps) {
  return props.action.specimenLink ? <OrdinaryLinkDialog {...props}/> : <SampleTransferDialog {...props}/>;
}
function SampleTransferDialog(props: TransferProps) {
  const { locale, diagnostic } = useI18n();
  const zh = locale === "zh-CN";
  const l = (en: string, cn: string) => (zh ? cn : en);
  const { workspace: w, action: a } = useRef(props).current;
  const { close, busy, run } = props;
  const aggregate = a.clip && "aggregate" in a.clip ? a.clip : undefined;
  const [mode, setMode] = useState<TransferMode>(aggregate ? "independent" : a.kind === "paste" ? "copy" : a.kind);
  const [failure, fail] = useState("");
  const [preview, review] = useState<Preview>();
  const [saving, save] = useState(false);
  const [retry, refresh] = useState(0);
  const locked = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const byId = useMemo(() => new Map(w.samples.map((s) => [s.id, s])), [w]);
  const paths = useMemo(() => {
    const h = w.experiment_hierarchy;
    return new Map(h?.nodes.flatMap((n) => n.sample_ids.map((id) => [id, hierarchyPath(h, n)] as const)));
  }, [w]);
  const sourceId = a.clip?.source ?? a.source;
  const source = sourceId ? byId.get(sourceId) : undefined;
  const aggregateNode = aggregate && w.experiment_hierarchy?.nodes.find(n => n.id === aggregate.node);
  const stale = props.workspace !== w;
  const publication = mode === "publish" || mode === "unpublish";
  const removing = mode === "unlink" || mode === "unpublish";
  const submitted = busy || saving;
  const switchable = !aggregate && a.kind === "paste";
  const canLink = switchable && sourceId && linkSource(w, a.ids) === sourceId;
  const label = (id: string | null) => {
    if (!id) return l("Independent", "独立");
    const s = byId.get(id);
    if (s) return (s.display_name ?? s.name) + " · " + s.id;
    return (
      w.experiment_hierarchy?.nodes.find(
        (n) => n.control?.kind === "ordinary_specimen" && "specimen:" + n.control.specimen_id === id,
      )?.name ?? id
    );
  };
  const dismiss = () => {
    if (!locked.current && !busy) close();
  };
  const error = (e: unknown) => diagnostic(e instanceof Error ? e.message : String(e));
  const reason = (message: string) => {
    const match = /^Ordinary parameter is (absent from|ambiguous in) destination: (.+)$/.exec(message);
    if (!aggregate || !match) return diagnostic(message);
    return (match[1] === "absent from" ? l("Missing target channel","目标缺少通道")
      : l("Ambiguous target channel","目标通道名称重复")) + " · " + match[2];
  };
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useEffect(() => {
    let active = true;
    if (!stale) {
      void (async () => {
        try {
          const input = transferInput(w, a, mode);
          const result = checkedTransfer(input, await previewCompensationTransfer(input), w);
          if (active) review({ input, result });
        } catch (e) {
          if (active) fail(error(e));
        }
      })();
    }
    return () => {
      active = false;
    };
  }, [w, a, mode, stale, retry]);
  const result = preview?.input.mode === mode ? preview.result : undefined;
  const rows = result?.rows;
  const linked = rows?.filter((r) => r.link_after).length ?? 0;
  const targets = useMemo(() => rows?.map((r) => r.sample_id) ?? [], [rows]);
  const ownGains = useOrdinaryGainCheck(w, !props.reviewedGains && !removing, source, aggregate?.node, targets);
  const gains = props.reviewedGains ?? ownGains;
  const invalid = rows?.filter((r) => r.blocked).length ?? 0;
  const manual = new Set(rows?.filter((r) =>
    !r.blocked && copyFreezesFit(byId.get(r.sample_id), mode)
  ).map((r) => r.sample_id));
  const noChange =
    !!rows &&
    !publication && !manual.size &&
    rows.every((r) => !r.blocked && !r.changed_cells && r.link_before === r.link_after);
  const warning = stale
    ? l("Workspace changed. Reopen the preview.", "工作区已更改，请重新预览。")
    : failure;
  const disabled =
    !!warning || !preview || !result || submitted || !!invalid || (!removing && gains.blocked);
  const title = {
    copy: l("Paste compensation", "粘贴补偿"),
    independent: l("Independent copy", "独立复制补偿"),
    link: l("Link compensation", "链接补偿"),
    unlink: l("Unlink compensation", "解除补偿链接"),
    publish: l("Link group to control", "将组链接到对照"),
    unpublish: l("Turn off group link", "关闭组链接"),
  }[mode];
  const action = {
    copy: l("Paste", "粘贴"),
    independent: l("Copy", "复制"),
    link: l("Link", "链接"),
    unlink: l("Unlink", "解除链接"),
    publish: l("Link group", "链接全组"),
    unpublish: l("Turn off", "关闭"),
  }[mode];
  const Icon = removing ? Unlink : mode === "copy" || mode === "independent" ? Copy : Link2;
  async function submit() {
    if (disabled || !preview || !result || locked.current) return;
    locked.current = true;
    save(true);
    try {
      let issue = "";
      const ok = await run(async () => {
        try {
          return await applyCompensationTransfer({ ...preview.input, base: result.base });
        } catch (e) {
          issue = error(e);
          throw e;
        }
      });
      if (ok) close();
      else {
        review(undefined);
        fail(issue || l("Unable to apply compensation.", "无法应用补偿。"));
      }
    } finally {
      locked.current = false;
      save(false);
    }
  }
  return createPortal(
    <dialog
      className="ff-preferences transfer-dialog"
      ref={dialog}
      aria-labelledby="transfer-title"
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <strong id="transfer-title">
          <Icon size={14} />
          {aggregate ? l("Paste aggregate compensation", "粘贴汇总补偿") : title}
        </strong>
        <button aria-label={l("Close", "关闭")} disabled={submitted} onClick={dismiss}>
          <X size={14} />
        </button>
      </header>
      <div className="mt-content">
        {a.sourceSaved && <div className="alert warning" role="status" data-auto-source-saved="">
          {l("Source applied. Cancel keeps the source and its existing links, without adding new links.",
            "来源补偿已应用。取消会保留来源和已有链接，不建立新链接。")}
          {rows?.some(r=>r.blocked==="Control samples cannot receive compensation transfers") &&
            <div data-auto-control-conflict="">{l("Move the linked control inputs outside the target group, then preview again.",
              "请将用作对照的管移出目标组，再重新预览。")}</div>}
        </div>}
        <div className="mt-source">
          {aggregate && <span data-aggregate-source={aggregate.specimen}>
            {l("Specimen aggregate", "标本汇总")} · <b>{aggregateNode && w.experiment_hierarchy
              ? hierarchyPath(w.experiment_hierarchy,aggregateNode) : aggregate.name}</b>
          </span>}
          {source && (
            <span title={paths.get(source.id)}>
              {l("Source", "来源")} · <b>{label(source.id)}</b>
            </span>
          )}
          {switchable && (
            <select
              data-transfer-mode=""
              aria-label={l("Mode", "方式")}
              value={mode}
              disabled={submitted}
              onChange={(e) => {
                if (e.target.value === mode) return;
                review(undefined);
                fail("");
                setMode(e.target.value as TransferMode);
              }}
            >
              <option value="copy">{l("Copy · auto link", "复制 · 自动判断链接")}</option>
              <option value="independent">{l("Independent copy", "独立复制")}</option>
              {canLink && <option value="link">{l("Follow control", "跟随对照")}</option>}
            </select>
          )}
          <span>{rows ? formatNumber(rows.length, 0) + l(" targets", " 个目标") : ""}</span>
        </div>
        {warning ? (
          <div role="alert" className="mt-warning">
            {warning}
            {!stale && (
              <button
                className="button compact"
                type="button"
                disabled={submitted}
                onClick={() => {
                  review(undefined);
                  fail("");
                  refresh((n) => n + 1);
                }}
              >
                {l("Retry", "重试")}
              </button>
            )}
          </div>
        ) : !rows ? (
          <p role="status">{l("Checking channels…", "正在检查通道…")}</p>
        ) : (
          <>
            {rows.length > 0 && (
              <div className="mt-targets">
                <div className="mt-row mt-head">
                  <strong>{l("Sample", "样本")}</strong>
                  <strong>{l("Link before → after", "链接前 → 后")}</strong>
                  <strong>{l("Changes", "变化数")}</strong>
                </div>
                {rows.map((r, i) => {
                  const id = r.sample_id,
                    s = byId.get(id);
                  const mapped = r.channels.filter((c) => c.target !== null).length;
                  return (
                    <details
                      key={mode + ":" + id}
                      data-transfer-target={id}
                      data-blocked={!!r.blocked}
                      open={!!r.blocked || (i === 0 && rows.length < 4)}
                    >
                      <summary className="mt-row">
                        <span title={paths.get(id)}>
                          {s?.location?.well && <em>{s.location.well} · </em>}
                          {s?.display_name ?? s?.name ?? id}
                          <small> · {id}</small>
                          {manual.has(id) && <strong className="mt-manual"> · {l("Auto → manual", "自动 → 手动")}</strong>}
                        </span>
                        <span title={label(r.link_before) + " → " + label(r.link_after)}>
                          {label(r.link_before)} → <b>{label(r.link_after)}</b>
                        </span>
                        <span>{r.blocked ? l("Blocked", "不可用") : formatNumber(r.changed_cells, 0)}</span>
                      </summary>
                      <div className="mt-detail">
                        {r.blocked && <div className="mt-warning">{reason(r.blocked)}</div>}
                        {paths.get(id) && <small>{paths.get(id)}</small>}
                        {!!r.channels.length && (
                          <div className="mt-map">
                            <b>
                              {l("Channels", "通道")} {mapped}/{r.channels.length}
                            </b>
                            {r.channels.map((c) => (
                              <span key={c.name} className={c.target === null ? "mt-warning" : ""}>
                                {c.name} · {aggregate ? "M" : "P"}{c.source + 1} →{" "}
                                {c.target === null ? l("missing", "缺失") : "P" + (c.target + 1)}
                              </span>
                            ))}
                          </div>
                        )}
                        {!!r.changes.length && (
                          <div className="mt-differences" aria-label={l("Spillover (%)", "溢出值 (%)")}>
                            {r.changes.map((c, j) => (
                              <div key={j}>
                                <span>
                                  {c.row} → {c.column}
                                </span>
                                <span>
                                  {percent(c.before, c.after)} → <b>{percent(c.after, c.before)}</b>
                                </span>
                              </div>
                            ))}
                            {r.changes.length < r.changed_cells && (
                              <small>
                                {l("First ", "显示前 ")}
                                {r.changes.length} / {r.changed_cells}
                              </small>
                            )}
                          </div>
                        )}
                      </div>
                    </details>
                  );
                })}
              </div>
            )}
            {!removing && <section className="sharing-settings mt-gain">{gains.panel}</section>}
          </>
        )}
      </div>
      <footer>
        <span role={invalid || manual.size ? "alert" : "status"}>
          {!invalid && manual.size > 0 && <strong className="mt-manual">
            {manual.size}{l(manual.size === 1 ? " target will switch to manual compensation. " : " targets will switch to manual compensation. ", " 个目标将转为手动补偿。")}
          </strong>}
          {invalid
            ? invalid + l(" incompatible · nothing applied", " 个不兼容 · 未应用")
            : removing
              ? l("Keep the current matrices.", "保留当前矩阵。")
              : !rows
                ? ""
                : noChange
                  ? l("Matrix and link already match.", "矩阵和链接相同。")
                  : mode === "independent"
                    ? l("Remove links and keep a separate matrix.", "解除链接，保留独立矩阵。")
                    : mode === "copy"
                      ? linked
                        ? linked + l(" will follow the control after paste.", " 个目标粘贴后将跟随对照。")
                        : l("No control links after paste.", "粘贴后不链接对照。")
                      : mode === "publish"
                        ? l("New compatible samples will also follow this control.", "新增的兼容样本也将跟随此对照。")
                        : l("Future edits follow the control.", "后续随对照更新。")}
        </span>
        <button className="mt-cancel" disabled={submitted} onClick={dismiss}>
          {l("Cancel", "取消")}
        </button>
        <button data-transfer-submit="" disabled={disabled} onClick={() => void submit()}>
          {aggregate ? l("Paste", "粘贴") : action}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
