import { ChevronLeft, ChevronRight, ChevronDown, Search } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import { useI18n } from "./i18n";
import type { Workspace, Sample } from "./types";
import { ownerKey } from "./work-list";
import { filterSamples, sampleOption, platePosition, type PlateIndex } from "./sample-commands";
import { sampleSequence } from "./sample-sequence";
import type { BlankTree } from "./blank-sample";
import "./styles/SampleNavigator.css";
import { sampleRowActions } from "./SampleNames";

export default function SampleNavigator({
  workspace,
  busy,
  onSample,
  blank,
  numberLabels,
  plateInfo,
  onRenameSample,
}: {
  blank?: BlankTree;
  plateInfo?: PlateIndex;
  numberLabels?: ReadonlyMap<string, string>;
  workspace: Workspace;
  busy: boolean;
  onSample: (id: string) => void;
  onRenameSample: (s: Sample) => void;
}) {
  const { locale } = useI18n(),
    zh = locale === "zh-CN";
  const [query, setQuery] = useState("");
  const { samples, active_id } = workspace;
  const advance = blank?.advance;
  const [expanded,toggle] = useState(false);
  const menu=useRef<HTMLSpanElement>(null);
  useEffect(()=>{
    if (!expanded) return;
    const leave = (e:Event) => {
      if (!menu.current?.contains(e.target as Node)) toggle(false);
    };
    document.addEventListener("pointerdown",leave,true);
    document.addEventListener("focusin",leave,true);
    return ()=>{
      document.removeEventListener("pointerdown",leave,true);
      document.removeEventListener("focusin",leave,true);
    };
  },[expanded]);
  useEffect(()=>toggle(false),[busy,active_id]);
  const rowActions = sampleRowActions<Sample>(busy, s => open(s.id), onRenameSample);
  if (!samples.length || (samples.length < 2 && !advance)) return null;
  const {order,index}=sampleSequence(workspace);
  const go=(inherit:boolean)=>{
    toggle(false);
    if (!busy && advance) {
      setQuery("");
      advance(inherit);
    }
  };
  const match = query.trim().toLowerCase();
  const numbers = new Map<string, string>();
  if (match) for (const node of workspace.experiment_hierarchy?.nodes ?? []) {
    if (node.kind !== "specimen") continue;
    const number = numberLabels?.get(ownerKey({ specimen_id: node.id }));
    if (number) for (const id of node.sample_ids) numbers.set(id, number);
  }
  const current = order[index]?.sample;
  const position = (sample?: Sample) => platePosition(sample?.location,plateInfo);
  const results = !match ? [] : plateInfo
    ? filterSamples(order.map(({sample,path}, i) => ({
        ...sampleOption(sample,path,i,plateInfo), sample, path, specimenNumber:numbers.get(sample.id),
      })),match)
    : order.filter(({ sample, path }) =>
        [
          sample.name,
          sample.sourceName ?? "",
          sample.id,
          numbers.get(sample.id) ?? "",
          path,
          sample.location?.plate ?? "",
          sample.location?.well ?? "",
        ].some((s) => s.toLowerCase().includes(match)),
      );
  const open = (id: string) => {
    if (busy) return;
    setQuery("");
    if (id !== active_id) onSample(id);
  };
  const label = zh ? "搜索样本或分组" : "Find sample or group";
  return (
    <div className="sample-navigator">
      <div>
        <button
          aria-label={zh ? "上一个样本" : "Previous sample"}
          disabled={busy || index < 1}
          onClick={() => open(order[index - 1].sample.id)}
        >
          <ChevronLeft size={16} />
        </button>
        <select
          aria-label={zh ? "当前样本" : "Active sample"}
          disabled={busy}
          value={active_id ?? ""}
          onChange={(e) => open(e.target.value)}
          title={current && [position(current)?.full,current.name].filter(Boolean).join(" · ")}
        >
          {order.map(({ sample, path }, i) => (
            <option key={sample.id} value={sample.id} title={[position(sample)?.full,path].filter(Boolean).join(" · ")}>
              {position(sample)?.short ?? i + 1} · {sample.name}
            </option>
          ))}
        </select>
        <button
          aria-label={zh ? "下一个样本" : "Next sample"}
          title={advance ? (zh ? "下一个样本" : "Next sample") + " · F4" : undefined}
          aria-keyshortcuts={advance ? "F4" : undefined}
          disabled={busy || index < 0 || (!advance && index === order.length - 1)}
          onClick={() => advance ? go(true) : open(order[index + 1].sample.id)}
        >
          <ChevronRight size={16} />
        </button>
        {advance && <span ref={menu} className="sn-split" onKeyDown={e=>{
          if(e.key==="Escape"&&expanded){
            e.preventDefault();e.stopPropagation();toggle(false);
            menu.current?.querySelector("button")?.focus();
          }
        }}>
          <button type="button" className="sn-more" disabled={busy||index<0} aria-expanded={expanded}
            aria-label={zh?"下一样本选项":"Next sample options"}
            title={zh?"下一样本选项":"Next sample options"} onClick={()=>toggle(v=>!v)}>
            <ChevronDown size={13}/>
          </button>
          {expanded && <span className="sn-options">
            <button onClick={()=>go(true)}>{zh?"下一个样本":"Next sample"}<kbd>F4</kbd></button>
            <button onClick={()=>go(false)}>{zh?"不带模板":"Without template"}<kbd>F3</kbd></button>
          </span>}
        </span>}
      </div>
      <label>
        <Search size={14} />
        <input
          type="search"
          value={query}
          aria-label={label}
          placeholder={label}
          title={plateInfo ? (zh ? "可搜索板号、板名和标本编号" : "Also searches plate IDs, plate names and specimen numbers") : (zh ? "可搜索标本编号" : "Also searches specimen numbers")}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setQuery("");
            if (e.key === "Enter" && results.length === 1)
              open(results[0].sample.id);
          }}
        />
      </label>
      {match && (
        <section>
          {!results.length && (zh ? "无匹配样本" : "No matching samples")}
          {results.map(({ sample, path }) => (
            <button
              key={sample.id}
              disabled={busy}
              {...rowActions(sample)}
            >
              <strong>{sample.name}</strong>
              <small>
                {[position(sample)?.full, sample.id, numbers.has(sample.id) && "#" + numbers.get(sample.id), path].filter(Boolean).join(" · ")}
              </small>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
