import { askConfirmation } from "./ask-confirmation";
import { gainStar, gainTitle, postGainFactor } from "./gain-indicator";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Copy, Download, RefreshCw, Trash2, X } from "lucide-react";
import type { Sample } from "./types";
import type { FitStore } from "./useFits";
import { checkedFit, mapFit, sourceForFit, type FitInput, type FitKind, type StoredFit } from "./fit-record";
import { analyzePopulation } from "./bridge";
import { fitStatus } from "./batch-fits";
import { fitDiagnostic } from "./fit-panel";
import { downloadBlob, reportCells } from "./fit-report";
import { formatNumber } from "./display-number";
import "./styles/FitManager.css";

interface Props {
  store: FitStore;
  samples: Sample[];
  zh: boolean;
  well: boolean;
  edit: (row: StoredFit) => void;
  create: (kind: FitKind) => void;
  table: (mode: "cycle" | "proliferation") => void;
}
type Task = { input: FitInput; existing?: StoredFit };
function saveResults(records: StoredFit[]) {
  const fits = records.map(
    ({ id, groupId, name, sample, population, channel, input, status, result, error }) => ({
      id,
      groupId,
      name,
      sample,
      population,
      channel,
      input,
      status,
      result,
      error,
    }),
  );
  downloadBlob(
    new Blob([JSON.stringify({ schema: "flowforge.fit-report.v1", experimental: true, fits }, null, 2)], {
      type: "application/json",
    }),
    "CytoGlint-fits.json",
  );
}

