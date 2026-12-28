import { useEffect, useRef, useState } from "react";
import { X, ScanSearch, Download } from "lucide-react";
import * as bridge from "./bridge";
import { useI18n } from "./i18n";
import { useDisplayChannels } from "./AliasContext";
import {
  families,
  available,
  markers,
  matchPanel,
  scatterKeys,
  tumorKeys,
  tumorPanel,
  populationCsv,
  type Fit,
  type PopulationInput,
  type PopulationReport,
} from "./populations";
import type { Sample, Workspace } from "./types";
import { formatEventShare, formatFieldValue, formatNumber } from "./display-number";
import { analysisOptions } from "./analysis-options";
import { gainStar, gainTitle, measurementGain, postGainFactor } from "./gain-indicator";
import NumberField from "./NumberField";
import "./styles/PopulationReview.css";

const countText = (n: number | null | undefined) => formatNumber(n, 0);
const cutoffText = (n: number) => formatFieldValue(String(n));

function Histogram({ fit, cofactor }: { fit: Fit; cofactor: number }) {
  const [a, b] = fit.bounds,
    peak = Math.max(...fit.bins, 1);
  const x =
    fit.cut != null && b > a
      ? (96 * (Math.asinh(fit.cut / cofactor) - a)) / (b - a)
      : null;
  return (
    <svg aria-hidden="true" viewBox="0 0 96 24" preserveAspectRatio="none">
      <path
        d={fit.bins
          .map((v, i) => "M" + (i + 0.5) + " 24v" + (-22 * v) / peak)
          .join(" ")}
        stroke="#39859e"
      />
      {x != null && (
        <path
          d={"M" + Math.max(1, Math.min(95, x)) + " 0v24"}
          stroke="#be580d"
          strokeWidth={1.7}
        />
      )}
    </svg>
  );
}
export function AcquisitionQC({ r }: { r: PopulationReport }) {
  const { locale } = useI18n();
  const qc = r.screen?.qc;
  if (!qc) return null;
  const zh = locale === "zh-CN";
  const names = zh
    ? ["无效值", "超量程", "信号异常", "时间/速率"]
    : ["Nonfinite", "Upper range", "Signal", "Time/rate"];
  return (
    <details className="acquisition-qc">
      <summary>
        SmartQC · {zh ? "通过" : "Kept"} {qc.good.toLocaleString(locale)}
        {" · "}{zh ? "排除" : "Excluded"} {qc.flagged.toLocaleString(locale)}
      </summary>
      <small>
        {zh ? "自动检查原始数据，独立于手动 QC" : "Auto-check of raw data, independent of manual QC"}
        {" · "}{countText(qc.input.window)} {zh ? "事件/窗" : "events/window"}
        {" · "}{zh ? "阈值" : "Threshold"} {formatNumber(qc.input.threshold)}
        <br />
        {names.map((name, i) => i === 3 && qc.input.time === null
          ? (zh ? "无 Time，跳过速率检查" : "No Time, rate check skipped")
          : name + " " + qc.reason_counts[i].toLocaleString(locale)
        ).join(" · ")} {zh ? "（原因可重叠）" : "(may overlap)"}
      </small>
    </details>
  );
}

