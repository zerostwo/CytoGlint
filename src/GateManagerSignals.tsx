import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useDisplayChannels } from "./AliasContext";
import { analysisOptions } from "./analysis-options";
import { populationKey } from "./batch-statistics";
import { formatNumber } from "./display-number";
import { gainStar, gainTitle, postGainFactor, measurementGain } from "./gain-indicator";
import { addGatePercentile, gateSignalChannels, gateSignalJobs } from "./gate-manager";
import { GateChoice } from "./GateManagerMenu";
import type { PlotStatisticsState } from "./PlotStatistics";
import { channelMetrics, metricName, metricValue, preset, rankName, requests, type Results } from "./PlotStatisticsData";
import type { Gate, Sample } from "./types";

export type GateStatistics = Pick<PlotStatisticsState, "read" | "revision" | "preferNcf" | "openSetting" | "withHeader">;
export type SignalMenu = "columns" | "signals" | "channels" | "compare" | "percentiles";
type Metric = keyof typeof channelMetrics;
const metrics = Object.keys(channelMetrics) as Metric[];

// No request until the user chooses a measurement. The plot reader already
// validates the gate, count and every channel. It reads sequentially and
// caches only within one workspace revision.
export function useGateSignals(
  sample: Sample,
  stats: GateStatistics | undefined,
  busy: boolean,
  zh: boolean,
) {
  const channels = useDisplayChannels(sample);
  const first = channels.findIndex((_, i) => sample.unavailable_channels?.[i] == null);
  const basis = JSON.stringify(sample.channels.map(c=>c.name));
  const [selection, setSelection] = useState<{basis:string;primary:number;extra:number[]}>();
  const active = selection?.basis === basis ? gateSignalChannels(sample,selection.primary,selection.extra) : [];
  const [index = first,...extra] = active;
  const select = (primary:number) => {
    setSelection({basis,primary,extra:extra.map(i=>i===primary ? index : i)});
  };
  const compare = (i:number) => setSelection({basis,primary:index,
    extra:extra.includes(i) ? extra.filter(j=>j!==i) : [...extra,i]});
  const [fields, setFields] = useState<Metric[]>([]);
  const [ranks, setRanks] = useState<number[]>([]);
  const [rawRank, typeRank] = useState("");
  const [notice, say] = useState("");
  const addRank = (raw:string) => {
    const next = addGatePercentile(ranks,raw);
    if(next==="invalid") say(zh?"请输入 0 至 100 的百分位":"Enter a percentile from 0 to 100");
    else if(next==="limit") say(zh?"最多可选 16 个额外百分位":"At most 16 additional percentiles");
    else {
      setRanks(next);
      typeRank("");
      say("");
    }
  };
  const [retry, again] = useState(0);
  const read = stats?.read;
  const channel = channels[index];
  const enabled =
    !!read &&
    !busy &&
    !!channel &&
    sample.unavailable_channels?.[index] == null &&
    !!sample.plots.length &&
    !!sample.gates.length &&
    (!!fields.length || !!ranks.length);
  // population_statistics always returns all channels. Changing the selected
  // channel or showing another ordinary metric needs no additional reads.
  const hpcv = fields.includes("hpcv");
  const options = useMemo(() => ({
    ...requests(ranks.map(n=>"x."+rankName(n))), signals:true, hpcv
  }), [hpcv,ranks]);
  const token = useMemo(() => ({}), [sample, stats?.revision, read, enabled, options, retry]);
  const [response, settle] = useState<{ token: object; values?: Results; failed: boolean }>();
  useEffect(() => {
    if (!enabled || !read) {
      settle(undefined);
      return;
    }
    let live = true;
    const jobs = gateSignalJobs(sample);
    void read(jobs, options, () => live)
      .then((values) => {
        if (!live) return;
        const failed = jobs.some((job) => {
          const status = values?.get(job.key)?.status;
          return status !== "ready" && status !== "unavailable";
        });
        settle({ token, values, failed });
      })
      .catch(() => {
        if (live) settle({ token, failed: true });
      });
    return () => {
      live = false;
    };
  }, [token, enabled, read, sample, options]);

  const result = enabled && response?.token === token ? response : undefined;
  const pending = enabled && !result;
  const decimals = analysisOptions().decimals;
  const names = useMemo(() => {
    const totals = new Map<string, number>();
    for (const { name } of channels) totals.set(name, (totals.get(name) ?? 0) + 1);
    return channels.map(({ name }, i) => (totals.get(name) === 1 ? name : name + " #" + (i + 1)));
  }, [channels]);
  const caption = (i: number) => {
    const c = channels[i];
    return c.label && c.label !== c.name ? names[i] + " · " + c.label : names[i];
  };
  const metric = (key: string) => metricName(key,(en,cn)=>zh?cn:en);
  const chosen = [...metrics.filter(k=>fields.includes(k)),...ranks.map(rankName)];
  const columns = !channel ? [] : [index,...extra].flatMap(i => {
    const gain = postGainFactor(sample, i);
    return chosen.map(key => {
      const value = (gate: Gate) => {
        const row = result?.values?.get(populationKey(sample.id, gate.id));
        return row?.status === "ready"
          ? metricValue(row.statistics[i], key, options, stats?.preferNcf)
          : null;
      };
      const digits = key==="valid_count" ? 0 : key==="hpcv" ? 3 :
        key==="mean"||key==="median" ? decimals : 2;
      return {
        key: i===index ? "signal."+key : "signal."+i+"."+key,
        label: names[i] + gainStar(gain) + " · " + metric(key),
        title: gainTitle(gain, zh, caption(i) + " · " + metric(key)),
        numeric: true,
        value,
        display: (gate: Gate) => {
          const v = value(gate);
          return formatNumber(v, digits) + gainStar(measurementGain(gain, v, key));
        },
      };
    });
  });
  const label = zh ? "通道统计" : "Channel statistics";
  const picker = zh ? "选择通道" : "Select channel";
  const back = zh ? "返回" : "Back";
  return {
    columns,
    pending,
    failed: result?.failed,
    retry: () => again((n) => n + 1),
    menu(page: SignalMenu, go: (kind: SignalMenu) => void) {
      if (page === "columns")
        return (
          <>
            <hr />
            <GateChoice
              label={label}
              disabled={first<0 || !sample.plots.length}
              action={() => go("signals")}
              detail={<ChevronRight size={13} />}
            />
          </>
        );
      const compareLabel = zh ? "并排显示通道" : "Compare channels";
      const rankLabel = zh ? "百分位" : "Percentiles";
      if (page === "compare") return (
        <>
          <GateChoice label={back} action={()=>go("signals")} detail={<ChevronLeft size={13} />} />
          <hr />
          {channels.map((_,i)=>(
            <GateChoice key={i} label={caption(i)} checked={i===index || extra.includes(i)}
              title={i===index ? (zh?"主通道":"Primary channel") : caption(i)}
              disabled={i===index || sample.unavailable_channels?.[i]!=null} action={()=>compare(i)}/>
          ))}
          <hr />
          <GateChoice label={zh?"仅主通道":"Primary channel only"} disabled={!extra.length}
            action={()=>setSelection({basis,primary:index,extra:[]})}/>
        </>
      );
      if (page === "percentiles") return (
        <>
          <GateChoice label={back} action={()=>go("signals")} detail={<ChevronLeft size={13} />} />
          <form className="gm-ranks" onSubmit={e=>{e.preventDefault();addRank(rawRank);}} noValidate>
            <label>
              {zh?"百分位":"Percentile"}
              <input aria-label={zh?"百分位":"Percentile"} type="number" step="any" min={0} max={100}
                title={zh?"可粘贴多个百分位，例如 10, 50, 90":"Paste one or more percentiles, e.g. 10, 50, 90"}
                onPaste={e=>{
                  const text=e.clipboardData.getData("text").trim();
                  if (/[\s,，;；]/u.test(text)) { e.preventDefault(); addRank(text); }
                }}
                value={rawRank} onChange={e=>{typeRank(e.target.value);say("");}}
                aria-invalid={!!notice}/>
            </label>
            <button type="submit" disabled={!rawRank}>{zh?"添加":"Add"}</button>
          </form>
          {notice && <small role="alert" className="gm-rank-alert">{notice}</small>}
          <div className="gm-rank-checks">
            {[...new Set([...preset,...ranks])].sort((a,b)=>a-b).map(n=>(
              <GateChoice key={n} label={metric(rankName(n))} checked={ranks.includes(n)}
                action={()=>{
                  if (ranks.includes(n)) { setRanks(ranks.filter(x=>x!==n)); say(""); }
                  else addRank(String(n));
                }}/>
            ))}
          </div>
          <hr />
          <GateChoice label={zh?"清除百分位":"Clear percentiles"} disabled={!ranks.length}
            action={()=>{setRanks([]);say("");typeRank("");}}/>
        </>
      );
      if (page === "channels")
        return (
          <>
            <GateChoice label={back} action={() => go("signals")} detail={<ChevronLeft size={13} />} />
            <hr />
            {channels.map((_, i) => (
              <GateChoice
                key={i}
                label={caption(i)}
                title={caption(i)}
                checked={i === index}
                disabled={sample.unavailable_channels?.[i] != null}
                action={() => {
                  select(i);
                  go("signals");
                }}
              />
            ))}
          </>
        );
      return (
        <>
          <GateChoice label={back} action={() => go("columns")} detail={<ChevronLeft size={13} />} />
          <GateChoice
            label={channel ? picker + " · " + caption(index) : picker}
            action={() => go("channels")}
            detail={<ChevronRight size={13} />}
          />
          <GateChoice label={compareLabel} detail={<ChevronRight size={13} />}
            disabled={channels.length < 2} action={() => go("compare")} />
          <GateChoice label={rankLabel} detail={<ChevronRight size={13} />}
            action={() => go("percentiles")} />
          <hr />
          {metrics.map((key) => (
            <GateChoice
              key={key}
              label={metric(key)}
              checked={fields.includes(key)}
              action={() =>
                setFields((old) => (old.includes(key) ? old.filter((f) => f !== key) : [...old, key]))
              }
            />
          ))}
          <hr />
          <GateChoice
            label={zh ? "清除通道统计" : "Clear channel statistics"}
            disabled={!chosen.length && !extra.length}
            action={() => {
              setFields([]);
              setRanks([]);
              setSelection({basis,primary:index,extra:[]});
              say("");
              typeRank("");
            }}
          />
        </>
      );
    },
  };
}