export default function FitManager({ store, samples, zh, well, edit, create, table }: Props) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const ref = useRef<HTMLDialogElement>(null),
    stopped = useRef(false);
  const [busy, run] = useState(false),
    [message, notice] = useState("");
  const [targets, pick] = useState<string[] | null>(null);
  const { records, select } = store;
  const row = records.find((e) => e.id === store.selected) ?? records.at(-1);
  const deletable = useRef(row);
  useLayoutEffect(() => {
    deletable.current = busy ? undefined : row;
  }, [busy, row]);
  const sample = samples.find((s) => s.id === row?.input.sample_id);
  const compatible = (s: Sample | undefined, fit: StoredFit) => {
    const src = sourceForFit(s, fit.input);
    return !!src && src.channel === fit.channel && src.label === fit.source.label;
  };
  const enabled = !!row && compatible(sample, row);
  const stale = records.filter(
    (r) =>
      ["error", "stale"].includes(r.status) &&
      compatible(
        samples.find((s) => s.id === r.input.sample_id),
        r,
      ),
  );
  const options = useMemo(
    () =>
      !row || !sample || !targets
        ? []
        : samples
            .filter((s) => s !== sample)
            .map((s) => {
              const mapped = mapFit(row.input, sample, s);
              const existing = records.find((r) => r.groupId === row.groupId && r.input.sample_id === s.id);
              if ("reason" in mapped) {
                const reason = {
                  channel: l("Channel or marker mismatch", "通道或标记不匹配"),
                  population: l("No unique gate path", "门路径缺失或重名"),
                  unavailable: l("Unavailable", "不可用"),
                }[mapped.reason];
                return { s, reason, task: undefined };
              }
              const task: Task = { input: mapped.input, existing };
              return {
                s,
                reason: existing ? l("Replace this fit", "更新同组拟合") : l("New fit", "新增拟合"),
                task,
              };
            }),
    [records, row, sample, samples, zh, !!targets],
  );
  const matching = options.filter((o) => o.task);
  const execute = async (tasks: Task[]) => {
    if (!row || !tasks.length || busy) return;
    stopped.current = false;
    run(true);
    let done = 0,
      review = 0;
    try {
      for (const { input, existing } of tasks) {
        if (stopped.current) break;
        const source = sourceForFit(
          samples.find((s) => s.id === input.sample_id),
          input,
        );
        if (!source) {
          review++;
          continue;
        }
        const id = existing?.id ?? store.nextId();
        const item: StoredFit = {
          id,
          groupId: existing?.groupId ?? row.groupId,
          name: existing?.name ?? row.name,
          source,
          input,
          sample: source.sample,
          population: source.population,
          channel: source.channel,
          status: "error",
        };
        notice(done + 1 + " / " + tasks.length + " · " + source.sample);
        try {
          const result = checkedFit(input, await analyzePopulation(input), source);
          item.status = result.status;
          item.result = result;
        } catch (e) {
          item.error = e instanceof Error ? e.message : String(e);
        }
        if (item.status !== "ok") review++;
        store.update(item);
        done++;
      }
      notice(
        l("Completed ", "已完成 ") + done + " / " + tasks.length + " · " + l("Review ", "待检查 ") + review,
      );
    } finally {
      run(false);
      pick(null);
    }
  };
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => {
      stopped.current = true;
      dialog.close();
    };
  }, []);
  const close = () => {
    if (busy) stopped.current = true;
    else if (targets) pick(null);
    else select(null);
  };
  const choose = (r: StoredFit) => {
    select(r.id);
    pick(null);
    notice("");
  };
  const label = (r: StoredFit) => (r.input.gate_id === null ? l("All events", "全部事件") : r.population);
  const gain = (r: typeof records[number]) =>
    r.status === "stale" ? undefined : postGainFactor(samples.find((s) => s.id === r.input.sample_id), r.input.channel);
  const metrics = row?.result ? reportCells(row.result, zh, gain(row)) : [];
  return (
    <dialog
      className="ff-preferences fit-manager"
      ref={ref}
      aria-labelledby="fits-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <b id="fits-title">
          {l("Fit results", "拟合结果")} · {records.length}
        </b>
        <button aria-label={l("Close", "关闭")} disabled={busy} onClick={close}>
          <X size={16} />
        </button>
      </header>
      <nav>
        <button disabled={busy} onClick={() => create("djf")}>
          + {l("Cell cycle", "细胞周期")}
        </button>
        <button disabled={busy} onClick={() => create("proliferation")}>
          + {l("Proliferation", "细胞增殖")}
        </button>
        <button disabled={busy || !enabled} onClick={() => row && edit(row)}>
          {l("Edit fit", "编辑拟合")}
        </button>
        <button
          disabled={busy || !enabled}
          onClick={() => row && execute([{ input: row.input, existing: row }])}
        >
          <RefreshCw size={13} />
          {l("Refit", "重算")}
        </button>
        <button
          disabled={busy || !stale.length}
          onClick={() => execute(stale.map((existing) => ({ input: existing.input, existing })))}
        >
          {l("Refresh stale", "重算过期项")} ({stale.length})
        </button>
        {!well && (
          <button
            disabled={busy || !enabled || samples.length < 2 || row?.status === "stale"}
            onClick={() => {
              notice("");
              pick([]);
            }}
          >
            {l("Apply to samples…", "应用至样本…")}
          </button>
        )}
        <button
          title={l("Duplicate", "复制一份")}
          disabled={busy || !row}
          onClick={() => {
            pick(null);
            row && store.duplicate(row.id);
          }}
        >
          <Copy size={14} />
        </button>
        <button
          title={l("Delete", "删除")}
          disabled={busy || !row}
          onClick={async () => {
            if (!row || !await askConfirmation(l("Delete fit ", "删除拟合 ") + row.name + "?", {
              zh, owner: ref.current, title: l("Delete fit", "删除拟合"), action: l("Delete", "删除"), danger: true,
            })) return;
            if (!ref.current?.open || deletable.current !== row) return;
            pick(null);
            store.remove(row.id);
          }}
        >
          <Trash2 size={14} />
        </button>
      </nav>
      <section className="fit-list">
        <table>
          <thead>
            <tr>
              {[
                l("Fit", "拟合"),
                l("Sample", "样本"),
                l("Population", "群体"),
                l("Parameter", "参数"),
                l("Included / selected", "纳入 / 选中"),
                l("Status", "状态"),
              ].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {records.map((r) => (
              <tr
                key={r.id}
                aria-selected={row === r}
                onClick={() => !busy && choose(r)}
                onDoubleClick={() => {
                  if (
                    !busy &&
                    compatible(
                      samples.find((s) => s.id === r.input.sample_id),
                      r,
                    )
                  )
                    edit(r);
                }}
              >
                <td>
                  <button disabled={busy} onClick={() => choose(r)} title={r.name}>
                    {r.name}
                  </button>
                </td>
                <td title={r.sample}>{r.sample}</td>
                <td title={label(r)}>{label(r)}</td>
                <td title={gainTitle(gain(r), zh, r.source.label)}>{r.channel}{gainStar(gain(r))}</td>
                <td>
                  {r.result
                    ? formatNumber(r.result.included, 0) + " / " + formatNumber(r.result.selected_events, 0)
                    : "—"}
                </td>
                <td data-status={r.status}>{fitStatus(r.status, l)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!records.length && (
          <p>{l("Choose a model above to fit the active sample.", "选择上方模型，开始拟合当前样本。")}</p>
        )}
      </section>
      {row && !targets && (
        <section className="fit-summary">
          <nav>
            <input
              key={row.id}
              aria-label={l("Fit name", "拟合名称")}
              defaultValue={row.name}
              maxLength={60}
              disabled={busy}
              onBlur={(e) => {
                const v = e.currentTarget.value.trim();
                if (v) store.rename(row.id, v);
                else e.currentTarget.value = row.name;
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
            <span>
              {row.input.kind === "proliferation"
                ? row.input.model === "floating"
                  ? l("Floating", "浮动")
                  : l("Standard", "标准")
                : row.input.kind === "watson"
                  ? "Watson"
                  : row.input.kind === "djf"
                    ? "Dean–Jett–Fox" + (row.input.synchronous_s ? l(" · Sync S", " · 同步 S") : "")
                    : l("Histogram", "直方图")}
            </span>
            {row.result && (
              <span>
                {row.result.bins} {l("bins", "箱")} · {formatNumber(row.result.min, 3)} –{" "}
                {formatNumber(row.result.max, 3)}{" "}
                {row.input.kind === "proliferation" || row.input.log10 ? "log₁₀" : ""}
              </span>
            )}
          </nav>
          {!enabled ? (
            <p role="alert">{l("Channel or population is no longer available.", "通道或群体已不可用。")}</p>
          ) : row.error ? (
            <p role="alert">{fitDiagnostic(row.error, zh)}</p>
          ) : row.status === "stale" ? (
            <p>{l("Population or compensation changed. Refit to update.", "群体或补偿已变更，请重算。")}</p>
          ) : row.status !== "ok" ? (
            <p>{l("Review the peaks and fit range.", "请检查峰位和拟合范围。")}</p>
          ) : null}
          {!!metrics.length && (
            <section className="fit-metrics">
              {metrics.map((m) => (
                <span key={m.key} title={m.hint}>
                  {m.label}
                  <b>{m.value}</b>
                </span>
              ))}
            </section>
          )}
        </section>
      )}
      {targets && (
        <section className="fit-targets">
          <nav>
            <button disabled={busy} onClick={() => pick(matching.map((o) => o.s.id))}>
              {l("All compatible", "全选匹配项")}
            </button>
            <button disabled={busy} onClick={() => pick(null)}>
              {l("Back", "返回")}
            </button>
            <button
              className="run-fits"
              disabled={busy || !targets.length}
              onClick={() =>
                execute(options.flatMap((o) => (o.task && targets.includes(o.s.id) ? [o.task] : [])))
              }
            >
              {l("Run", "开始计算")} ({targets.length})
            </button>
            <span>{l("Apply settings and recalculate per sample", "按同一设置逐样本重算")}</span>
          </nav>
          {options.map(({ s, task, reason }) => (
            <label key={s.id}>
              <input
                type="checkbox"
                disabled={busy || !task}
                checked={targets.includes(s.id)}
                onChange={(e) =>
                  pick(e.target.checked ? [...targets, s.id] : targets.filter((id) => id !== s.id))
                }
              />
              {s.location?.well} {s.name} <small>{reason}</small>
            </label>
          ))}
        </section>
      )}
      <footer>
        <span role="status">
          {store.error ||
            message ||
            l("Save the project to refit on reopen.", "保存项目后，重开时将自动重算拟合。")}
        </span>
        {busy ? (
          <button
            onClick={() => {
              stopped.current = true;
            }}
          >
            {l("Stop after current", "完成当前项后停止")}
          </button>
        ) : (
          <>
            <button disabled={!records.length} onClick={() => saveResults(records)}>
              <Download size={14} />
              JSON
            </button>
            <button
              disabled={!row || row.input.kind === "histogram"}
              onClick={() => row && table(row.input.kind === "proliferation" ? "proliferation" : "cycle")}
            >
              {l("Statistics", "统计表")}
            </button>
          </>
        )}
      </footer>
    </dialog>
  );
}
