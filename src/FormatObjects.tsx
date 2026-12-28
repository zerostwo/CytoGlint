import { ChevronDown, ChevronRight, ListChecks } from "lucide-react";
import { useRef, useState } from "react";
import { textChildren, textStyle, type PlotFormat, type TextTarget } from "./plot-format";
import { styleNumberOptions } from "./display-number";
import { objectRange, toggleObject, type ObjectSelection } from "./plot-format-targets";
import "./styles/FormatObjects.css";

// A single hierarchy for both the workspace defaults and the individual plot.
// Labels and ticks are cross-axis shortcuts, not duplicate leaves in this tree.
const children: Partial<Record<TextTarget, TextTarget[]>> = {
  all: ["title", "axes", "gateLabel"],
  axes: ["xAxis", "yAxis"],
  xAxis: ["xLabel", "xTicks"],
  yAxis: ["yLabel", "yTicks"],
};

export default function FormatObjects({zh, value, selected, choose, visibility, labels, spectrum}: {
  spectrum?: boolean;
  zh: boolean;
  value: PlotFormat;
  selected: ObjectSelection;
  choose: (key: ObjectSelection) => void;
  visibility: (key: ObjectSelection, visible: boolean) => void;
  labels: Map<TextTarget, string>;
}) {
  const [collapsed, set] = useState<Set<TextTarget>>(()=>new Set());
  const [multiple, enable] = useState(false);
  const anchor = useRef<TextTarget | null>(null);
  const picked = (key: TextTarget) => typeof selected === "string" ? selected === key : selected.includes(key);
  const hint = zh ? "多选 · Ctrl/⌘ 点选，Shift 连选" : "Multi-select · Ctrl/⌘ click or Shift for a range";
  function select(key: TextTarget, panel: Element | null, add: boolean, range: boolean) {
    if (range && panel && anchor.current) {
      const rows = Array.from(panel.querySelectorAll<HTMLElement>("[data-format-object]"),
        row => row.dataset.formatObject as TextTarget);
      choose(objectRange(rows, anchor.current, key));
    } else {
      anchor.current = key;
      choose(add || multiple ? toggleObject(selected, key, spectrum) : key);
    }
  }
  function toggle(key:TextTarget) {
    const result = new Set(collapsed);
    if(result.has(key)) result.delete(key); else result.add(key);
    set(result);
  }
  const row = (key:TextTarget, depth=0, parent?:TextTarget): React.ReactNode => {
    const list=children[key]?.filter(name=>!spectrum || name!=="gateLabel" && name!=="xLabel");
    const open=!!list && !collapsed.has(key);
    const label=labels.get(key)!;
    const parts=textChildren(key).filter(name=>!spectrum || name!=="gateLabel" && name!=="xLabel");
    const leaves=parts.map(id=>textStyle(value,id));
    const checked=leaves.every(s=>s.visible);
    const mixed=!checked && leaves.some(s=>s.visible);
    const custom=parts.some(id=>value.objects?.[id]);
    const style=leaves[0];
    const sameSize=leaves.every(s=>s.size===style.size);
    const size = styleNumberOptions([], style.size, " pt")[0];
    const sameFont=leaves.every(s=>s.font===style.font && s.bold===style.bold && s.italic===style.italic);
    const sameColor=leaves.every(s=>s.text===style.text && s.autoColor===style.autoColor);
    const font=sameFont?style.font:(zh?"混合":"Mixed");
    const swatch=sameColor ? (style.autoColor ? (zh?"默认":"Default") : style.text) : (zh?"混合":"Mixed");
    const expand=(open?(zh?"折叠":"Collapse"):(zh?"展开":"Expand"))+" · "+label;
    return <li key={key}>
      <div data-format-object={key} data-selected={picked(key)} style={{paddingInlineStart:depth*13+2}}>
        {list ? <button type="button" className="fo-branch" aria-expanded={open}
          title={expand} aria-label={expand} onClick={()=>toggle(key)}>
          {open?<ChevronDown size={13}/>:<ChevronRight size={13}/>}
        </button> : <span className="fo-branch"/>}
        <input type="checkbox" aria-label={(zh?"显示":"Show")+" · "+label}
          title={(zh?"显示":"Show")+" · "+label} checked={checked}
          ref={el=>{if(el)el.indeterminate=mixed}}
          onChange={e=>{
            const targets = picked(key) ? selected : key;
            anchor.current = key;
            choose(targets);
            visibility(targets, e.target.checked);
          }}/>
        <button type="button" className="fo-select" aria-pressed={picked(key)}
          aria-label={label} title={label+" · "+font+" · "+swatch+"\n"+hint}
          onKeyDown={e=>{
            const el=e.currentTarget;
            const panel=el.closest(".format-objects");
            if(!panel || e.altKey)return;
            if ((e.ctrlKey || e.metaKey || e.shiftKey) && (e.key === " " || e.key === "Enter")) {
              e.preventDefault();
              if (!e.repeat) select(key, panel, e.ctrlKey || e.metaKey, e.shiftKey);
              return;
            }
            if(e.ctrlKey || e.metaKey)return;
            const items=Array.from(panel.querySelectorAll<HTMLButtonElement>(".fo-select"));
            const i=items.indexOf(el);
            const at=(name:TextTarget)=>panel.querySelector<HTMLButtonElement>('[data-format-object="'+name+'"] .fo-select');
            if (e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              const next = items[i + (e.key === "ArrowDown" ? 1 : -1)];
              const id = next?.closest<HTMLElement>("[data-format-object]")?.dataset.formatObject;
              if (id) {
                anchor.current ??= key;
                next.focus();
                select(id as TextTarget, panel, false, true);
              }
            } else if(e.key==="ArrowRight"){
              if(list) {if(open)at(list[0])?.focus();else toggle(key);}
            }else if(e.key==="ArrowLeft"){
              if(open)toggle(key);else if(parent)at(parent)?.focus();
            }else if(e.key==="ArrowDown")items[i+1]?.focus();
            else if(e.key==="ArrowUp")items[i-1]?.focus();
            else if(e.key==="Home")items[0]?.focus();
            else if(e.key==="End")items[items.length-1]?.focus();
            else return;
            e.preventDefault();
          }}
          onClick={e => select(key, e.currentTarget.closest(".format-objects"), e.ctrlKey || e.metaKey, e.shiftKey)}>
          <span>{label}{custom && " •"}</span>
          <small style={{fontWeight:sameFont&&style.bold?700:400,fontStyle:sameFont&&style.italic?"italic":"normal"}}>{font}</small>
          <small title={sameSize ? size.title : undefined}>{sameSize ? size.label : "—"}</small>
          <span className="fo-ink" style={{backgroundColor:sameColor&&!style.autoColor?style.text:undefined}}
            data-mixed={!sameColor}>{sameColor && style.autoColor ? "A":""}</span>
        </button>
      </div>
      {open && <ul>{list!.map(child=>row(child,depth+1,key))}</ul>}
    </li>;
  };
  return <div className="format-objects" role="group" aria-label={zh?"图形对象":"Plot objects"}>
    <ul>{row("all")}</ul>
    <div className="fo-cross">
      <button type="button" className="fo-multiple" title={hint} aria-pressed={multiple}
        onClick={() => enable(!multiple)}>
        <ListChecks size={13}/>{zh ? "多选" : "Multi"}
      </button>
      {(["labels","ticks"] as const).map(key=>
        <button type="button" key={key} aria-pressed={picked(key)}
          onClick={e => select(key, e.currentTarget.closest(".format-objects"), e.ctrlKey || e.metaKey, e.shiftKey)}>{labels.get(key)}</button>)}
    </div>
  </div>;
}
