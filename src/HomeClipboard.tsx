import {createContext, useContext, type MouseEvent, type RefObject} from "react";
import {createPortal} from "react-dom";
import {ClipboardCopy,ClipboardPaste, CopyPlus} from "lucide-react";
import "./styles/HomeClipboard.css";

type Item={label:string;hint?:string;invoke?:(event:MouseEvent<HTMLButtonElement>)=>void};
export type Commands={copy:Item;paste:Item;duplicate?:Item};
export type MenuTarget={node:HTMLDivElement;finish:()=>void};
type Host={menu?:MenuTarget|null;slot:HTMLDivElement|null;target:"tree"|Element|null;blocked:boolean};
export const ClipboardHost=createContext<Host>({slot:null,target:null,blocked:true});

export function ClipboardButtons({commands,blocked=false}:{commands:Commands;blocked?:boolean}) {
  return <>{(["copy","paste","duplicate"] as const).map(key=>{
    const item=commands[key];
    if(!item)return null;
    const Icon=key==="copy"?ClipboardCopy:key==="paste"?ClipboardPaste:CopyPlus;
    return <button type="button" key={key} className="button compact" data-home-action={key}
      aria-label={item.label} disabled={blocked||!item.invoke} title={item.hint??item.label}
      onClick={item.invoke}><Icon size={15}/></button>;
  })}</>;
}

// Render the selected table or tree commands into Home. They keep the same
// closures, enablement checks and selection state as their source panel.
export function SelectionButtons({commands,grid}:{commands:Commands;grid?:RefObject<HTMLDivElement|null>}) {
  const {slot,menu,target,blocked}=useContext(ClipboardHost);
  const owns=grid ? target && target!=="tree" && grid.current===target : target==="tree";
  if(!owns)return null;
  const context=grid?"cells":"tree";
  return <>
    {slot&&createPortal(<div className="home-context" data-context={context}>
      <ClipboardButtons commands={commands} blocked={blocked}/>
    </div>,slot)}
    {menu&&createPortal((["copy","paste","duplicate"] as const).map(key=>{
      const item=commands[key];
      if(!item)return null;
      return <button key={key} type="button" role="menuitem" data-context={context}
        title={item.hint} disabled={blocked||!item.invoke}
        onClick={e=>{menu.finish();item.invoke?.(e)}}>
        <span/><span>{item.label}</span><kbd>{item.invoke&&({copy:"Ctrl C",paste:"Ctrl V",duplicate:"Ctrl D"})[key]}</kbd>
      </button>
    }),menu.node)}
  </>;
}
