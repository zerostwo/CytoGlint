import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ScanSearch, X, Download, ArrowRight } from "lucide-react";
import * as bridge from "./bridge";
import { wellInput } from "./GroupGates";
import { AcquisitionQC, Clouds } from "./PopulationReview";
import { populationCsv, type PopulationReport } from "./populations";
import {
  immuneInput,
  checkedScreen,
  type ImmuneStart,
  type ImmuneTarget,
} from "./immune-batch";
import type { Sample, Workspace } from "./types";
import type { Snapshot } from "./ncf-data";
import { useI18n } from "./i18n";
import { formatEventShare, formatNumber } from "./display-number";
import "./styles/ImmuneBatch.css";

type Props = {
  start: ImmuneStart;
  visible: boolean;
  hide: () => void;
  finish: () => void;
  plate?: Snapshot;
  local?: File;
  revisions: Map<string, string>;
  targets: ImmuneTarget[];
  samples: Sample[];
  active: string;
  navigate: (t: ImmuneTarget) => Promise<Workspace | undefined>;
  run: (fn: () => Promise<Workspace | void>) => Promise<boolean>;
  busy: boolean;
  error: string;
};
type Entry = {
  k: number;
  report?: PopulationReport;
  failure?: string;
  added?: string;
};
export default function ImmuneBatch({
  start,
  visible,
  hide,
  finish,
  plate,
  local,
  revisions,
  targets,
  samples,
  active,
  navigate,
  run,
  busy,
  error,
}: Props) {
  const { locale, diagnostic } = useI18n();
  const zh = locale === "zh-CN",
    l = (en: string, cn: string) => (zh ? cn : en);
  const num = (n: number) => formatNumber(n, 0);
  const dlg = useRef<HTMLDialogElement>(null);
  const job = useRef<AbortController | null>(null);
  const [chosen, choose] = useState(() => new Set(start.ids));
  const [entries, setEntries] = useState(new Map<string, Entry>());
  const [selected, select] = useState(start.ids[0]);
  const [progress, note] = useState("");
  const [problem, fail] = useState("");
  const [k, setK] = useState(start.settings.k);
  const [readyOnly, filter] = useState(false);
  const locked = busy || !!progress;
  const list = targets.filter((t) => chosen.has(t.id));
  const shown = readyOnly ? list : targets;
  const target = shown.find((t) => t.id === selected) ?? shown[0];
  const entry = target && entries.get(target.id);
  const next =
    target &&
    [
      ...shown.slice(shown.indexOf(target) + 1),
      ...shown.slice(0, shown.indexOf(target)),
    ].find(
      (t) =>
        chosen.has(t.id) &&
        entries.get(t.id)?.report &&
        !entries.get(t.id)?.added,
    );
  const report = entry?.report;
  const previews = list.flatMap((t) => entries.get(t.id)?.report ?? []);
  const largest = Math.max(
    1,
    ...previews.map((p) => (100 * p.rows[3].count) / p.total),
  );
  const waiting = list.filter((t) => !entries.get(t.id)?.report);
  const groups = Array.from(new Set(targets.map((t) => t.group)));
  const duplicate = new Set(targets.map((t) => t.id)).size !== targets.length;
  useLayoutEffect(() => {
    if (!visible) return;
    const d = dlg.current!;
    d.showModal();
    return () => d.close();
  }, [visible]);
  useEffect(() => () => job.current?.abort(), []);
  useLayoutEffect(() => {
    if (visible && !locked)
      dlg.current
        ?.querySelector('tr[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [visible, target?.id, locked]);
  if (!visible) return null;
  function replace(id: string, row: Entry) {
    setEntries((prev) => new Map(prev).set(id, row));
  }
  function pick(rows: ImmuneTarget[]) {
    choose(new Set(rows.map((t) => t.id)));
    filter(false);
    select(rows[0]?.id);
    fail("");
  }
  function label(t: ImmuneTarget) {
    return [t.well, t.name, t.tube ? "SD " + t.id : ""]
      .filter(Boolean)
      .join(" · ");
  }
  function annotate(t: ImmuneTarget, r: PopulationReport) {
    return {
      ...r,
      sample_name: label(t),
      acquisition: plate
        ? {
            file: plate.name,
            sha: plate.sha,
            sd: t.id,
            well: t.well,
            name: t.name,
          }
        : undefined,
    };
  }
  async function fit(rows: ImmuneTarget[], override?: number) {
    if (job.current || locked || duplicate || !rows.length) return;
    const controller = (job.current = new AbortController());
    fail("");
    filter(true);
    try {
      await run(async () => {
        for (const [i, t] of rows.entries()) {
          if (controller.signal.aborted) break;
          const previous = entries.get(t.id);
          if (previous?.added) continue;
          const value = override ?? previous?.k ?? k;
          note(label(t) + " · " + (i + 1) + " / " + rows.length);
          select(t.id);
          const inputFor = (s: Sample) =>
            immuneInput(s, { ...start.settings, k: value }, zh);
          try {
            let r: PopulationReport;
            if (plate && t.tube) {
              const tube = t.tube;
              if (
                !plate.library &&
                !local &&
                t.id !== "1" &&
                !bridge.cachedWells().includes(t.id)
              )
                throw Error(
                  l("Link the original NCF first", "请先关联原始 NCF"),
                );
              const result = await bridge.previewImmuneWell(
                tube,
                () => wellInput(plate, local, revisions, controller, tube),
                inputFor,
                controller.signal,
              );
              r = checkedScreen(t, result.input, result.report, zh);
            } else {
              const sample = samples.find((s) => s.id === t.id);
              if (!sample) throw Error(l("Missing sample", "样本不存在"));
              const input = inputFor(sample);
              r = checkedScreen(
                t,
                input,
                await bridge.populationPreview(input),
                zh,
              );
            }
            controller.signal.throwIfAborted();
            replace(t.id, { k: value, report: annotate(t, r) });
          } catch (e) {
            if (controller.signal.aborted) break;
            replace(t.id, {
              k: value,
              failure: diagnostic(e instanceof Error ? e.message : String(e)),
            });
          }
        }
      });
      select(rows[0].id);
    } finally {
      note("");
      job.current = null;
    }
  }
  async function review(t: ImmuneTarget, row: Entry) {
    if (!row.report || locked || job.current || duplicate) return;
    const prior = row.report;
    fail("");
    // A batch must never make the user discard edits to free a review slot.
    const cache = bridge.cachedWells();
    if (
      plate &&
      !cache.includes(t.id) &&
      cache.length >= 2 &&
      bridge.dirtyWell(cache[0])
    ) {
      const old = targets.find((q) => q.id === cache[0]);
      fail(
        (old ? label(old) : cache[0]) +
          l(
            " has unsaved edits. Return and save it first.",
            " 有临时编辑，请切回该孔先保存。",
          ),
      );
      return;
    }
    let success = false;
    const ok = await run(async () => {
      const view = await navigate(t);
      if (!view) return;
      // From this point the target is active even if validation fails. Return
      // its view in every such case so the UI cannot show the previous sample.
      try {
        const s = view.samples.find((x) => x.id === view.active_id);
        if (!s || s.id !== prior.input.sample_id || s.events !== t.events)
          throw Error(l("Sample changed", "样本已变化"));
        if (row.added) {
          if (!s.gates.some((g) => g.id === row.added)) {
            replace(t.id, {
              k: row.k,
              failure: l(
                "Gate no longer present. Refit to continue.",
                "门已不存在，请重新拟合。",
              ),
            });
            return view;
          }
          success = true;
          return view;
        }
        const input = immuneInput(s, { ...start.settings, k: row.k }, zh);
        const fresh = checkedScreen(
          t,
          input,
          await bridge.populationPreview(input),
          zh,
        );
        if (prior.preview_token !== fresh.preview_token) {
          // In an ordinary multi-sample session, adding to another sample
          // advances the shared allocator. Compare all fields except generated IDs.
          if (plate || !samePreview(prior, fresh)) {
            replace(t.id, { k: row.k, report: annotate(t, fresh) });
            fail(
              l(
                "Preview changed. Check it again before adding.",
                "预览已更新，请复核后再追加。",
              ),
            );
            return view;
          }
        }
        const next = await bridge.populationApply(input, fresh.preview_token);
        replace(t.id, {
          k: row.k,
          added: fresh.rows[3].id,
          report: annotate(t, fresh),
        });
        success = true;
        return next;
      } catch (e) {
        fail(diagnostic(e instanceof Error ? e.message : String(e)));
        return view;
      }
    });
    if (ok && success) hide();
  }
  const lead = l("Batch immune review", "批量免疫复核");
  const actionsDisabled = locked || duplicate;
  return (
    <dialog
      className="immune-batch"
      ref={dlg}
      aria-label={lead}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) hide();
      }}
    >
      <header>
        <ScanSearch size={17} />
        <strong>{lead}</strong>
        <span>
          {l("Selected", "已选")} {list.length}/{targets.length} ·{" "}
          {l("Fitted", "已拟合")} {previews.length}
        </span>
        <button
          className="icon-button"
          disabled={locked}
          onClick={hide}
          aria-label={l("Close", "关闭")}
        >
          <X size={15} />
        </button>
      </header>
      <section className="ib-tools">
        <button
          className="button"
          disabled={locked}
          onClick={() => pick(targets)}
        >
          {l("All", "全选")}
        </button>
        <button className="button" disabled={locked} onClick={() => pick([])}>
          {l("Clear", "清空")}
        </button>
        <select
          aria-label={l("Group", "组别")}
          disabled={locked}
          value=""
          onChange={(e) =>
            pick(
              targets.filter((t) => t.group === groups[Number(e.target.value)]),
            )
          }
        >
          <option value="" disabled>
            {l("Select group…", "按组选择…")}
          </option>
          {groups.map((g, i) => (
            <option key={g} value={i}>
              {g || l("Ungrouped", "未分组")} ·{" "}
              {targets.filter((t) => t.group === g).length}
            </option>
          ))}
        </select>
        <label>
          <input
            type="checkbox"
            disabled={locked || !list.length}
            checked={readyOnly}
            onChange={(e) => filter(e.target.checked)}
          />
          {l("Selected only", "仅已选")}
        </label>
        <label>
          {l("Pending k", "待拟合 k")}{" "}
          <select
            aria-label={l("Default k", "默认严格度")}
            value={k}
            disabled={locked}
            onChange={(e) => setK(Number(e.target.value))}
          >
            {options()}
          </select>
        </label>
        {job.current ? (
          <button className="button" onClick={() => job.current?.abort()}>
            {l("Stop", "停止")}
          </button>
        ) : (
          <button
            className="button primary ib-run"
            disabled={actionsDisabled || !waiting.length}
            onClick={() => void fit(waiting, k)}
          >
            {l("Fit individually", "逐样本拟合")} · {waiting.length}
          </button>
        )}
      </section>
      <div className="ib-content">
        <div className="ib-scroll">
          <table>
            <thead>
              <tr>
                <th></th>
                <th>{l("Sample", "样本")}</th>
                <th>k</th>
                <th>{l("Candidates", "候选数")}</th>
                <th>{l("% total", "占全部")}</th>
                <th>{l("State", "状态")}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((t) => {
                const row = entries.get(t.id),
                  n = row?.report?.rows[3].count;
                return (
                  <tr
                    key={t.id}
                    data-id={t.id}
                    aria-selected={target?.id === t.id}
                    onClick={() => {
                      if (!locked) {
                        select(t.id);
                        fail("");
                      }
                    }}
                  >
                    <td>
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={chosen.has(t.id)}
                        aria-label={label(t)}
                        onChange={() => {
                          const next = new Set(chosen);
                          if (next.has(t.id)) next.delete(t.id);
                          else next.add(t.id);
                          choose(next);
                          if (!next.size) filter(false);
                        }}
                      />
                    </td>
                    <th scope="row">
                      <button disabled={locked} title={label(t)}>
                        {t.well} {t.name}
                      </button>
                      <small>
                        {[t.group, t.tube ? "SD " + t.id : t.id]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </th>
                    <td>{(row?.k ?? k).toFixed(1)}</td>
                    <td>{n ? num(n) : "—"}</td>
                    <td className="ib-percent" title={n == null ? undefined : num(n) + " / " + num(t.events)}>
                      {n && (
                        <i
                          style={{
                            width:
                              Math.min(100, (10000 * n) / t.events / largest) +
                              "%",
                          }}
                        />
                      )}
                      <span>
                        {formatEventShare(n, t.events)}
                      </span>
                    </td>
                    <td
                      data-status={
                        row?.failure
                          ? "failed"
                          : row?.added
                            ? "added"
                            : n
                              ? "ready"
                              : "pending"
                      }
                    >
                      {row?.failure
                        ? l("Check", "待核对")
                        : row?.added
                          ? l("Added", "已追加")
                          : n
                            ? l("Ready", "待复核")
                            : l("Pending", "待拟合")}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <aside>
          {target && (
            <>
              <div className="ib-name">
                <b>{label(target)}</b>
                {next && (
                  <button
                    className="button ib-next"
                    disabled={locked}
                    onClick={() => {
                      fail("");
                      select(next.id);
                    }}
                  >
                    {l("Next", "下一个")} →
                  </button>
                )}
              </div>
              <div className="ib-row">
                <label>
                  {l("This sample", "当前样本")} k{" "}
                  <select
                    aria-label={l("Sample k", "单样本严格度")}
                    value={entry?.k ?? k}
                    disabled={
                      actionsDisabled ||
                      !chosen.has(target.id) ||
                      !!entry?.added
                    }
                    onChange={(e) => void fit([target], Number(e.target.value))}
                  >
                    {options()}
                  </select>
                </label>
                {!entry?.added && (
                  <button
                    className="button"
                    disabled={actionsDisabled || !chosen.has(target.id)}
                    onClick={() => void fit([target])}
                  >
                    {l("Refit", "重新拟合")}
                  </button>
                )}
              </div>
              {entry?.failure && <p role="alert">{entry.failure}</p>}
              {report ? (
                <>
                  <Clouds r={report} />
                  <AcquisitionQC r={report} />
                  <small>
                    {l("Detector", "通道")} ·{" "}
                    {report.channels?.[report.input.channels.CD45]?.name} ·{" "}
                    {num(report.total)} {l("events", "事件")}
                  </small>
                  <p>
                    {l(
                      "Initial fit · QC / Pulse / CD45",
                      "初始拟合 · 质控 / 脉冲带 / CD45",
                    )}
                    <br />
                    <b>
                      {[0, 2, 3]
                        .map((i) => num(report.rows[i].count))
                        .join(" / ")}
                    </b>
                  </p>
                  <p>
                    {l(
                      "High CD45 candidates only. Viability and purity unknown.",
                      "仅为 CD45 高信号候选，活性及纯度未知。",
                    )}
                  </p>
                  <button
                    className="button primary ib-review"
                    disabled={actionsDisabled || !chosen.has(target.id)}
                    onClick={() => void review(target, entry!)}
                  >
                    {entry?.added
                      ? l("Return to plots", "返回画布")
                      : l("Add gates & edit", "追加门并编辑")}
                    <ArrowRight size={14} />
                  </button>
                </>
              ) : (
                <p>
                  {l(
                    "QC, FSC pulse band and CD45 background are fitted per sample. Gates are never copied.",
                    "逐样本计算采集质控、FSC 脉冲带和 CD45 背景，不复制来源门。",
                  )}
                </p>
              )}
              {target.id === active && entry?.added && (
                <p>
                  {l("Current gate", "当前门")} ·{" "}
                  {samples
                    .find((s) => s.id === report?.input.sample_id)
                    ?.gates.find((g) => g.id === entry.added)
                    ?.count?.toLocaleString(locale) ?? "—"}
                </p>
              )}
            </>
          )}
        </aside>
      </div>
      {(error || problem || duplicate) && (
        <div className="ib-error" role="alert">
          {duplicate
            ? l("Duplicate sample IDs", "样本 ID 重复")
            : problem || diagnostic(error)}
        </div>
      )}
      <footer>
        <span role="status">
          {progress ||
            (plate
              ? l(
                  "Previews only · Save edits per well before leaving.",
                  "列表为拟合预览，手动调门后请逐孔保存。",
                )
              : l(
                  "Initial previews · Save your project after editing.",
                  "列表为拟合预览，手动调门后请保存工程。",
                ))}
        </span>
        <button
          className="button"
          disabled={locked || !previews.length}
          onClick={() =>
            bridge.downloadStatistics(
              populationCsv(previews),
              "immune-previews",
            )
          }
        >
          <Download size={13} />
          {l("Fit CSV", "拟合 CSV")} · {previews.length}
        </button>
        <button className="button" disabled={locked} onClick={finish}>
          {l("End list", "结束列表")}
        </button>
        <button className="button" disabled={locked} onClick={hide}>
          {l("Minimize", "收起")}
        </button>
      </footer>
    </dialog>
  );
}
function options() {
  return [3, 3.5, 4, 4.5, 5].map((n) => (
    <option key={n} value={n}>
      {n.toFixed(1)}
    </option>
  ));
}
function samePreview(r: PopulationReport, b: PopulationReport) {
  const stable = ({
    preview_token,
    acquisition,
    sample_name,
    rows,
    ...rest
  }: PopulationReport) =>
    JSON.stringify({
      ...rest,
      rows: rows.map(({ id, parent, ...row }) =>
        row.shape.type === "quality" && row.name === "Auto · QC · " + id
          ? { ...row, name: "Auto · QC" }
          : row,
      ),
    });
  return stable(r) === stable(b);
}
