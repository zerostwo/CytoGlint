import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Trash2 } from "lucide-react";
import { useI18n } from "./i18n";
import { deleteGates, gateDeleteImpactMany } from "./bridge";
import type { Sample } from "./types";
import type { GateManagerProps } from "./GateManager";
import { gateRemovalReview } from "./gate-manager-delete";
import AfDeletionNotice from "./AfDeletionNotice";

type DeletionContext = Pick<GateManagerProps, "busy" | "samples" | "onRun"> & { sample?: Sample };

type Review = {
  logical: boolean;
  sample: Sample;
  ids: string[];
  loading: boolean;
  error?: string;
  report?: ReturnType<typeof gateRemovalReview>;
};

function DeleteDialog({
  review,
  manager,
  close,
  done,
}: {
  review: Review;
  manager: DeletionContext;
  close: () => void;
  done: () => void;
}) {
  const { locale, t, diagnostic } = useI18n(),
    zh = locale === "zh-CN";
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector<HTMLButtonElement>(".gm-cancel")?.focus({ preventScroll: true });
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    if (error) dialog.current?.querySelector(".gm-delete-body")?.scrollTo(0, 0);
  }, [error]);
  const { report, ids, sample } = review;
  const stale = review.logical ? !manager.samples.includes(sample) : manager.sample !== sample;
  const blocked =
    stale || manager.busy || review.loading || !!review.error || deleting || !report?.canDelete || !!error;
  const failure = zh
    ? "无法完成操作，请重新检查所选门。"
    : "Could not complete this operation. Review your selection again.";
  const confirm = async () => {
    if (blocked || lock.current) return;
    lock.current = true;
    setDeleting(true);
    let detail = "";
    try {
      const ok = await manager.onRun(async () => {
        try {
          // One atomic command for the original selection, never one per row
          // and never augment the request with calculated dependencies.
          return await deleteGates(sample.id, ids);
        } catch (e) {
          detail = e instanceof Error ? e.message : String(e);
          throw e;
        }
      });
      if (ok) done();
      else setError(detail ? diagnostic(detail) : failure);
    } catch (e) {
      setError(diagnostic(e instanceof Error ? e.message : String(e)));
    } finally {
      lock.current = false;
      setDeleting(false);
    }
  };
  const title = review.logical
    ? zh ? "删除全部逻辑门" : "Delete all logical gates"
    : zh ? "删除所选门" : "Delete selected gates";
  const caption = review.logical ? [sample.location?.well, sample.name, sample.id].filter(Boolean).join(" · ") : sample.name;
  return createPortal(
    <dialog
      className="gm-delete"
      ref={dialog}
      aria-label={title}
      aria-busy={review.loading || deleting}
      onCancel={(e) => {
        e.preventDefault();
        if (!lock.current) close();
      }}
    >
      <header>
        <Trash2 size={15} />
        <strong>{title}</strong>
        <span title={caption}>{caption}</span>
      </header>
      <div className="gm-delete-body">
        {review.loading && (
          <p role="status">{zh ? "正在核对受影响的门和图…" : "Checking affected gates and plots…"}</p>
        )}
        {review.error && <p role="alert">{diagnostic(review.error)}</p>}
        {stale && !deleting && (
          <p role="alert">
            {zh ? "样本已更新，请重新审核。" : "Sample changed. Review the selection again."}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        {report && (
          <>
            {!report.canDelete ? (
              <p role="alert">
                {report.protectedRows.length
                  ? t("controlGates.protectedGate")
                  : zh
                    ? "无法删除所选门，请调整选择。"
                    : "This selection cannot be deleted."}
              </p>
            ) : (
              <p>
                {zh ? "一次撤销可恢复门和图的群体选择。" : "One undo restores gates and plot populations."}
              </p>
            )}
            {report.canDelete && report.references > 0 && (
              <p role="alert">
                <AlertTriangle size={14} />
                {zh
                  ? "撤销不会恢复已移除的参考关联，请重新指定。"
                  : "Undo does not restore removed reference associations. Reassign them if needed."}
              </p>
            )}
            <h3>
              {t("plots.removedGates")} · {report.rows.length}
            </h3>
            <ul className="gm-effects">
              {report.rows.map((row) => (
                <li key={row.gate.id} data-locked={row.protected || undefined}>
                  <span>{row.gate.name}</span>
                  <small>
                    {row.selected
                      ? zh
                        ? "已选"
                        : "Selected"
                      : row.logical
                        ? zh
                          ? "依赖逻辑门"
                          : "Dependent logical gate"
                        : zh
                          ? "关联门"
                          : "Dependent gate"}
                    {row.reference && (zh ? " · 参考关联" : " · Reference")}
                    {row.protected && (zh ? " · 受保护" : " · Protected")}
                  </small>
                </li>
              ))}
            </ul>
            <h3>
              {zh ? "受影响的图" : "Affected plots"} · {report.plots.length}
            </h3>
            {report.plots.length ? (
              <ul className="gm-effects">
                {report.plots.map(({ plot, reset }) => (
                  <li key={plot.id}>
                    <span>
                      {plot.name}
                      {!plot.visible && (zh ? " · 已隐藏" : " · Hidden")}
                    </span>
                    <small>
                      {reset
                        ? zh
                          ? "重置为全部事件"
                          : "Reset to all events"
                        : zh
                          ? "门、标记或群体更新"
                          : "Gate, marker or population update"}
                    </small>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t("plots.none")}</p>
            )}
            {report.retained.length > 0 && (
              <p className="gm-retained">
                {zh ? "保留以下门，父群体改为全部事件。" : "These gates will remain under All events."}{" "}
                {report.retained.map((g) => g.name).join(zh ? "、" : ", ")}
              </p>
            )}
            {report.canDelete && (
              <AfDeletionNotice
                samples={manager.samples}
                sampleId={sample.id}
                removedGateIds={report.removed}
              />
            )}
          </>
        )}
      </div>
      <footer>
        {report && report.rows.length > 8 && (
          <small>
            {zh
              ? `已选 ${ids.length} · 共删除 ${report.rows.length}`
              : `${ids.length} selected · ${report.rows.length} to remove`}
          </small>
        )}
        <button className="gm-cancel" type="button" disabled={deleting} onClick={close}>
          {t("plots.cancel")}
        </button>
        <button className="gm-confirm" type="button" disabled={blocked} onClick={() => void confirm()}>
          {deleting ? (zh ? "删除中…" : "Deleting…") : t("plots.confirmDelete")}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}

export function useGateDeletion(manager: DeletionContext, clear?: () => void) {
  const [review, show] = useState<Review>();
  const { locale } = useI18n();
  const open = async (ids: string[], logicalOwner?: Sample) => {
    const sample = logicalOwner ?? manager.sample;
    if (!sample || manager.busy || review || ids.length < (logicalOwner ? 1 : 2)) return;
    if (logicalOwner && !manager.samples.includes(logicalOwner)) return;
    const request = { sample, ids: [...ids], loading: true, logical: !!logicalOwner };
    show(request);
    let report: Review["report"], error: string | undefined;
    try {
      const ok = await manager.onRun(async () => {
        try {
          report = gateRemovalReview(
            sample, request.ids, await gateDeleteImpactMany(sample.id, request.ids),
            logicalOwner ? "logical" : "selection",
          );
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
      });
      if (!ok) report = undefined;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    if (!report && !error)
      error =
        locale === "zh-CN"
          ? "删除预览与当前选择不符。请重新选择。"
          : "Deletion preview does not match the current selection. Select the gates again.";
    // A slow response must not reopen a cancelled review.
    show((current) => (current === request ? { ...request, loading: false, report, error } : current));
  };
  const close = () => show(undefined);
  return {
    open,
    dialog: review && (
      <DeleteDialog
        review={review}
        manager={manager}
        close={close}
        done={() => {
          close();
          clear?.();
        }}
      />
    ),
  };
}
