import {preferences as spacePreferences} from "./space-context.ts";
import { gainStar, gainTitle, channelGain } from "./gain-indicator";
import { useRef, useState, type ReactNode, type TdHTMLAttributes } from "react";
import { Columns3, X } from "lucide-react";
import { useI18n } from "./i18n";
import type { Channel, Sample, Statistic } from "./types";
import {
  columns,
  keys,
  standard,
  type Column,
  type SortOrder,
  sortedRows,
  statisticCell,
  signalLabel,
} from "./display-statistics";

export default function StatisticsRows({
  statistics,
  useNcf,
  channels,
  sample,
  cell,
  fields = standard,
  sort,
}: {
  statistics: Statistic[];
  useNcf?: boolean;
  channels?: Channel[];
  sample?: Sample;
  cell?: (row: number, col: number) => TdHTMLAttributes<HTMLTableCellElement>;
  fields?: Column[];
  sort?: SortOrder;
}) {
  const { diagnostic, locale } = useI18n();
  const zh = locale === "zh-CN";
  return (
    <>
      {sortedRows(statistics, sort, useNcf).map(({ stat, i }, row) => {
        const label = signalLabel(stat, channels?.[i]);
        const gain = channelGain(sample, i, stat);
        return (
          <tr
            key={stat.channel + "-" + i}
            title={
              stat.unavailable_reason
                ? diagnostic(stat.unavailable_reason)
                : undefined
            }
          >
            <td {...cell?.(row, 0)} title={gainTitle(gain, zh, cell ? stat.channel + label : undefined)}>
              {stat.channel}{gainStar(gain)}
              {label && <span className="stat-dye">{label}</span>}
            </td>
            {fields.map((key, j) => {
              const { text, mark, raw } = statisticCell(stat, key, useNcf, gain);
              return (
                <td
                  {...cell?.(row, j + 1)}
                  key={key}
                  title={gainTitle(mark, zh, raw)}
                >
                  {text}
                </td>
              );
            })}
          </tr>
        );
      })}
    </>
  );
}

const storageKey = "flowforge.statistics.columns.v1";
export function useStatisticsLayout(useNcf: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  const { locale, t } = useI18n(),
    zh = locale === "zh-CN";
  const [sort, changeSort] = useState<SortOrder>();
  const [selected, change] = useState<Column[]>(() => {
    try {
      const saved = JSON.parse(spacePreferences.getItem(storageKey) ?? "null");
      if (Array.isArray(saved) && saved.some((k) => keys.includes(k)))
        return keys.filter((k) => saved.includes(k));
    } catch {
      /* Optional browser preference */
    }
    return standard;
  });
  const update = (list: Column[]) => {
    change(list);
    try {
      spacePreferences.setItem(storageKey, JSON.stringify(list));
    } catch {
      /* Session only */
    }
  };
  const available = keys.filter(
    (k) => useNcf || !["p10", "p20", "p80", "p84", "p90"].includes(k),
  );
  const visible = available.filter((k) => selected.includes(k));
  const fields = visible.length ? visible : standard;
  const order =
    sort && (sort.key === "channel" || fields.includes(sort.key))
      ? sort
      : undefined;
  const label = (k: Column | "channel") => k === "channel" ? t("app.channels") : columns[k][zh ? 1 : 0];
  const header = (k: Column | "channel", extra?: ReactNode) => {
    const hit = order?.key === k;
    return (
      <th
        key={k}
        aria-sort={hit ? (order?.reverse ? "descending" : "ascending") : "none"}
      >
        <button
          onClick={() =>
            changeSort(
              !hit
                ? { key: k, reverse: false }
                : !order?.reverse
                  ? { key: k, reverse: true }
                  : undefined,
            )
          }
        >
          {label(k)}
          {hit ? (order?.reverse ? " ▾" : " ▴") : ""}
        </button>
        {extra}
      </th>
    );
  };
  const title = zh ? "统计列" : "Statistics columns";
  const openColumns = () => ref.current?.showModal();
  const picker = (
    <>
      <button
        aria-haspopup="dialog"
        className="choose-statistics"
        title={title}
        aria-label={title}
        onClick={openColumns}
      >
        <Columns3 size={14} />
      </button>
      <dialog
        className="ff-preferences column-options statistics-columns"
        ref={ref}
        aria-label={title}
      >
        <header>
          <strong>{title}</strong>
          <button
            aria-label={zh ? "关闭" : "Close"}
            onClick={() => ref.current?.close()}
          >
            <X size={16} />
          </button>
        </header>
        <div>
          {available.map((k) => (
            <label key={k}>
              <input
                type="checkbox"
                checked={fields.includes(k)}
                disabled={fields.length === 1 && fields.includes(k)}
                onChange={(e) =>
                  update(
                    e.target.checked
                      ? [...fields, k]
                      : fields.filter((v) => v !== k),
                  )
                }
              />
              {columns[k][zh ? 1 : 0]}
            </label>
          ))}
        </div>
        <footer>
          <button onClick={() => update(available)}>
            {zh ? "全选" : "All"}
          </button>
          <button
            onClick={() => {
              update(standard);
              changeSort(undefined);
            }}
          >
            {zh ? "恢复默认" : "Reset"}
          </button>
          <button onClick={() => ref.current?.close()}>
            {zh ? "完成" : "Done"}
          </button>
        </footer>
      </dialog>
    </>
  );
  return {
    fields,
    sort: order,
    picker,
    openColumns,
    labels: [label("channel"), ...fields.map(label)],
    headers: (copy?: ReactNode) => (
      <tr>
        {header("channel", copy)}
        {fields.map(k => header(k))}
      </tr>
    ),
  };
}
