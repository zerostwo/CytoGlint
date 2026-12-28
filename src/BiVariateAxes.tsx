import {useLayoutEffect,useRef,useState} from 'react';
import {previewBiVariateDraft} from './bridge';
import GridAxisDialog from './GridAxisDialog';
import {axisLimitText} from './axis-ticks';
import {thumbnailFrame} from './plot-frame';
import type {PlotFormat} from './plot-format';
import type {AxisRanges,PlotData} from './types';
import {resolvedBiVariateAxes,type BiVariateAxisView,type BiVariatePreview,type BiVariatePreviewRequest} from './bivariate-compensation';
import {dragGridAxis,gridBelowZero,type GridAxis,type GridAxisGrip} from './bivariate-axis-drag';

interface Trial {request:BiVariatePreviewRequest;data:BiVariatePreview;raw?:BiVariatePreview;views:Record<string,BiVariateAxisView>}
interface Input {request:BiVariatePreviewRequest;names:Record<number,string>;overlay:boolean}

// Do not stretch a canvas or re-bin already aggregated events. A provisional
// frame is generated from source data, including histograms and optional raw
// layers. Keep at most one request running and the newest pointer position.
export function useGridAxisPreview(){
  const [trial,paint]=useState<Trial>(),[active,setActive]=useState(false);
  const generation=useRef(0),running=useRef(false),pending=useRef<Input|undefined>(undefined);
  const pump=async()=>{
    if(running.current||!pending.current)return;
    running.current=true;
    const id=generation.current,{request,names,overlay}=pending.current;
    pending.current=undefined;
    try{
      const data=await previewBiVariateDraft(request);
      if(id!==generation.current)return;
      const views=resolvedBiVariateAxes(request,data,names);
      let raw:BiVariatePreview|undefined;
      if(overlay){
        const input={...request,axis_views:views,mode:'blank' as const,plot_type:'scatter' as const};
        raw=await previewBiVariateDraft(input);
        if(id!==generation.current)return;
        resolvedBiVariateAxes(input,raw,names);
        if(raw.sample_total!==data.sample_total||raw.population_total!==data.population_total||raw.preview_events!==data.preview_events)return;
      }
      paint({request,data,raw,views});
    }catch{
      // Keep the last verified frame. Release validates again and reports
      // errors through the same path as manual Fit and Auto Below Zero.
    }finally{
      running.current=false;
      void pump();
    }
  };
  function discard(){generation.current++;pending.current=undefined;}
  useLayoutEffect(()=>discard,[]);
  return {trial,active,
    start:()=>setActive(true),
    cancel:()=>{discard();paint(undefined);setActive(false);},
    preview:(input?:Input)=>{
      if(!input){discard();paint(undefined);return;}
      pending.current=input;
      void pump();
    },
  };
}

type Axis='x'|'y';
type Grip=Exclude<GridAxisGrip,'zoom'>;
interface Props {
  pixels:number;format:PlotFormat;data:PlotData;shown?:PlotData;ranges:AxisRanges;zh:boolean;enabled:boolean;
  views:Record<string,BiVariateAxisView>;names:Record<Axis,string>;channelRanges:Record<Axis,number>;
  start:()=>void;cancel:()=>void;
  preview:(name:string,view?:BiVariateAxisView)=>void;
  commit:(axis:Axis,grip:Grip,view?:BiVariateAxisView)=>void;
}
interface Gesture {
  dir:Axis;grip:Grip;mode:GridAxisGrip;axis:GridAxis;
  target:HTMLButtonElement;pointer:number;start:number;distance:number;
  frame:number;cleanup:()=>void;
}
interface Reading {dir:Axis;grip:Grip;value:string;marker?:number}
const position=(a:Axis,e:React.PointerEvent)=>a==='x'?e.clientX:-e.clientY;
const limits=(raw:[number,number])=>axisLimitText({type:'linear'},raw);

