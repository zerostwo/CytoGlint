import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { useChannelAliases } from "./AliasContext";
import { sampleDetails, downloadStatistics } from "./bridge";
import { formatNumber } from "./display-number";
import { parameterCsv, thresholdCaption, workChannels, workCompensation, workParameters, type ParameterRow } from "./work-parameters";
import type { PlateLabel } from "./plate-view";
import type { Workspace } from "./types";

type Props = {
  workspace: Workspace;
  labels?: ReadonlyMap<string, string>;
  order: string[];
  selected: string[];
  busy: boolean;
  close: () => void;
  l: PlateLabel;
};
const pageSize = 48;
export default function WorkParameters({workspace, order, selected, busy, close, l, labels}: Props) {
  const aliases = useChannelAliases();
  const [retry, reload] = useState(0);
  const [result, setResult] = useState<{workspace: Workspace; rows?: Map<string, ParameterRow>}>();
  const [only, limit] = useState(false);
  const [gains, showGains] = useState(true);
  const [hide, hideUnavailable] = useState(false);
  const [query, search] = useState("");
  const [offset, move] = useState(0);
  useEffect(() => {
    let live = true;
    setResult(undefined);
    move(0);
    async function read() {
      const rows = new Map<string, ParameterRow>();
      const ids = workspace.samples.map(s => s.id);
      for (let i = 0; i < ids.length; i += 24) {
        const batch = ids.slice(i, i + 24);
        const records = await sampleDetails(batch);
        if (!live) return;
        for (const row of workParameters(workspace, batch, records, aliases))
          rows.set(row.sample.id, row);
      }
      if (rows.size !== ids.length) throw Error("Sample list changed");
      setResult({workspace, rows});
    }
    void read().catch(() => { if (live) setResult({workspace}); });
    return () => { live = false; };
  }, [workspace, aliases, retry]);

  if (result?.workspace !== workspace)
    return <p role="status" className="pm-row-status">{l("Reading parameters…","正在读取参数…")}</p>;
  if (!result.rows)
    return <p role="alert" className="pm-row-status">
      {l("Cannot verify the sample records.","无法核对样本记录。")}
      <button type="button" onClick={()=>reload(retry + 1)}>{l("Retry","重试")}</button>
    </p>;
  const checked = new Set(selected);
  const rows = order.flatMap(id => only && !checked.has(id) ? [] : result.rows!.get(id) ?? []);
  const names = workChannels(rows, query, hide);
  const plates = new Set(rows.flatMap(({ sample }) => sample.location ? [sample.location.plate] : []));
  const showPlate = plates.size > 1 || [...plates].some(plate => labels?.has(plate));
  const first = offset >= rows.length ? 0 : offset, end = Math.min(rows.length, first + pageSize);
  const title = l("Acquisition parameters", "采集参数");
  return <fieldset className="pm-parameters pm-list" disabled={busy}>
    <div className="pm-filter">
      <input type="search" value={query} aria-label={l("Find channel or alias","查找通道或别名")}
        placeholder={l("Channel or alias","通道或别名")} onChange={e => search(e.target.value)}/>
      <label><input data-wp-filter="checked" type="checkbox" checked={only} disabled={!selected.length}
        onChange={e=>{limit(e.target.checked);move(0);}}/>{l("Checked only","仅已勾选")} · {selected.length}</label>
      <label><input data-wp-filter="available" type="checkbox" checked={hide}
        onChange={e=>hideUnavailable(e.target.checked)}/>{l("Hide unavailable","隐藏不可用参数")}</label>
      <label><input data-wp-filter="gains" type="checkbox" checked={gains}
        onChange={e=>showGains(e.target.checked)}/>{l("Gain & voltage","增益与电压")}</label>
      <b role="status">{names.length} {l(names.length === 1 ? "channel" : "channels","个通道")}</b>
      <button type="button" disabled={!names.length} data-wp-export=""
        onClick={()=>downloadStatistics(parameterCsv(rows,names,gains,hide,l),"work-list","parameters")}>
        <Download size={13}/> CSV
      </button>
    </div>
    <div className="pm-list-scroll" tabIndex={0} role="region" aria-label={title}>
      <table aria-label={title}>
        <thead><tr>
          <th>{l("Sample · ID","样本 · ID")}</th><th>{showPlate ? l("Plate · Well","板 · 孔") : l("Well","孔位")}</th>
          <th title="$TR">{l("Threshold","阈值")}</th>
          <th>{l("Compensation","补偿")}</th><th>{l("Plots / gates","图 / 门")}</th>
          {names.map(name => <th key={name} data-wp-channel={name} title={name}>{name}</th>)}
          <th>{l("Events","事件")}</th><th title="$BTIM">{l("Start","开始")}</th><th title="$ETIM">{l("End","结束")}</th>
        </tr></thead>
        <tbody>{rows.slice(first,end).map(({ sample: s, threshold, signals, start, end }) => {
          const label = (s.display_name ?? s.name) + " · " + s.id;
          const plate = s.location && (labels?.get(s.location.plate) ?? s.location.plate);
          const position = s.location && plate + " · " + s.location.well;
          return <tr key={s.id} data-wp-id={s.id} aria-selected={checked.has(s.id)}>
            <th scope="row" title={label}>{label}</th>
            <td title={position || undefined}>{showPlate && plate && <>
              <span style={{display:"inline-block", maxWidth:"7em", overflow:"hidden", textOverflow:"ellipsis", verticalAlign:"bottom"}}>{plate}</span>
              {" · "}
            </>}{s.location?.well ?? "—"}</td>
            <td title={threshold} data-wp-value="threshold">{thresholdCaption(threshold)}</td>
            <td data-wp-value="compensation">{workCompensation(s,l)}</td><td>{s.plots.length} / {s.gates.length}</td>
            {names.map(name => {
              const v = signals.get(name);
              if (!v || (v.unavailable && hide)) return <td key={name}>—</td>;
              const caption = v.ambiguous ? l("Ambiguous","重名") : v.unavailable
                ? l("Unavailable","不可用") : v.alias || v.label || "✓";
              const pairs = gains ? [
                [l("Gain","增益"), v.gain], [l("Amp","放大"), v.amplifier], ["V", v.voltage],
              ] as const : [];
              const values = pairs.flatMap(([key,value]) => value === undefined ? [] : [{key,value}]);
              const about = [name, v.detector, v.label, v.alias, v.unavailable && l("Unavailable","不可用"),
                gains && v.linear != null && (l("Linear gain","线性增益") + " " +
                  (v.linear ? l("Yes","是") : l("No","否"))),
                ...values.map(({key,value}) => key+" "+value)].filter(Boolean).join(" · ");
              return <td key={name} data-wp-signal={name} title={about} data-unavailable={v.unavailable}>
                {v.alias ? <b>{caption}</b> : caption}
                {!!values.length && <small>{values.map(({key,value}) => key+" "+formatNumber(value)).join(" · ")}</small>}
              </td>;
            })}
            <td className="pm-events">{formatNumber(s.events,0)}</td><td>{start ?? "—"}</td><td>{end ?? "—"}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    <footer>
      <span>{l("✓ Recorded · Bold = project alias", "✓ 已记录 · 粗体为工作别名")}
        {gains && l(" · Amp = $PnG · V = $PnV"," · 放大 = $PnG · V = $PnV")}</span>
      {rows.length > pageSize && <button type="button" disabled={!first}
        onClick={()=>move(first-pageSize)}>{l("Previous","上一页")}</button>}
      <output>{first+1}–{end} / {rows.length}</output>
      <button type="button" data-wp-close="" onClick={close}>{l("Close","关闭")}</button>
      {rows.length > pageSize && <button type="button" disabled={end>=rows.length}
        onClick={()=>move(end)}>{l("Next","下一页")}</button>}
    </footer>
  </fieldset>;
}
