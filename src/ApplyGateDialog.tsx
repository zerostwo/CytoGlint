import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { useI18n } from "./i18n";
import type { Gate, Sample } from "./types";
import { gatePlotTargets } from "./gate-plot-targets";
import { useDisplayChannels } from "./AliasContext";
import "./styles/ApplyGateDialog.css";

interface Props {
  sample: Sample;
  gate: Gate;
  batch?: import("./gate-plot-targets").GateBatch;
  busy: boolean;
  onApply: (plotIds: string[]) => Promise<boolean>;
  onClose: () => void;
}

export default function ApplyGateDialog({ sample, gate, batch, busy, onApply, onClose }: Props) {
  const { locale, t, diagnostic } = useI18n(),
    zh = locale === "zh-CN";
  const dialog = useRef<HTMLDialogElement>(null),
    lock = useRef(false);
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  // Work with the live gate, never a selection left behind in a closed menu.
  const source = sample.gates.find((g) => g.id === gate.id);
  const channels = useDisplayChannels(sample);
  const rows = useMemo(() => source ? gatePlotTargets(sample, source, channels, zh, t) : [],
    [sample, source, channels, zh, t]);
  const eligible = rows.filter((r) => !r.blocked && !batch?.exclusions.has(r.plot.id));
  const following = batch?.following ?? [];
  const checkedIds = new Set(checked);
  const selected = eligible.filter((r) => checkedIds.has(r.plot.id)).map((r) => r.plot.id);
  const followingLabel = batch?.label ?? (zh ? "所有后续图" : "All following plots");
  const allLabel = zh ? "全选" : "Select all";
  const disabled = pending || busy;
  const apply = async () => {
    if (disabled || !selected.length || lock.current || !source) return;
    lock.current = true;
    setError("");
    setPending(true);
    try {
      if (await onApply(selected)) onClose();
      else
        setError(
          zh ? "未应用，请核对目标图和门的依赖关系。" : "Could not apply the gate. Check plot dependencies.",
        );
    } catch (e) {
      setError(diagnostic(e instanceof Error ? e.message : String(e)));
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const title = zh ? "应用门到多张图" : "Apply gate to plots";
  return (
    <dialog
      className="modal apply-gate-dialog"
      ref={dialog}
      aria-labelledby="apply-gate-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!disabled) onClose();
      }}
    >
      <div className="modal-heading">
        <h2 id="apply-gate-title">{title}</h2>
        <button
          className="icon-button"
          disabled={disabled}
          aria-label={zh ? "关闭" : "Close"}
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      <div className="apply-gate-source">
        <strong>{source?.name ?? gate.name}</strong>
        <span>{sample.name}</span>
      </div>
      <div className="apply-gate-tools">
        <button
          className="button"
          aria-label={followingLabel}
          disabled={disabled || !following.length}
          onClick={() => setChecked(following)}
        >
          {followingLabel} · {following.length}
        </button>
        <button
          className="button"
          aria-label={allLabel}
          disabled={disabled || !eligible.length}
          onClick={() => setChecked(eligible.map((r) => r.plot.id))}
        >
          {allLabel} · {eligible.length}
        </button>
        <button className="button" disabled={disabled || !selected.length} onClick={() => setChecked([])}>
          {zh ? "清空选择" : "Clear"}
        </button>
        <span role="status">
          {zh ? "已选" : "Selected"} {selected.length} / {eligible.length}
        </span>
      </div>
      <div className="apply-gate-plots">
        <table>
          <thead>
            <tr>
              <th>{zh ? "目标图" : "Target plot"}</th>
              <th>{zh ? "当前群体" : "Current population"}</th>
              <th>{zh ? "状态" : "Status"}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ plot, blocked: reason, label, axes, title: caption, kind, population, note: state }) => {
              const exclusion = batch?.exclusions.get(plot.id);
              const blocked = reason || exclusion;
              const note = exclusion || state;
              const title = exclusion ? caption + " · " + exclusion : caption;
              const active = !blocked && checkedIds.has(plot.id);
              return (
                <tr key={plot.id} data-plot-id={plot.id} data-selected={active} data-disabled={!!blocked}>
                  <td>
                    <label title={title}>
                      <input
                        type="checkbox"
                        aria-label={label}
                        aria-description={title}
                        checked={active}
                        disabled={disabled || !!blocked}
                        onChange={(e) =>
                          setChecked(
                            e.target.checked
                              ? [...selected, plot.id]
                              : selected.filter((id) => id !== plot.id),
                          )
                        }
                      />
                      <span>{label}<small>{axes}</small></span>
                    </label>
                  </td>
                  <td title={population}>{population}</td>
                  <td title={title}>{kind}{note && <small>{note}</small>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!source || source.available === false || error ? (
        <p className="inline-error" role="alert">
          {error || t("availability.unavailable")}
        </p>
      ) : (
        <p className="muted">
          {zh
            ? "同步更新下游门和统计，可一次撤销。"
            : "Updates downstream gates and statistics. Undo restores all changes."}
        </p>
      )}
      <footer className="modal-footer">
        <button className="button" disabled={disabled} onClick={onClose}>
          {zh ? "取消" : "Cancel"}
        </button>
        <button
          className="button primary"
          disabled={disabled || !selected.length}
          onClick={() => void apply()}
        >
          <Check size={14} />
          {zh ? "应用" : "Apply"}
        </button>
      </footer>
    </dialog>
  );
}
