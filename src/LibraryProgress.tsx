import { History, Trash2 } from "lucide-react";
import { useState } from "react";
import { askConfirmation } from "./ask-confirmation";
import { discardProgress } from "./analysis-progress";
import { getLocale } from "./locale-store";
import type { Progress } from "./library";
import "./styles/LibraryProgress.css";

type Props = {
  busy: boolean;
  resume: (item: Progress) => void;
};

function summary(item: Progress) {
  const locale = getLocale(), zh = locale === "zh-CN";
  const date = new Date(item.stamp * 1000);
  const short = date.toLocaleString(locale, {
    month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false,
  });
  const gates = zh ? item.gates+" 个门" : item.gates+(item.gates===1 ? " gate" : " gates");
  const counts = zh ? `${item.samples} 个样本 · ${item.plots} 张图` :
    `${item.samples} ${item.samples===1 ? "sample" : "samples"} · ${item.plots} ${item.plots===1 ? "plot" : "plots"}`;
  const local = item.local && (zh ? "本机" : "This device");
  const title = [
    item.name, date.toLocaleString(locale,{hour12:false}), local, item.active, counts, gates,
  ].filter(Boolean).join(" · ");
  return { title, short, gates, local, counts };
}

export function ResumeProgress({ item, busy, resume }: Props & {item: Progress}) {
  const { title, short, gates } = summary(item);
  const action = getLocale() === "zh-CN" ? "继续分析" : "Resume";
  return <button type="button" className="resume-progress" disabled={busy}
    title={action+" · "+title} aria-label={action+" · "+title} onClick={()=>resume(item)}>
    <History size={14}/><b>{action}</b><span>{short} · {gates}</span>
  </button>;
}

export function Autosaves({ items, busy, resume, refresh, fail }: Props & {
  items: Progress[];
  refresh: () => Promise<void>;
  fail: (message: string) => void;
}) {
  const zh = getLocale() === "zh-CN";
  const [deleting, setDeleting] = useState(false);
  const action = zh ? "删除自动保存" : "Delete autosave";
  const remove = async (item: Progress, title: string, owner: HTMLButtonElement) => {
    if (busy || deleting || !await askConfirmation(
      (zh ? "仅删除此自动保存，保留源文件和手动保存的版本。" :
        "Delete this autosave? Source files and manually saved versions will be kept.") + "\n" + title,
      { title: action, action, zh, danger:true, owner },
    )) return;
    if (!owner.isConnected || owner.disabled) return;
    setDeleting(true);
    fail("");
    try {
      await discardProgress(item);
      await refresh();
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    } finally {
      setDeleting(false);
    }
  };
  if (!items.length) return null;
  return <>
    <div className="ff-strip"><h2>{zh ? "自动保存" : "Autosaves"} <span>{items.length}</span></h2></div>
    {items.map(item => {
      const { title, counts, local } = summary(item);
      return <div className="autosave-row" key={[item.local,item.key,item.id,item.sha].join("/")}>
        <strong title={title}>{item.name}</strong>
        {local && <small>{local}</small>}
        <span title={title}>{[item.active,counts].filter(Boolean).join(" · ")}</span>
        <ResumeProgress item={item} busy={busy || deleting} resume={resume}/>
        <button type="button" disabled={busy || deleting} className="delete-autosave" title={action}
          aria-label={action+" · "+title} onClick={e=>void remove(item,title,e.currentTarget)}><Trash2 size={14}/></button>
      </div>;
    })}
  </>;
}
