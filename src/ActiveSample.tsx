import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { ChevronRight } from "lucide-react";
import { acquisitionSummary, type AcquisitionSummary } from "./active-sample";
import { sampleDetails } from "./bridge";
import { formatNumber } from "./display-number";
import { useI18n } from "./i18n";
import type { Sample } from "./types";
import "./styles/ActiveSample.css";

type Props = {
  sample: Sample;
  busy: boolean;
  session?: object;
  specimen?: string;
  plateLabel?: string;
  name?: string;
  rename?: () => void;
  map?: () => void;
  details?: () => void;
};
type Reading = { key: string; session?: object; metrics: AcquisitionSummary | null };

export default function ActiveSample({
  sample, busy, session, specimen, plateLabel, name = sample.name, rename, map, details,
}: Props) {
  const zh = useI18n().locale === "zh-CN";
  const l = (en: string, cn: string) => zh ? cn : en;
  const [expanded, show] = useState(false);
  const id = useId();
  const [reading, setReading] = useState<Reading>();
  const { location, events } = sample;
  const key = JSON.stringify([sample.id, sample.sourceName ?? sample.name, events, location?.plate, location?.well]);
  // Every NCF well may expose the same engine ID. The caller binds the
  // acquisition object as session. A new project also invalidates old replies.
  const metrics = reading?.key === key && reading.session === session ? reading.metrics : undefined;
  useEffect(() => {
    if (!expanded || busy || metrics !== undefined) return;
    let stale = false;
    sampleDetails([sample.id]).then(records => {
      if (stale) return;
      if (records.length !== 1 || records[0].sample_id !== sample.id) throw Error("wrong sample");
      setReading({key, session, metrics: acquisitionSummary(events, records[0])});
    }).catch(() => {
      if (!stale) setReading({key, session, metrics: null});
    });
    return () => { stale = true; };
  }, [expanded, busy, key, session, metrics, sample.id, events]);

  const title = l("Active sample information", "当前样本信息");
  const plate = location ? (plateLabel ?? location.plate) + " · " + location.well : l("Unmapped", "未映射");
  const where = plate + (sample.manual_location ? l(" (manual)", "（手动）") : "");
  const from = [name, sample.sourceName, sample.id].filter(Boolean).join(" · ");
  const hotkey = (e: KeyboardEvent, action: () => void) => {
    if (e.key === "F2") {
      e.preventDefault();
      e.stopPropagation();
      if (!busy && !e.repeat) action();
    }
  };
  const editable = (text: string, tip: string, label: string, action?: () => void) => action ? (
    <button type="button" disabled={busy} onDoubleClick={action}
      onClick={e => { if (!e.detail) action(); }} onKeyDown={e => hotkey(e, action)}
      aria-label={label + " · " + tip} aria-keyshortcuts="F2"
      title={tip + " · " + l("Double-click or F2", "双击或 F2") + " · " + label}>
      {text}
    </button>
  ) : <span title={tip}>{text}</span>;

  const rate = l("File events/s", "文件事件/秒");
  const elapsed = l("Duration (s)", "时长 (秒)");
  const volume = l("Volume (µL)", "体积 (µL)");
  return (
    <section className="active-acq" aria-label={title}>
      <div className="active-acq-line">
        <button type="button" className="active-acq-toggle" aria-label={title}
          title={title} aria-controls={id} aria-expanded={expanded}
          onClick={() => {
            if (!expanded && metrics === null) setReading(undefined);
            show(!expanded);
          }}>
          <ChevronRight size={13}/>
        </button>
        <b className="active-acq-well" data-manual={sample.manual_location || undefined}>
          {editable(location?.well ?? plate, where, l("Map active sample", "映射当前样本"), map)}
        </b>
        <div className="active-acq-name">{editable(name, from, l("Rename active sample", "重命名当前样本"), rename)}</div>
        {!expanded && <span className="active-acq-count" title={l("Events", "事件数")}>
          {formatNumber(events, 0)}
        </span>}
      </div>
      <div className="active-acq-details" id={id} hidden={!expanded} aria-busy={metrics === undefined}>
        <div className="active-acq-from">
          <span title={where}>{where}</span>
          {specimen && <span title={l("Specimen", "标本") + " · " + specimen}>{specimen}</span>}
        </div>
        <dl>
          <div><dt>{l("Events", "事件数")}</dt><dd data-value="events">{formatNumber(events, 0)}</dd></div>
          <div title="$TOT / ($ETIM − $BTIM)"><dt>{rate}</dt><dd data-value="rate">{formatNumber(metrics?.rate)}</dd></div>
          <div title="$VOL (nL) / 1000"><dt>{volume}</dt><dd data-value="volume">{formatNumber(metrics?.volume, 3)}</dd></div>
          <div title="$ETIM − $BTIM"><dt>{elapsed}</dt><dd data-value="duration">{formatNumber(metrics?.seconds, 3)}</dd></div>
        </dl>
        <div className="active-acq-from">
          <span role="status" title={metrics?.interval}>
            {metrics === undefined ? l("Loading…", "读取中…")
              : metrics === null ? l("Unable to read metadata", "无法读取元数据")
              : metrics.merged ? l("Merged sample", "合并样本")
              : metrics.conflictingTotal ? l("Check $TOT", "请核对 $TOT")
              : metrics.interval ?? l("No valid time interval", "无有效时间区间")}
          </span>
          {details && <button type="button" disabled={busy} onClick={details}>
            {l("Details…", "详情…")}
          </button>}
        </div>
      </div>
    </section>
  );
}
