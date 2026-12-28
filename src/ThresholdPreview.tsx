import {useLayoutEffect,useMemo,useRef,useState} from "react";
import {RotateCcw,Undo2,X} from "lucide-react";
import {useDisplayChannels} from "./AliasContext";
import {channelTitle} from "./PlotAxes";
import {formatNumber} from "./display-number";
import {postGainFactor} from "./gain-indicator";
import Plot from "./Plot";
import type {PlotFormat} from "./plot-format";
import {type PlotState,type PlotView,type Sample,isGeometricGate} from "./types";
import {thresholdCursor,thresholdProjection,unit,type AxisMode,type ThresholdPoint} from "./threshold-preview";
import "./styles/ThresholdPreview.css";

export function ThresholdIcon(){
  return <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
    <path d="M1 11h2l2-5 2 6 3-10 2 8h3M1 7h14" strokeLinejoin="round"/>
    <path d="M2 14h12" strokeDasharray="2 2"/>
  </svg>;
}

type Props={plot:PlotState;sample:Sample;view:PlotView;format:PlotFormat;zh:boolean;close:()=>void};
const center={x:.5,y:.5};
type Pin={point:ThresholdPoint;mode:AxisMode};
export default function ThresholdPreview({plot,sample,view,format,zh,close}:Props){
  const dlg=useRef<HTMLDialogElement>(null);
  const surf=useRef<HTMLDivElement>(null);
  const l=(en:string,cn:string)=>zh?cn:en;
  const [mode,choose]=useState<AxisMode>("x");
  const [cursor,move]=useState<ThresholdPoint>();
  const [edits,update]=useState<Pin[]>([]);
  const pin=edits.at(-1);
  const histogram=plot.kind==="histogram";
  const channels=useDisplayChannels(sample);
  const caption=(i:number)=>channels[i]?channelTitle(channels[i],postGainFactor(sample,i)):"—";
  const x=caption(plot.settings.x), y=histogram?l("Count","计数"):caption(plot.settings.y);
  const project=useMemo(()=>thresholdProjection(plot,view.data),[plot,view.data]);
  const text=({point,mode}:Pin)=>{
    const {raw,ok}=project(point,mode);
    return [raw.x===undefined?"":"X "+formatNumber(raw.x),raw.y===undefined?"":"Y "+formatNumber(raw.y),
      ok?"":l("Outside range","超出范围")].filter(Boolean).join("  ·  ");
  };
  const set=(point:ThresholdPoint)=>{
    move(point);
    if(project(point,mode).ok)update(items=>[...items.slice(-49),{point,mode}]);
  };
  useLayoutEffect(()=>{
    const node=dlg.current!;
    node.showModal();
    surf.current?.focus({preventScroll:true});
    return ()=>node.close();
  },[]);
  const shade=({point,mode}:Pin,kind:string)=><div data-shade={kind}>
    {mode!=="y"&&<span style={{width:point.x*100+"%"}}/>}
    {mode!=="x"&&<span style={{height:point.y*100+"%"}}/>}
  </div>;
  const pos=(e:React.MouseEvent<HTMLDivElement>)=>thresholdCursor(e.clientX,e.clientY,e.currentTarget.getBoundingClientRect());
  const title=l("Threshold preview","阈值预览");
  const hint=l("Move or use arrows. Click or press Enter to pin.","移动指针或按方向键，单击或回车固定");
  const revert=()=>{move(undefined);update(items=>items.slice(0,-1))};
  return <dialog ref={dlg} className="ff-threshold" aria-label={title}
    onCancel={e=>{e.preventDefault();close()}}
    onKeyDown={e=>{
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z"&&!e.shiftKey){e.preventDefault();revert()}
    }}>
    <header><ThresholdIcon/><strong>{title}</strong><span title={plot.name}>{plot.name}</span>
      <button type="button" aria-label={l("Close","关闭")} onClick={close}><X size={14}/></button>
    </header>
    <div className="th-controls">
      {(["x","y","xy"] as const).map(axis=>histogram&&axis!=="x"?null:
        <button key={axis} type="button" data-th-axis={axis} aria-pressed={axis===mode}
          title={axis==="x"?x:axis==="y"?y:x+" × "+y}
          onClick={()=>{choose(axis);move(undefined);surf.current?.focus()}}>
          {axis==="xy"?"X + Y":axis.toUpperCase()}
        </button>)}
      <span/>
      <button type="button" disabled={!pin} data-th-undo title="Ctrl+Z" onClick={revert}>
        <Undo2 size={13}/>{l("Undo","撤销")}</button>
      <button type="button" disabled={!pin} data-th-reset onClick={()=>{move(undefined);update([])}}>
        <RotateCcw size={13}/>{l("Reset","重置")}</button>
    </div>
    <div className="th-plot">
      <Plot data={view.data} settings={plot.settings} format={format} xLabel={x} yLabel={y}
        selected={null} disabled tool="select" density={plot.kind==="density"} gates={view.gates.filter(isGeometricGate)}
        onDraw={()=>{}} onSelect={()=>{}} showOutliers={plot.show_outliers}
        previewLayer={area=><div tabIndex={0} role="group" aria-label={hint} ref={surf} className="th-surface"
          style={area} onPointerMove={e=>move(pos(e))} onPointerLeave={()=>move(undefined)}
          onPointerCancel={()=>move(undefined)} onClick={e=>set(pos(e))}
          onKeyDown={e=>{
            if(e.altKey||e.ctrlKey||e.metaKey)return;
            const point=cursor??pin?.point??center;
            if(e.key==="Enter"||e.key===" "){e.preventDefault();set(point);return}
            const dx=e.key==="ArrowLeft"?-1:e.key==="ArrowRight"?1:0;
            const dy=e.key==="ArrowUp"?1:e.key==="ArrowDown"?-1:0;
            if(!dx&&!dy)return;
            e.preventDefault();
            const step=e.shiftKey?10:1;
            move({x:unit(point.x+dx*step/area.width),y:unit(point.y+dy*step/area.height)});
          }}>
          {pin&&shade(pin,"pin")}{cursor&&shade({point:cursor,mode},"cursor")}
        </div>}/>
    </div>
    <div className="th-values">
      <div><i/>{l("Pinned","已固定")}<output data-th-pinned>{pin?text(pin):"—"}</output></div>
      <div><i/>{l("Target","候选")}<span data-th-target>{cursor?text({point:cursor,mode}):hint}</span></div>
    </div>
    <footer>{l("Display values only. No acquisition or event changes.","仅预览显示值，不改变采集或事件。")}</footer>
  </dialog>;
}
