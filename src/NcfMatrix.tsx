import { useI18n } from "./i18n";
import { formatNumber } from "./display-number";
import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import "./styles/NcfMatrix.css";

type Tube = {
  channels: string[];
  labels: (string | null)[];
  compensation: { channels: number[]; matrix: number[][] } | null;
};

// Keep exact spillover ratios in CSV, including very small values. Channel
// names are user data and may contain commas, quotes or spreadsheet formulas.
function csvName(value: string) {
  const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function display(value: number) {
  return formatNumber(value, 3);
}

function heat(value: number) {
  if (value === 0) return undefined;
  const level = Math.min(1, Math.sqrt(Math.abs(value)));
  const alpha = 0.08 + 0.92 * level;
  // On white, the blue and orange ramps cross relative luminance 0.18
  // at different opacities. On dark paper both ramps use white throughout.
  const lightInk = alpha < 0.65 ? "#112f42" : alpha < (value < 0 ? 0.914 : 0.855) ? "black" : "white";
  return {
    backgroundColor: `rgba(${value < 0 ? "177,76,20" : "9,102,155"},${alpha})`,
    color: `var(--ncf-heat-ink, ${lightInk})`,
  };
}

export default function NcfMatrix({ tube }: { tube: Tube }) {
  const zh = useI18n().locale === "zh-CN";
  const title = zh ? "原始补偿" : "Saved compensation";
  const { compensation: saved, channels, labels } = tube;
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");
  const [cell, setCell] = useState<[number, number] | null>(null);
  useEffect(() => {
    setCell(null);
    setCopy("idle");
  }, [saved]);
  useEffect(() => {
    if (copy !== "copied") return;
    const timer = window.setTimeout(() => setCopy("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [copy]);
  const n = saved?.channels.length;
  if (
    !saved ||
    !n ||
    new Set(saved.channels).size !== n ||
    saved.channels.some((i) => !Number.isInteger(i) || !channels[i]) ||
    saved.matrix.length !== n ||
    saved.matrix.some((row) => row.length !== n || !row.every(Number.isFinite))
  ) {
    return (
      <section className="ncf-matrix">
        <strong>{title}</strong>
        <p>{zh?"此样本无经过核验的溢出矩阵。":"No verified spillover matrix is available for this sample."}</p>
      </section>
    );
  }
  const { matrix } = saved;
  const names = saved.channels.map((i) => channels[i]);
  const full = saved.channels.map((i) =>
    [channels[i], labels[i]].filter(Boolean).join(" · "),
  );
  const isIdentity = matrix.every((row, i) =>
    row.every((x, j) => x === Number(i === j)),
  );
  const firstArea = (i: number) =>
    names[i]?.endsWith("-A") && names[i - 1]?.endsWith("-H");
  const describe = (i: number, j: number) =>
    `${full[j]} → ${full[i]}  ·  ${matrix[i][j]}`;
  const csv = () =>
    [
      ["Target / source", ...full].map(csvName).join(","),
      ...matrix.map((row, i) => [csvName(full[i]), ...row].join(",")),
    ].join("\r\n");
  const copyCsv = async () => {
    try {
      await navigator.clipboard.writeText(csv());
      setCopy("copied");
    } catch {
      // In an HTTP preview or a browser with clipboard access disabled,
      // keep the exact same text available for a native keyboard copy.
      setCopy("manual");
    }
  };
  return (
    <section className="ncf-matrix" aria-label={title}>
      <div className="ncf-matrix-heading">
        <strong>{title}</strong>
        <span>
          {n} × {n}
          {isIdentity && (zh?" · 单位矩阵":" · Identity")}
        </span>
        <button type="button" className="button compact" onClick={copyCsv}>
          {copy === "copied" ? <Check size={13} /> : <Copy size={13} />}
          {copy === "copied" ? (zh?"已复制":"Copied") : (zh?"复制 CSV":"Copy CSV")}
        </button>
      </div>
      <p>{zh?"溢出比例（1 = 100%）。列为来源，行为目标。":"Spillover ratios (1 = 100%). Columns are sources. Rows are targets."}</p>
      {copy === "manual" && (
        <label>
          {zh?"用 ⌘C 或 Ctrl+C 复制选中的 CSV":"Copy the selected CSV with ⌘C or Ctrl+C"}
          <textarea
            readOnly
            autoFocus
            rows={2}
            onFocus={(e) => e.currentTarget.select()}
            value={csv()}
          />
        </label>
      )}
      <div
        className="ncf-matrix-scroll"
        tabIndex={0}
        role="region"
        aria-label={zh?"溢出比例":"Spillover ratios"}
        onMouseLeave={() => setCell(null)}
      >
        <table aria-label={zh?"原始溢出比例":"Saved spillover ratios"}>
          <thead>
            <tr>
              <th scope="col">{zh?"目标 ↓ / 来源 →":"Target ↓ / Source →"}</th>
              {names.map((name, j) => (
                <th
                  key={j}
                  scope="col"
                  title={full[j]}
                  className={firstArea(j) ? "ncf-area" : undefined}
                  data-current={cell?.[1] === j}
                  aria-label={full[j]}
                >
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.map((row, i) => (
              <tr key={i} className={firstArea(i) ? "ncf-area" : undefined}>
                <th scope="row" title={full[i]} data-current={cell?.[0] === i}>
                  {names[i]} <span>{labels[saved.channels[i]]}</span>
                </th>
                {row.map((value, j) => (
                  <td
                    key={j}
                    style={heat(value)}
                    title={describe(i, j)}
                    className={firstArea(j) ? "ncf-area" : undefined}
                    data-current={cell?.[0] === i && cell[1] === j}
                    onMouseEnter={() => setCell([i, j])}
                  >
                    {display(value)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="ncf-matrix-detail">
        {cell && matrix[cell[0]]?.[cell[1]] !== undefined
          ? describe(cell[0], cell[1])
          : isIdentity
            ? (zh?"原始矩阵不改变各通道数值。":"The saved matrix leaves all channel values unchanged.")
            : (zh?"悬停查看完整数值，CSV 保留全部精度。":"Hover over a cell to see its full value. CSV retains full precision.")}
      </p>
    </section>
  );
}
