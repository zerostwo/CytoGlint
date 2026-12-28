import {
  Activity, ClipboardList, FileStack, Folder, Grid2X2, ListChecks, TableProperties,
  Users, WandSparkles, ChartScatter, type LucideIcon,
} from "lucide-react";
import { ToolbarDropdown } from "./PlotShare";
import { qcChannelSet } from "./qc-channel-set";
import { qcDefaults, type QcOptions } from "./smart-preview";
import type { Sample, Workspace } from "./types";

type Command = {
  id:string; title:string; icon:LucideIcon; run:()=>void;
  shortcut?:string; disabled?:boolean; section?:boolean;
};
function Commands({label,kind,disabled,items}:{
  label:string; kind:string; disabled:boolean; items:()=>Command[];
}) {
  return <ToolbarDropdown label={label} disabled={disabled}
      triggerClass={"analysis-more "+kind+"-more"}
      menuClass="plot-share-menu analysis-actions">
    {close => items().map(({id, title, icon:Icon, run, shortcut, disabled, section}) =>
      <button type="button" key={id} role="menuitem" data-action={id}
        data-section-start={section || undefined} disabled={disabled}
        aria-keyshortcuts={shortcut} onClick={()=>{ close(); run(); }}>
        <Icon size={14}/><span>{title}</span>
        {shortcut && <kbd>{shortcut}</kbd>}
      </button>
    )}
  </ToolbarDropdown>;
}

export function QcActions({zh, disabled, sample, workspace, plate, fitted, batch, check, reports, instrument}:{
  zh:boolean; disabled:boolean; sample:Sample; workspace?:Workspace|null;
  plate:boolean; fitted:boolean; batch?: (ids:string[])=>void;
  check:(input?:QcOptions)=>void; reports:()=>void; instrument:()=>void;
}) {
  const l=(en:string,cn:string)=>zh?cn:en;
  return <Commands label={l("QC options","质控选项")} kind="qc" disabled={disabled} items={()=>{
    const defaults=qcDefaults(sample);
    const channels=qcChannelSet(sample,defaults.time,"").current;
    const loaded=workspace?.samples.map(s=>s.id)??[];
    const specimen=workspace?.experiment_hierarchy?.nodes.find(n=>n.kind==="specimen"&&n.sample_ids.includes(sample.id));
    const siblings=loaded.filter(id=>specimen?.sample_ids.includes(id));
    const items:Command[]=[
      {id:"sample",title:l("Current sample","当前样本"),icon:Activity,shortcut:"Alt+J",run:()=>check()},
      {id:"plot",title:l("Current plot channels","当前图通道"),icon:ChartScatter,
        disabled:fitted||!channels.length,run:()=>check({...defaults,channels})}
    ];
    if (batch) {
      if (!plate && siblings.length>1 && siblings.length<loaded.length)
        items.push({id:"specimen",title:l("Current specimen","当前标本")+" · "+siblings.length,
          icon:Folder,run:()=>batch(siblings)});
      items.push({id:"batch",title:plate?l("Select wells…","选择孔位…"):
        l("All loaded samples","已载入样本")+" · "+loaded.length,icon:plate?Grid2X2:Users,
        shortcut:"Alt+Shift+J",run:()=>batch(loaded)});
    }
    items.push({id:"reports",title:l("QC reports","质控报告"),icon:ClipboardList,section:true,run:reports});
    if (workspace) items.push({id:"instrument",title:l("Instrument QC reports","仪器质控报告"),icon:FileStack,run:instrument});
    return items;
  }}/>;
}

type CompAction = "auto-preview"|"auto-match"|"auto-compensation"|"compensation"|"smart-comp"|"bivariate";
export function CompensationActions({zh,disabled,saved,open,newPlan}:{
  zh:boolean;disabled:boolean;saved:boolean;open:(kind:CompAction)=>void;newPlan?:(()=>void);
}) {
  const l=(en:string,cn:string)=>zh?cn:en;
  return <Commands label={l("Compensation options","补偿选项")} kind="comp" disabled={disabled} items={()=>{
    const items:Command[]=[
      {id:"preview",title:saved?l("Saved controls","已保存对照"):l("Auto compensation","自动补偿"),
        icon:TableProperties,shortcut:"Alt+M",run:()=>open("auto-preview")},
      {id:"match",title:l("Match & preview","匹配并预览"),icon:ListChecks,shortcut:"Alt+Shift+M",
        disabled:saved,run:()=>open("auto-match")},
      {id:"setup",title:l("Edit controls…","设置对照…"),icon:ClipboardList,run:()=>open("auto-compensation")}
    ];
    if (newPlan) items.push({id:"new",title:l("New control specimen…","新建对照标本…"),icon:Folder,run:newPlan});
    return [...items,
      {id:"matrix",title:l("Matrix…","补偿矩阵…"),icon:TableProperties,section:true,run:()=>open("compensation")},
      {id:"bivariate",title:l("Bi-variate compensation…","双变量补偿…"),icon:Grid2X2,run:()=>open("bivariate")},
      {id:"adjust",title:l("Adjust coefficient","微调系数"),icon:WandSparkles,shortcut:"Alt+K",run:()=>open("smart-comp")}
    ];
  }}/>;
}
