import {occupiedCells,stackedOpacity} from './event-grid';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {previewBiVariateDraft} from './bridge';
import {resolvedBiVariateAxes,type BiVariatePreview,type BiVariatePreviewRequest} from './bivariate-compensation';
import type {PlotData} from './types';
import {defaultFormat,type PlotFormat} from './plot-format';
import {thumbnailFrame} from './plot-frame';
import {paintLayer} from './plot-paint';

// Only request raw signal after the active preview has fixed its axis transforms. A stale
// secondary result must never follow a change of sample, gate, event window or page.
export function useUncompensated(request:BiVariatePreviewRequest|null,current:BiVariatePreview|null,names:Record<number,string>) {
  const [response,setResponse]=useState<{key:string,data?:BiVariatePreview,error?:string}>();
  const key=request&&current?JSON.stringify(request):'';
  useEffect(()=>{
    if(!key||!request||!current)return;
    let active=true;
    const input:BiVariatePreviewRequest={...request,mode:'blank',plot_type:'scatter'};
    const timer=setTimeout(()=>{
      previewBiVariateDraft(input).then(data=>{
        if(!active)return;
        resolvedBiVariateAxes(input,data,names);
        if(data.sample_total!==current.sample_total||data.preview_events!==current.preview_events||data.population_total!==current.population_total)
          throw Error('Bivariate preview did not return the requested plot viewports');
        setResponse({key,data});
      }).catch(cause=>{if(active)setResponse({key,error:cause instanceof Error?cause.message:String(cause)});});
    },90);
    return ()=>{active=false;clearTimeout(timer);};
  },[key,current]);
  return key&&response?.key===key?response:null;
}

// Choose the higher automatically calculated histogram count axis for both series. X is
// always the working viewport. This display-only change never affects the persisted range.
export function overlayDomain(base:PlotData|null,raw?:PlotData):PlotData|null {
  if(!base?.histogram||!raw?.histogram||base.bounds[3]>=raw.bounds[3])return base;
  return {...base,bounds:[base.bounds[0],base.bounds[1],raw.bounds[2],raw.bounds[3]],
    axis_ticks:raw.axis_ticks,compact_axis_ticks:raw.compact_axis_ticks};
}

export function BiVariateOverlay({data,raw,format=defaultFormat}:{data:PlotData;raw:PlotData;format?:PlotFormat}){
  const layer=useRef<HTMLCanvasElement>(null);
  useLayoutEffect(()=>{
    const node=layer.current!;
    const obs=new ResizeObserver(([entry])=>{
      // Match the disabled, non-interactive thumbnail layout of Plot, including its 200 px
      // minimum drawing surface. Both datasets are already transformed by the engine.
      const w=Math.max(200,entry.contentRect.width),h=Math.max(200,entry.contentRect.height);
      const {pad}=thumbnailFrame({width:w,height:h},format);
      const {left,top}=pad, width=w-left-pad.right, height=h-top-pad.bottom;
      const [xmin,xmax,ymin,ymax]=data.bounds;
      paintLayer(node,{width:w,height:h},ctx=>{
        if(!(xmax>xmin&&ymax>ymin&&height>0&&width>0))return;
        ctx.beginPath();ctx.rect(left,top,width,height);ctx.clip();
        const x=(n:number)=>left+(n-xmin)/(xmax-xmin)*width;
        const y=(n:number)=>top+(ymax-n)/(ymax-ymin)*height;
        if(raw.histogram){
          ctx.beginPath();
          for(const {x0,x1,count} of raw.histogram.bins){
            ctx.lineTo(x(x0),y(count));ctx.lineTo(x(x1),y(count));
          }
          ctx.lineWidth=1.5;ctx.strokeStyle='#c65114';ctx.stroke();
        }else{
          ctx.fillStyle='#cf5916';
          for(const [a,b,,multiplicity] of raw.event_grid ? occupiedCells(raw.event_grid,raw.bounds) : raw.points) {
            ctx.globalAlpha=stackedOpacity(.4,multiplicity??1);
            ctx.fillRect(x(a)-.6,y(b)-.6,1.2,1.2);
          }
        }
      });
    });
    obs.observe(node);
    return ()=>obs.disconnect();
  },[data,raw,format]);
  return <canvas className="bi-raw-layer" aria-hidden ref={layer}/>;
}
