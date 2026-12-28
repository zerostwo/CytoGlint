import type { KeyboardEvent } from "react";
import type { Label } from "./batch-data";
import type { BatchFit } from "./batch-fits";
import { heatFitHint } from "./heat-fits";
import HeatScale from "./HeatScale";
import { gainStar, gainTitle } from "./gain-indicator";
import type { HeatOptions, heatSeries, mapPlate } from "./heat-map";
import { heatPlateSize, heatSection, heatSampleLabels, heatCaptionLines } from "./heat-plate";
import { typeLabel, type PlateType } from "./plate-view";
import "./styles/HeatPlate.css";

export { heatPlateSize };

interface Props {
  grid: ReturnType<typeof mapPlate>;
  stats: HeatOptions[];
  data: ReturnType<typeof heatSeries>[];
  indices?: number[];
  plate: string;
  layout: PlateType;
  basis: string;
  sourceId: string;
  plots?: ReadonlyMap<BatchFit, string>;
  l: Label;
  labels: boolean;
  values: boolean;
  fmt: (n: number | null, c: HeatOptions, range?: ReturnType<typeof heatSeries>) => string;
  title: (c: HeatOptions) => string;
  caption?: (c: HeatOptions) => string;
  dropTarget?: number;
  targeted?: string;
  focusWell: (id: string) => void;
  onSelect?: (index: number) => void;
}

// Leave enough room for full-width labels. Exact identifiers remain in the
// tooltip and CSV. Numeric values are never truncated.
function short(text: string, pixels: number) {
  const chars = Array.from(text);
  const size = (c: string) =>
    /[MWmw]|[^ -~·]/.test(c) ? 14 : /[A-Z]/.test(c) ? 11 : /[ iIl.,·]/.test(c) ? 5 : 8.5;
  if (chars.reduce((sum, c) => sum + size(c), 0) <= pixels) return text;
  // Keep suffixes such as sample numbers and gate names visible.
  let remaining = pixels - 14,
    start = 0,
    end = chars.length;
  while (start < end && remaining >= size(chars[end - 1]) && end > chars.length - 3)
    remaining -= size(chars[--end]);
  while (start < end && remaining >= size(chars[start])) remaining -= size(chars[start++]);
  return chars.slice(0, start).join("") + "…" + chars.slice(end).join("");
}

export function heatControl(label: string, activate: () => void, tabbable = true) {
  return {
    role: "button",
    "aria-label": label,
    tabIndex: tabbable ? 0 : -1,
    onClick: activate,
    onKeyDown(e: KeyboardEvent<SVGElement>) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
    },
  };
}