export function BiVariateAxes({pixels,format,data,shown=data,ranges,views,names,channelRanges,zh,enabled,start,cancel,preview,commit}:Props){
  const gesture=useRef<Gesture|undefined>(undefined);
  const [editor,edit]=useState<{axis:GridAxis;dir:Axis;grip:Grip;trigger:HTMLButtonElement}>();
  const [reading,read]=useState<Reading>();
  // Match Plot's disabled-thumbnail surface and BiVariateOverlay at 20–100%.
  const w=Math.max(pixels,200),scale=pixels/w;
  const {pad}=thumbnailFrame({width:w,height:w},format);
  const left=pad.left*scale,bottom=(w-pad.bottom)*scale;
  function reset(){
    const g=gesture.current;
    if(!g)return;
    gesture.current=undefined;
    cancelAnimationFrame(g.frame);
    g.cleanup();
    if(g.target.hasPointerCapture(g.pointer))g.target.releasePointerCapture(g.pointer);
    read(undefined);
    cancel();
  }
  useLayoutEffect(()=>reset,[pixels,enabled,data,format]);
  function show(g:Gesture,view?:BiVariateAxisView){
    const {axis,dir,grip}=g;
    const raw=view?.range??axis.raw,[lo,hi]=limits(raw);
    const bi=gridBelowZero(axis);
    const value=grip==='bi'&&bi
      ? 'Bi '+(!view&&bi.approximate?'≈':'')+(view?.logicle_setting?.source?.below_zero??bi.value).toLocaleString(zh?'zh-CN':'en-US')
      : g.mode==='low'?lo:g.mode==='high'?hi:lo+' … '+hi;
    const marker=grip==='bi'&&bi?Math.max(bi.inset,Math.min(axis.pixels-bi.inset,bi.marker+g.distance)):undefined;
    read({dir,grip,value,marker});
  }
  function down(e:React.PointerEvent<HTMLButtonElement>,axis:GridAxis,dir:Axis,grip:Grip){
    if(!enabled||!e.isPrimary||e.button!==0||e.ctrlKey||gesture.current||document.querySelector('.bi-axis-control[data-dragging]'))return;
    e.stopPropagation();
    const target=e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape')return;
      event.preventDefault();event.stopImmediatePropagation();reset();
    };
    window.addEventListener('keydown',escape,true);
    window.addEventListener('blur',reset);
    const mode=grip==='bi'?grip:e.shiftKey?'zoom':e.altKey?'pan':grip;
    const g:Gesture={dir,grip,mode,axis,target,pointer:e.pointerId,start:position(dir,e),distance:0,frame:0,
      cleanup:()=>{window.removeEventListener('keydown',escape,true);window.removeEventListener('blur',reset);}};
    gesture.current=g;
    start();show(g);
  }
  function move(e:React.PointerEvent){
    const g=gesture.current;
    if(!g||g.pointer!==e.pointerId)return;
    const distance=position(g.dir,e)-g.start;
    const delta=Math.abs(distance)<3?0:distance;
    if(g.distance===delta)return;
    g.distance=delta;
    cancelAnimationFrame(g.frame);
    g.frame=requestAnimationFrame(()=>{
      const next=dragGridAxis(g.axis,g.mode,g.distance);
      show(g,next);preview(g.axis.name,next);
    });
  }
  function end(e:React.PointerEvent){
    const g=gesture.current;
    if(!g||e.pointerId!==g.pointer)return;
    const distance=position(g.dir,e)-g.start;
    const next=Math.abs(distance)>=3?dragGridAxis(g.axis,g.mode,distance):undefined;
    reset();
    if(next&&enabled)commit(g.dir,g.grip,next);
  }
  function controls(dir:Axis){
    const horizontal=dir==='x',name=names[dir],view=views[name],raw=view?.range??ranges[dir];
    if(!horizontal&&data.histogram)return null;
    const span=horizontal?pixels-pad.right*scale-left:bottom-pad.top*scale;
    if(!view||!raw||span<24)return null;
    const offset=horizontal?0:2;
    const axis:GridAxis={name,view,display:[shown.bounds[offset],shown.bounds[offset+1]],raw,pixels:span,channelRange:channelRanges[dir]};
    const bi=gridBelowZero(axis),text=limits(raw);
    const grips:Grip[]=bi?['pan','low','high','bi']:['pan','low','high'];
    const size=Math.min(16,span/4),depth=Math.min(15,16*scale);
    const active=reading?.dir===dir?reading:undefined;
    return grips.map(grip=>{
      const isBi=grip==='bi',pan=grip==='pan';
      const marker=active?.marker??bi?.marker??0;
      const startOffset=grip==='high'?span-size:isBi?marker-size/2:0;
      const length=pan?span:size,thickness=pan?(horizontal?pad.bottom*scale:left):depth;
      const style=horizontal
        ?{left:left+startOffset,top:bottom,width:length,height:thickness}
        :{left:left-thickness,top:bottom-startOffset-length,width:thickness,height:length};
      const label=name+' · '+dir.toUpperCase()+' · '+(isBi?(zh?'零以下范围':'Below-zero range'):pan?(zh?'平移':'Pan')
        :grip==='low'?(zh?'最小值':'Minimum'):(zh?'最大值':'Maximum'));
      const help=pan?(zh?'拖动平移 · Shift 拖动缩放':'Drag to pan · Shift-drag to zoom')
        :isBi?(zh?'拖动调整零以下范围 · 双击自动调整':'Drag to adjust Below Zero · Double-click to fit')
        :(zh?'拖动调整范围 · 双击自动范围':'Drag limit · Double-click for auto range');
      const value=isBi&&bi?(bi.approximate?'≈':'')+bi.value.toLocaleString(zh?'zh-CN':'en-US'):pan?text.join(' … '):text[grip==='low'?0:1];
      const open=(e:React.SyntheticEvent<HTMLButtonElement>)=>{
        e.preventDefault();e.stopPropagation();
        if(enabled&&!gesture.current)edit({axis,dir,grip,trigger:e.currentTarget});
      };
      return <button key={dir+grip} type="button" className="bi-axis-control" data-axis={dir} data-grip={grip}
        data-dragging={active?.grip===grip||undefined} disabled={!enabled} style={style}
        aria-label={label+' · '+value} aria-haspopup="dialog" aria-keyshortcuts="F2 Shift+F10"
        title={label+' · '+value+' — '+help+(zh?' · 右键或 F2 输入数值':' · Right-click or F2 to enter values')}
        onContextMenu={open}
        onPointerDown={e=>down(e,axis,dir,grip)} onPointerMove={move} onPointerUp={end}
        onPointerCancel={reset} onLostPointerCapture={reset}
        onDoubleClick={e=>{e.stopPropagation();if(enabled&&!gesture.current)commit(dir,grip);}}
        onKeyDown={e=>{
          if(gesture.current||!enabled||e.metaKey||e.ctrlKey||e.altKey)return;
          if(e.key==='F2'||e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){open(e);return;}
          const step=e.key==='ArrowRight'||e.key==='ArrowUp'?1:e.key==='ArrowLeft'||e.key==='ArrowDown'?-1:0;
          if(!step&&e.key!=='Enter'&&e.key!==' ')return;
          e.preventDefault();e.stopPropagation();
          if(!step){if(!e.repeat)commit(dir,grip);return;}
          const next=dragGridAxis(axis,grip,span*step*(e.shiftKey ? .1 : .01));
          if(next)commit(dir,grip,next);
        }}/>;
    });
  }
  return <>
    {controls('x')}{controls('y')}
    {editor&&<GridAxisDialog {...editor} zh={zh} close={()=>edit(undefined)}
      stale={!enabled||names[editor.dir]!==editor.axis.name||
        JSON.stringify(views[editor.axis.name])!==JSON.stringify(editor.axis.view)}
      apply={(grip,view)=>commit(editor.dir,grip,view)}/>}
    {reading&&<output className="bi-axis-reading" data-grip={reading.grip}>{reading.dir.toUpperCase()} · {reading.value}</output>}
  </>;
}