export function Clouds({ r }: { r: PopulationReport }) {
  const rows = r.input.tumor ? r.rows.slice(-1) : r.rows;
  const vertices = rows.flatMap((row) => row.shape.vertices ?? []);
  const project = (axis: number, extent: number) => {
    const v = [...r.points, ...vertices].map((p) => p[axis]);
    const a = Math.min(...v),
      b = Math.max(...v);
    return (n: number) => (extent * (n - a)) / (b - a || 1);
  };
  const x = project(0, 306),
    y = project(1, 174);
  return (
    <svg
      className="pop-cloud"
      viewBox="0 0 350 210"
      role="img"
      aria-label={r.input.tumor ? "FSC-H × CD45" : "FSC-A × SSC-A"}
    >
      <path d="M28 8v178h316" fill="none" stroke="#61788b" />
      <text x={156} y={204}>
        {r.input.tumor ? "FSC-H" : "FSC-A"}
      </text>
      <text transform="translate(16 113) rotate(-90)">
        {r.input.tumor ? "CD45" : "SSC-A"}
      </text>
      <g fill="#347b96" opacity={0.57}>
        {r.points.map(([u, v], i) => (
          <circle key={i} cx={32 + x(u)} cy={183 - y(v)} r={1.2} />
        ))}
      </g>
      {rows.map((row, i) => {
        const p = row.shape.vertices ?? [];
        const u = p.map((v) => x(v[0])),
          v = p.map((v) => y(v[1]));
        return (
          <g key={row.id}>
            <polygon
              points={p
                .map(([a, b]) => [32 + x(a), 183 - y(b)].join(","))
                .join(" ")}
              stroke="#bf5510"
              strokeWidth={1.4}
              fill="#e4943c22"
            />
            <text
              x={32 + (Math.max(...u) + Math.min(...u)) / 2}
              y={Math.max(11, 179 - Math.max(...v))}
              stroke="white"
              strokeWidth={3}
              paintOrder="stroke"
            >
              {r.input.tumor ? "" : i + 1}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
type Props = {
  startBatch?:(input:PopulationInput)=>void;
  acquisition?: PopulationReport["acquisition"];
  sample: Sample;
  samples: Sample[];
  parent?: string;
  busy: boolean;
  error: string;
  close: () => void;
  run: (job: () => Promise<Workspace>, message: string) => Promise<boolean>;
};
export default function PopulationReview({
  startBatch,
  acquisition,
  sample,
  samples,
  parent,
  busy,
  error,
  close,
  run,
}: Props) {
  const { locale, diagnostic } = useI18n();
  const decimals = analysisOptions().decimals;
  const l = (en: string, zh: string) => (locale === "zh-CN" ? zh : en);
  const captions = useDisplayChannels(sample);
  const [{ mapping, conflicts }] = useState(() => {
    const panel = matchPanel(sample, sample.channels);
    // An alias is presentation metadata. Do not assign it or silently use
    // a different detector annotation beneath it.
    for (const [key, i] of Object.entries(panel.mapping)) {
      if (captions[i].label !== sample.channels[i].label) {
        delete panel.mapping[key];
        panel.conflicts.push(key);
      }
    }
    return panel;
  });
  const [scatter, mode] = useState(
    mapping.CD45 == null &&
      mapping["FSC-A"] != null &&
      mapping["SSC-A"] != null,
  );
  const [root, chooseRoot] = useState(parent ?? "");
  const [tumor, setTumor] = useState(false);
  const [k, setK] = useState(4);
  const [floor, setFloor] = useState("");
  const [regular, setRegular] = useState(mapping);
  const [screen, setScreen] = useState(() => tumorPanel(sample, captions));
  const [map, assign] = tumor
    ? ([screen, setScreen] as const)
    : ([regular, setRegular] as const);
  const [cuts, change] = useState<Record<string, string>>({});
  const [chosen, focus] = useState("CD45");
  const [batch, setBatch] = useState(false);
  const [retry, refresh] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    r?: PopulationReport;
    failure?: string;
  }>();
  const keys = tumor ? tumorKeys : scatter ? scatterKeys : markers;
  const active = keys.filter((k) => map[k] != null);
  const input: PopulationInput = {
    sample_id: sample.id,
    parent: tumor ? null : root || null,
    ...(tumor ? { tumor: k } : {}),
    scatter,
    channels: Object.fromEntries(active.map((k) => [k, map[k]])),
    cuts: tumor
      ? floor.trim()
        ? { "FSC-A": Number(floor) }
        : {}
      : Object.fromEntries(
          active
            .filter((k) => cuts[k]?.trim())
            .map((k) => [k, Number(cuts[k])]),
        ),
  };
  const issue =
    tumor && active.length !== 4
      ? l("Map all four channels.", "请指定全部四个通道。")
      : tumor && Number(floor) < 0
        ? l("Use a nonnegative FSC-A floor.", "FSC-A 下限不能为负。")
        : scatter && active.length < 2
          ? l("Select FSC-A and SSC-A.", "请选择 FSC-A 和 SSC-A。")
          : !scatter && map.CD45 == null
            ? l(
                "Map CD45 or switch to density.",
                "请指定 CD45，或切换到密度群。",
              )
            : new Set(Object.values(input.channels)).size !== active.length
              ? l("Use each channel once.", "同一通道只能分配一次。")
              : Object.values(input.cuts).some((v) => !Number.isFinite(v))
                ? l("Invalid threshold.", "请检查阈值。")
                : "";
  const key = issue ? "" : JSON.stringify([input, retry]);
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      bridge
        .populationPreview(JSON.parse(key)[0])
        .then((r) => {
          if (!cancelled) setResult({ key, r });
        })
        .catch((e) => {
          if (!cancelled) setResult({ key, failure: String(e) });
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key]);
  const current = result?.key === key ? result : undefined,
    report = current?.r;
  // Server and browser engines may decorate a well name differently.
  // Keep stable acquisition coordinates alongside the operator's display name.
  const displayName = acquisition
    ? [acquisition.name, acquisition.well, "SD " + acquisition.sd].join(" · ")
    : sample.name;
  const r = report
    ? { ...report, sample_name: displayName, acquisition }
    : undefined;
  const locked = busy || batch;
  const grouped = r && families(r);
  const selected = active.includes(chosen) ? chosen : active[0];
  const fit = r?.fits[selected];
  const gainOf = (marker: string) => {
    const channel = map[marker];
    return channel == null ? undefined : postGainFactor(sample, channel);
  };
  const zh = locale === "zh-CN";
  const selectedGain = gainOf(selected);
  const compatible = samples.filter(
    (s) =>
      !root &&
      s.events > 0 &&
      JSON.stringify(s.channels) === JSON.stringify(sample.channels) &&
      active.every((k) => available(s, map[k])),
  );
  const [status, note] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => note(""), [key]);
  async function exportBatch() {
    setBatch(true);
    try {
      const all: PopulationReport[] = [];
      for (const s of compatible) {
        note(all.length + 1 + " / " + compatible.length + " · " + s.name);
        all.push({
          ...(await bridge.populationPreview({ ...input, sample_id: s.id })),
          sample_name: s.name,
        });
        if (!mounted.current) return;
      }
      bridge.downloadStatistics(populationCsv(all), "populations-batch");
      note(l("Exported samples", "已导出样本") + " · " + all.length);
    } catch (e) {
      note(diagnostic(String(e)));
    } finally {
      setBatch(false);
    }
  }
  const unresolved = active.filter((k) => r?.fits[k]?.cut === null);
  const label = (k: string) =>
    k === "dead" ? l("Dead dye", "死染") : k === "IFNg" ? "IFN-γ" : k;
  return (
    <div className="modal-backdrop">
      <section
        className="modal population-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pop-title"
        onKeyDown={(e) => {
          if (batch && e.key === "Escape") e.stopPropagation();
        }}
      >
        <header className="modal-heading">
          <ScanSearch size={17} />
          <h2 id="pop-title">{l("Identify populations", "自动识别细胞群")}</h2>
          <span title={displayName}>
            {displayName} · {countText(sample.events)}
          </span>
          <button
            className="icon-button"
            disabled={locked}
            onClick={close}
            aria-label={l("Close", "关闭")}
          >
            <X size={16} />
          </button>
        </header>
        <div className="pop-toolbar">
          <div>
            <button
              className="button"
              aria-pressed={tumor}
              disabled={locked}
              onClick={() => {
                setTumor(true);
                mode(false);
              }}
            >
              {l("Tumor immune", "肿瘤免疫提取")}
            </button>
            {[false, true].map((v) => (
              <button
                key={String(v)}
                className="button"
                disabled={locked}
                aria-pressed={!tumor && v === scatter}
                onClick={() => {
                  setTumor(false);
                  mode(v);
                }}
              >
                {v
                  ? l("FSC / SSC density", "FSC / SSC 密度群")
                  : l("Mouse panel", "小鼠标记物")}
              </button>
            ))}
          </div>
          <label>
            {l("Parent", "起始群")}{" "}
            <select
              disabled={locked || tumor}
              value={tumor ? "" : root}
              onChange={(e) => {
                chooseRoot(e.target.value);
                change({});
              }}
            >
              <option value="">{l("All events", "全部事件")}</option>
              {sample.gates.map((g) => (
                <option
                  key={g.id}
                  value={g.id}
                  disabled={g.available === false}
                >
                  {g.name} · {countText(g.count)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="pop-body">
          <div className="pop-settings">
            <div className="pop-map">
              <b>{l("Marker", "标记")}</b>
              <b>{l("Channel", "通道")}</b>
              {!scatter && !tumor && (
                <>
                  <b>{l("Distribution", "分布")}</b>
                  <b>{l("Cutoff", "阈值")}</b>
                </>
              )}
            </div>
            {keys.map((k) => {
              const fit = r?.fits[k];
              return (
                <div
                  className="pop-map"
                  data-missing={map[k] == null}
                  data-current={!tumor && !scatter && k === selected}
                  onFocus={() => focus(k)}
                  onClick={() => focus(k)}
                  data-scatter={scatter || tumor}
                  key={k}
                >
                  <label htmlFor={"channel-" + k}>{label(k)}</label>
                  <select
                    id={"channel-" + k}
                    title={gainTitle(gainOf(k), zh)}
                    value={map[k] ?? ""}
                    disabled={locked}
                    onChange={(e) => {
                      const updated = { ...map };
                      if (e.target.value === "") delete updated[k];
                      else updated[k] = Number(e.target.value);
                      assign(updated);
                      if (!tumor) change({ ...cuts, [k]: "" });
                    }}
                  >
                    <option value="">
                      {conflicts.includes(k) ? l("Check", "待确认") : "—"}
                    </option>
                    {captions.map((c, i) => (
                      <option
                        key={i}
                        value={i}
                        disabled={!available(sample, i)}
                      >
                        {c.name}{gainStar(postGainFactor(sample, i))}
                        {c.label && c.label !== c.name ? " · " + c.label : ""}
                      </option>
                    ))}
                  </select>
                  {!scatter && !tumor && map[k] != null && (
                    <>
                      {fit && r ? (
                        <button
                          className="pop-spark"
                          type="button"
                          disabled={locked}
                          aria-label={label(k) + l(" distribution", " 分布")}
                        >
                          <Histogram fit={fit} cofactor={r.cofactor} />
                        </button>
                      ) : (
                        <span />
                      )}
                      <NumberField
                        inputMode="decimal"
                        aria-label={label(k) + l(" threshold", " 阈值")}
                        disabled={locked}
                        data-review={fit?.cut === null}
                        value={cuts[k] ?? ""}
                        title={gainTitle(gainOf(k), zh, fit?.cut != null
                          ? String(fit.cut)
                          : l("Clear for automatic fit", "留空自动估计"))}
                        placeholder={
                          fit?.cut != null
                            ? cutoffText(fit.cut)
                            : fit
                              ? l("Review", "待定")
                              : "…"
                        }
                        onChange={(e) =>
                          change({ ...cuts, [k]: e.target.value })
                        }
                      />
                    </>
                  )}
                </div>
              );
            })}
            {tumor && (
              <>
                <label className="pop-map" data-scatter="true">
                  {l("Stringency", "严格度")}
                  <select
                    disabled={locked}
                    value={k}
                    onChange={(e) => setK(Number(e.target.value))}
                  >
                    {[3, 3.5, 4, 4.5, 5].map((v) => (
                      <option key={v} value={v}>
                        {v.toFixed(1)} × 1.4826 MAD{" "}
                        {v === 4 ? l("· default", "· 默认") : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="pop-map" data-scatter="true">
                  FSC-A
                  <NumberField
                    inputMode="decimal"
                    placeholder={l(
                      "Lower bound · default > 0",
                      "下限 · 默认 > 0",
                    )}
                    value={floor}
                    disabled={locked}
                    onChange={(e) => setFloor(e.target.value)}
                  />
                </label>
              </>
            )}
            {(scatter || tumor) &&
              r &&
              r.rows.length > 0 &&
              r.points.length > 0 && <Clouds r={r} />}
            {tumor && (
              <p>
                {l(
                  "QC sample · asinh axes · orange gate above local background",
                  "采集质控后抽样 · asinh 坐标 · 橙框为局部背景上方候选区",
                )}
              </p>
            )}
            {!scatter && !tumor && (
              <p>
                {l(
                  "Clear to refit · Working units · Low dead dye = live. Verify with controls.",
                  "阈值用当前分析值，清空可重估。死染低值视为活细胞，请用对照复核。",
                )}
              </p>
            )}
          </div>
          <div className="pop-preview" aria-live="polite">
            {tumor && (
              <p className="pop-alert">
                {l(
                  "For rare CD45 events only. No live/dead or negative control check. Verify compensation.",
                  "仅适用于 CD45 稀少的样本。未判定活死或校准阴性对照，请核对补偿。",
                )}
              </p>
            )}
            {keys.some((k) => conflicts.includes(k) && map[k] == null) && (
              <p className="pop-alert">
                {l("Confirm ambiguous channels", "请核对有歧义的通道")} ·{" "}
                {keys
                  .filter((k) => conflicts.includes(k) && map[k] == null)
                  .join(", ")}
              </p>
            )}
            {issue || current?.failure ? (
              <p className="pop-alert">
                {issue || diagnostic(current!.failure!)}{" "}
                {current?.failure && (
                  <button className="button" onClick={() => refresh(retry + 1)}>
                    {l("Retry", "重试")}
                  </button>
                )}
              </p>
            ) : !r ? (
              <p>{l("Estimating…", "正在估计…")}</p>
            ) : (
              <>
                <div className="pop-summary">
                  <b>{l("Gate preview", "候选门预览")}</b>
                  <span>
                    {l("Fit", "拟合")} {countText(r.fit_events)} ·{" "}
                    {l("Count", "统计")} {countText(r.total)}
                  </span>
                </div>
                {grouped && r.immune != null && r.immune > 0 && (
                  <div className="pop-family">
                    {grouped.lymphoid > 0 && (
                      <span>
                        {l("Lymphoid-like", "淋巴样")}{" "}
                        <b>{countText(grouped.lymphoid)}</b>
                      </span>
                    )}
                    {grouped.myeloid > 0 && (
                      <span>
                        {l("Myeloid-like", "髓系样")}{" "}
                        <b>{countText(grouped.myeloid)}</b>
                      </span>
                    )}
                    <span>
                      {l("Unknown", "未分类")} <b>{countText(r.unknown!)}</b>
                    </span>
                    <span>
                      CD45+ <b>{countText(r.immune)}</b>
                    </span>
                  </div>
                )}
                {r.rows.length > 0 ? (
                  <table>
                    <thead>
                      <tr>
                        <th>{l("Population", "群体")}</th>
                        <th>{l("Events", "事件数")}</th>
                        <th>{l("% parent", "占父群")}</th>
                        <th>
                          {tumor
                            ? l("% total", "占全部")
                            : l("X median", "X 中位数")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.rows.map((row) => {
                        const gain = tumor ? undefined : measurementGain(gainOf(row.x), row.median);
                        return <tr key={row.id} data-classified={row.classified}>
                          <td
                            style={{ paddingLeft: 6 + row.depth * 10 }}
                            title={row.name}
                          >
                            {row.depth > 0 ? "↳ " : ""}
                            {row.name.replace(/^Auto · /, "")}
                          </td>
                          <td>
                            {countText(row.count)}
                            {row.count < 20 ? " †" : ""}
                          </td>
                          <td title={countText(row.count) + " / " + countText(row.denominator)}>
                            {formatEventShare(row.count, row.denominator)}
                          </td>
                          <td title={tumor
                            ? countText(row.count) + " / " + countText(r.total)
                            : gainTitle(gain, zh, [row.x, row.median].filter(v => v != null).join(" · "))}>
                            {tumor
                              ? formatEventShare(row.count, r.total)
                              : formatNumber(row.median, decimals) + gainStar(gain)}
                          </td>
                        </tr>;
                      })}
                    </tbody>
                  </table>
                ) : (
                  <p>
                    {l(
                      "No supported gates. Check the parent, channels and thresholds.",
                      "未找到可用门，请检查起始群、通道和阈值。",
                    )}
                  </p>
                )}
                {fit && (
                  <div className="pop-detail">
                    <div>
                      <div title={gainTitle(selectedGain, zh, fit.cut == null ? undefined : String(fit.cut))}>
                        <b>{label(selected)}{gainStar(selectedGain)}</b> ·{" "}
                        {fit.manual ? l("Manual", "手动") : l("Auto", "自动")}{" "}
                        {fit.cut == null ? "—" : cutoffText(fit.cut)}
                      </div>
                      <span>
                        {l(
                          "Parent distribution · click to set cutoff",
                          "起始群分布 · 点击设阈值",
                        )}
                      </span>
                    </div>
                    <button
                      className="pop-detail-plot"
                      disabled={locked || fit.bounds[1] <= fit.bounds[0]}
                      aria-label={l(
                        "Set cutoff on distribution",
                        "在分布图上设阈值",
                      )}
                      onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const pos =
                          e.detail === 0
                            ? 0.5
                            : Math.max(
                                0,
                                Math.min(
                                  1,
                                  (e.clientX - rect.left) / rect.width,
                                ),
                              );
                        const [a, b] = fit.bounds;
                        change({
                          ...cuts,
                          [selected]: String(
                            +(
                              Math.sinh(a + pos * (b - a)) * r.cofactor
                            ).toPrecision(6),
                          ),
                        });
                      }}
                    >
                      <Histogram fit={fit} cofactor={r.cofactor} />
                    </button>
                    <div>
                      {fit.bounds.map(v => String(Math.sinh(v) * r.cofactor)).map((v, i, pair) => (
                        <span key={i} title={v}>{formatFieldValue(v, pair[1 - i])}</span>
                      ))}{" "}
                    </div>
                  </div>
                )}
                {tumor ? (
                  <>
                    <AcquisitionQC r={r} />
                    {r.rows.length > 0 && (
                      <div className="pop-family">
                        <span>
                          {l("CD45 candidates", "CD45 候选")}{" "}
                          <b>{countText(r.rows[r.rows.length - 1].count)}</b>
                        </span>
                      </div>
                    )}
                    <p>
                      {l(
                        "QC → positive scatter → typical FSC-A/H pulse → high CD45 relative to FSC-H peers. The last gate becomes the parent of a new plot.",
                        "采集质控 → 正散射 → FSC-A/H 脉冲带 → 同等 FSC-H 下 CD45 偏高。新图以末级门为父群。",
                      )}
                    </p>
                    <p>
                      {l(
                        "Small debris and doublets may remain. Dim cells and rare sizes can be lost. Compare stringencies before interpretation.",
                        "仍可能混入碎片和双细胞，也可能漏掉弱阳性或极端大小的细胞。建议切换严格度复核。",
                      )}
                    </p>
                    {r.screen?.qc.input.time === null && (
                      <p className="pop-alert">
                        {l(
                          "No Time channel. Rate check skipped.",
                          "缺少 Time，未检查采集速率。",
                        )}
                      </p>
                    )}
                  </>
                ) : scatter ? (
                  <p>
                    {l("Outside gates", "门外")} · {countText(r.outside!)}
                    <br />
                    {l(
                      "Density regions can overlap. Scatter alone cannot identify cell types.",
                      "密度区域可能重叠，仅凭散射信号不能确定细胞身份。",
                    )}
                  </p>
                ) : (
                  <>
                    {!!unresolved.length && (
                      <p className="pop-alert">
                        {l(
                          "No clear split. Dependent gates skipped",
                          "分峰不清，已跳过依赖这些标记的门",
                        )}{" "}
                        · {unresolved.join(", ")}
                      </p>
                    )}
                    <p>
                      {l(
                        "Highlighted rows are candidates. CD11b alone or functional markers cannot assign identity.",
                        "高亮行是候选身份。仅有 CD11b 或功能标记的事件仍可属于未分类。",
                      )}
                    </p>
                    <p>
                      {l(
                        "Use singlets. Doublets and debris are not removed automatically.",
                        "建议从单细胞门开始，先排除碎片和双细胞。",
                      )}
                    </p>
                    {!sample.compensated && (
                      <p className="pop-alert">
                        {l(
                          "Confirm compensation or prior unmixing before applying.",
                          "应用前请核实补偿或上游解混状态。",
                        )}
                      </p>
                    )}
                  </>
                )}
                {r.rows.some((row) => row.count < 20) && (
                  <p className="pop-alert">
                    †{" "}
                    {l(
                      "Fewer than 20 events. Review.",
                      "不足 20 个事件，请复核。",
                    )}
                  </p>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="pop-alert">
                {diagnostic(error)}
              </p>
            )}
          </div>
        </div>
        <footer className="modal-footer">
          <button
            className="button"
            disabled={locked || !r}
            onClick={() => r && bridge.downloadSmartReport(r)}
          >
            JSON
          </button>
          <button
            className="button"
            disabled={locked || !r}
            onClick={() =>
              r && bridge.downloadStatistics(populationCsv([r]), "populations")
            }
          >
            <Download size={13} /> CSV
          </button>
          {tumor && startBatch && <button className="button tumor-batch-open" disabled={locked||!!issue} onClick={()=>startBatch(input)}>
            {l("Batch · select samples…","批量选择样本…")}
          </button>}
          {!tumor && compatible.length > 1 && (
            <button
              className="button"
              disabled={locked || !r}
              onClick={() => void exportBatch()}
              title={l(
                "Exact panel matches only. Refit per sample, reuse manual cutoffs, no edits.",
                "仅相同通道的样本，逐样本重估，沿用手动阈值，不写入门。",
              )}
            >
              {l("Batch CSV", "批量 CSV")} · {compatible.length}/
              {samples.length}
            </button>
          )}
          <span>
            {batch
              ? status
              : status ||
                l("Append only · undo as one edit", "仅追加 · 可整组撤销")}
          </span>
          <button className="button" disabled={locked} onClick={close}>
            {l("Cancel", "取消")}
          </button>
          <button
            className="button primary"
            disabled={locked || !r?.rows.length}
            onClick={async () => {
              if (
                r &&
                (await run(
                  () => bridge.populationApply(input, r.preview_token),
                  l("Candidate gates added", "已添加候选门"),
                ))
              )
                close();
            }}
          >
            {l("Add gates", "追加门")} {r?.rows.length || ""}
          </button>
        </footer>
      </section>
    </div>
  );
}