export default function HeatPlate({
  grid,
  stats,
  data,
  indices,
  plate,
  layout,
  basis,
  sourceId,
  plots,
  l,
  labels,
  values,
  fmt,
  title,
  caption = title,
  dropTarget,
  targeted,
  focusWell,
  onSelect,
}: Props) {
  const count = stats.length;
  const { width, height, top, left, pitch, extent, step, line, legend, keyHeight, shared } = heatPlateSize(
    grid,
    count,
    labels,
    values,
  );
  const band = Math.round(width * 0.46);
  const span = width - band - 14;
  const zh = l("en", "zh") === "zh";
  const position = (j: number) =>
    "translate(" +
    (left + (j % grid.columns) * pitch) +
    " " +
    (top + Math.floor(j / grid.columns) * step) +
    ")";
  const sampleLabels = labels ? heatSampleLabels(grid.wells) : [];
  const names = grid.wells.map((w) =>
    [
      w.id,
      ...w.samples.map((t, k) => (w.selected === t ? "✓ " : "") + (k + 1) + " · " + t.name + " · " + t.id),
    ].join(" / "),
  );

  return (
    <g className="bt-heat-plate">
      <text x="9" y="19" fontWeight="bold">
        {grid.outside > 0 && <tspan fill="#9a4d02">* </tspan>}
        {basis} · {l("Plate", "板号")} {short(plate, width - 375)} · {typeLabel(layout, l)}
        <title>{plate}</title>
      </text>
      <text x={width - 10} y="19" textAnchor="end">
        {l("Gray = missing", "灰色表示缺失")}
      </text>
      {Array.from({ length: grid.columns }, (_, i) => (
        <text key={i} x={left + i * pitch + extent / 2} y={top - 9} textAnchor="middle">
          {i + 1}
        </text>
      ))}
      {Array.from({ length: grid.rows }, (_, i) => (
        <text key={i} x={left - 12} y={top + i * step + extent / 2 + 5} textAnchor="middle">
          {String.fromCharCode(65 + i)}
        </text>
      ))}
      {grid.wells.map((w, j) => (
        <g key={w.id} transform={position(j)}>
          <title>{names[j]}</title>
          <rect
            {...(!count && w.samples.length > 1 ? heatControl(names[j], () => focusWell(w.id)) : {})}
            data-current={(!count && w.samples.length > 1 && targeted === w.id) || undefined}
            data-shared={(!count && w.samples.length > 1) || undefined}
            width={extent}
            height={extent}
            fill="white"
            stroke="#b8c9d7"
            data-well={!count ? w.id : undefined}
            data-sample={!count ? w.selected?.id : undefined}
            data-tube={!count ? (w.tube ?? undefined) : undefined}
          />
          {labels && w.selected && (
            <text x={extent / 2} y={extent + line - 2} textAnchor="middle">
              {sampleLabels[j]}
            </text>
          )}
          {w.samples.length > 1 && (
            <text
              x={extent / 2}
              y={extent + (labels ? 2 : 1) * line - 2}
              textAnchor="middle"

              fontWeight="bold"
              onClick={() => focusWell(w.id)}
              cursor="pointer"
            >
              *{w.tube ?? "—"}/{w.samples.length}
            </text>
          )}
        </g>
      ))}
      {data.map((s, i) => {
        // Section geometry follows the visible sequence. Selection, drops and
        // ordinal labels always refer to the original (possibly sparse) series.
        const original = indices?.[i] ?? i;
        const c = stats[i];
        const name = title(c);
        const numbered = (text: string) => original + 1 + " · " + text + gainStar(s.gains.some(Boolean) || undefined);
        const label = numbered(name);
        const shape = heatSection(count, i, extent);
        const y = extent + line * (Number(labels) + Number(shared) + i);
        return (
          <g key={original} data-heat-panel={original} data-dropping={dropTarget === original}>
            {grid.wells.map((w, j) => {
              const value = s.values[j],
                gain = s.gains[j],
                match = s.matches[j];
              const color = s.paint(value);
              const multi = w.samples.length > 1;
              const text = value == null ? "—" : fmt(value, c, s) + gainStar(gain);
              const detail = [
                names[j],
                name,
                match?.record && plots?.get(match.record),
                match?.record?.id,
                match && heatFitHint(match, value, !!c.formula, l),
                gainTitle(gain, zh, String(value ?? "—")),
              ]
                .filter(Boolean)
                .join(" / ");
              return (
                <g key={w.id} data-heat-cell={w.id} transform={position(j)}>
                  <title>{detail}</title>
                  <polygon
                    {...(multi ? heatControl(detail, () => focusWell(w.id), i === 0) : { role: "img", tabIndex: -1, "aria-label": detail })}
                    points={shape}
                    fill={color.fill}
                    stroke="#fff"
                    strokeWidth="0.75"
                    data-well={w.id}
                    data-sample={w.selected?.id}
                    data-tube={w.tube ?? undefined}
                    data-shared={multi || undefined}
                    data-current={(multi && targeted === w.id) || undefined}
                    data-value={value ?? ""}
                    data-fit-status={match?.status}
                  />
                  {values && w.samples.length > 0 && (
                    <g
                      onClick={multi ? () => focusWell(w.id) : undefined}
                      cursor={multi ? "pointer" : undefined}
                    >
                      <rect y={y + 1} width={extent} height={line - 1} fill={color.fill} />
                      <text
                        x={extent / 2}
                        y={y + line - 2}
                        textAnchor="middle"

                        textLength={text.length > 8 ? extent - 4 : undefined}
                        lengthAdjust="spacingAndGlyphs"
                        fill={color.text}
                      >
                        {text}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
            <g
              data-heat-legend={original}
              transform={"translate(0 " + (legend + keyHeight * i) + ")"}
              {...(onSelect ? heatControl(label, () => onSelect(original)) : {})}
            >
              <title>{label}</title>
              <path d={"M0 0h" + width + "v" + keyHeight + "H0z"} fill="transparent" />
              <rect x="10" y="6" width="17" height="17" stroke="#59778e" fill="white" />
              <polygon transform="translate(10,6)" points={heatSection(count, i, 17)} fill="#294b68" />
              {heatCaptionLines(numbered(caption(c)), band - 46).map((line, j, lines) => (
                <text key={j} x="35" y={lines.length === 1 ? 19 : 12 + j * 13}>{line}</text>
              ))}
              <HeatScale x={band} span={span} cfg={c} series={s} fmt={fmt} l={l} />
            </g>
          </g>
        );
      })}
      <text x="9" y={height - 6}>
        {short(sourceId, width - 270)}
      </text>
      <text x={width - 10} y={height - 6} textAnchor="end">
        {grid.outside > 0 && (
          <tspan fill="#9a4d02">
            * {l("Outside layout ", "超出布局 ")}
            {grid.outside}
            {shared && " · "}
          </tspan>
        )}
        {shared && l("* Tube / total", "* 管号 / 总管数")}
      </text>
    </g>
  );
}
