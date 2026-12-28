import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { useChannelAliases } from "./AliasContext";
import { applyAliases, maxCytometerBytes, planCytometer, readCytometerTemplate,
  type AliasIssue, type ChannelAliases, type CytometerTemplate } from "./channel-aliases";
import { useI18n } from "./i18n";
import type { Workspace } from "./types";
import "./styles/ChannelAliasesDialog.css";

export type CytometerRequest = {
  sample?: string;
  template?: CytometerTemplate;
  targets: string[];
};

export function CytometerPaste({request, workspace, close, commit}: {
  request: CytometerRequest;
  workspace: Workspace;
  close: () => void;
  commit: (state: ChannelAliases) => void;
}) {
  const aliases = useChannelAliases();
  const base = useRef({workspace, aliases});
  const { locale } = useI18n(), zh = locale === "zh-CN";
  const l = (en:string, cn:string) => zh ? cn : en;
  const dialog = useRef<HTMLDialogElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const [filename, setFilename] = useState("");
  const [template, select] = useState(request.template);
  const [error, fail] = useState("");
  const [reading, wait] = useState(false);
  const byId = useMemo(() => new Map(workspace.samples.map(s => [s.id, s.name])), [workspace]);
  const stale = base.current.workspace !== workspace || base.current.aliases !== aliases;
  const preview = useMemo(() => !stale && template ?
    planCytometer(workspace, aliases, template, request.targets) : undefined,
    [workspace, aliases, request, stale, template]);
  const changes = preview?.rows.filter(r => r.changed) ?? [];
  const issues: Record<AliasIssue,string> = {
    sample: l("Missing or duplicate sample","样本缺失或重复"),
    target: l("Duplicate target","目标重复"),
    missing: l("No matching channel","没有同名通道"),
    ambiguous: l("Ambiguous channel","通道名称重复"),
    ineligible: l("Read-only channel","只读通道"),
    invalid: l("Invalid alias","别名无效"),
    conflict: l("Name in use","名称重复"),
    stale: l("Sample changed. Paste again.","样本已变化，请重新粘贴。"),
  };
  const issue = preview?.errors[0];
  const problem = stale ? issues.stale : error || (issue &&
    [byId.get(issue.sampleId), issue.name, issues[issue.reason]].filter(Boolean).join(" · "));
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  async function load(file?: File) {
    if (!file || reading) return;
    wait(true);
    setFilename(file.name);
    fail("");
    select(undefined);
    try {
      if (file.size > maxCytometerBytes) throw Error();
      select(readCytometerTemplate(await file.text()));
    } catch {
      fail(l("Open a CytoGlint channel alias JSON file (≤1 MiB).","请选择 CytoGlint 通道别名 JSON 文件（≤1 MiB）。"));
    } finally {
      wait(false);
    }
  }
  function apply() {
    if (!preview || problem || !changes.length || reading) return;
    try {
      commit(applyAliases(workspace, aliases, preview));
      close();
    } catch (e) {
      fail(String(e).includes("1 MiB") ? l("Project settings exceed 1 MiB","项目设置超过 1 MiB") : issues.stale);
    }
  }
  return <dialog ref={dialog} className="ff-preferences channel-aliases" data-cytometer-preview=""
    aria-labelledby="cytometer-title" onKeyDown={e=>e.stopPropagation()} onCancel={close}>
    <header><SlidersHorizontal size={14}/>
      <strong id="cytometer-title">{request.template ? l("Paste cytometer settings","粘贴采集设置")
        : l("Import cytometer settings","导入采集设置")}</strong>
      <span>{request.sample && byId.get(request.sample)}</span>
      <button aria-label={l("Close","关闭")} onClick={close}><X size={14}/></button>
    </header>
    {!request.template && <nav>
      <input ref={chooser} type="file" accept=".json,application/json" hidden disabled={reading}
        onChange={e=>{void load(e.target.files?.[0]);e.target.value="";}}/>
      <button type="button" disabled={reading} onClick={()=>chooser.current?.click()}>
        {l("Choose JSON…","选择 JSON…")}
      </button>
      <span title={filename}>{filename || l("CytoGlint channel aliases","CytoGlint 通道别名")}</span>
    </nav>}
    <nav>{l("Loaded samples · aliases only · empty aliases restore original labels",
      "已载入样本仅替换别名，空别名恢复原标记")}</nav>
    {preview && <section className="alias-body"><article>
      <table data-alias-preview=""><thead><tr>
        <th>{l("Sample","样本")} · {request.targets.length}</th><th>{l("Channel","通道")}</th>
        <th>{l("Before","原名称")}</th><th>{l("After","新名称")}</th>
      </tr></thead><tbody>
        {preview.rows.map(r=><tr key={JSON.stringify([r.sampleId,r.index])}
          data-cytometer-target={r.sampleId} data-modified={r.changed}>
          <td>{byId.get(r.sampleId)} <small>{r.sampleId}</small></td><td>{r.name}</td>
          <td>{r.before||r.name}</td><td>{r.changed?<strong>{r.after||r.name}</strong>:r.after||r.name}</td>
        </tr>)}
      </tbody></table>
    </article></section>}
    <footer>
      {problem ? <span role="alert">{problem}</span> :
        <span role="status">{preview && (changes.length ? changes.length+l(" changes"," 项修改") : l("No changes","没有修改"))}</span>}
      <button className="secondary" onClick={close}>{l("Cancel","取消")}</button>
      <button data-cytometer-apply="" disabled={!changes.length || !!problem || reading} onClick={apply}>
        {l("Apply","应用")}</button>
    </footer>
  </dialog>;
}
