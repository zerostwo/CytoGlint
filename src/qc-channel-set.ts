import type { Channel, Sample } from "./types";

export function qcChannelSet(sample:Pick<Sample,"source_original_channels"|"original_channels"|"channels"|"plots"|"active_plot_id">,
  time:number|null, query:string) {
  const raw=sample.source_original_channels??sample.original_channels;
  const all=raw.flatMap((_,i)=>i===time?[]:[i]);
  const norm=(s:string)=>s.trim().normalize('NFKC').toUpperCase();
  const needle=norm(query);
  const visible=needle?all.filter(i=>[raw[i].name,raw[i].label].some(key=>norm(key).includes(needle))):all;
  const pulse=(kind:string)=>all.filter(i=>norm(raw[i].name).endsWith("-"+kind));
  const plot=sample.plots.find(p=>p.id===sample.active_plot_id);
  // A compensated/derived axis can have no corresponding original signal.
  // Resolve the entire pair to unambiguous, non-time raw channels or omit it.
  const current:number[]=[];
  if (plot && plot.kind!=="spectrum") {
    const {x,y}=plot.settings;
    for (const i of new Set(plot.kind==="histogram"?[x]:[x,y])) {
      const axis:Channel|undefined=sample.channels[i];
      const matches=axis?.name?raw.flatMap((c,j)=>norm(c.name)===norm(axis.name)?[j]:[]):[];
      if(matches.length!==1 || matches[0]===time || current.includes(matches[0])){
        current.length=0;
        break;
      }
      current.push(matches[0]);
    }
  }
  return {all,visible,current:current.sort((a,b)=>a-b),area:pulse("A"),height:pulse("H"),width:pulse("W")};
}
