import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {downloadOriginal} from "./bridge";
import { fileDigest, inspectPack, previousRevision, recoverIndex, sourceSlices, verifyOriginal, type Original, type RevisionIndex } from "./project-pack";
import "./styles/ProjectPackage.css";

export type PackageSource = {files?: Map<string,Blob>;file?: Blob; sequence?: number; originals: Original[]};
export type PackageRequest = {kind:"save"; source:PackageSource} | {kind:"open"; file:File};
type Props = {
  request: PackageRequest; zh: boolean; busy: boolean; error: string;
  clearError: () => void; close: () => void; save: (retain:boolean, embed:boolean) => void; open: (rev:RevisionIndex) => void;
};

export function ProjectPackage({request, zh, busy, error, clearError, close, save, open}: Props) {
  const label = (en:string, cn:string) => zh ? cn : en;
  const dialog = useRef<HTMLDialogElement>(null);
  const [rev, setRev] = useState<RevisionIndex>();
  const [embed, setEmbed] = useState(false);
  const [retain, setRetain] = useState(false);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState("");
  const [match, setMatch] = useState("");
  const file = request.kind === "open" ? request.file : undefined;
  const originals = request.kind === "save" ? request.source.originals : rev?.index.originals;
  const title = file ? label("Open package", "打开项目包") : label("Save package", "保存项目包");
  const disabled = busy || pending;
  const archived = useMemo(() => file && rev ? sourceSlices(file,rev) : undefined, [file,rev]);
  const stored = request.kind === "save" ? (embed ? request.source.files : undefined) : archived;
  const positions = new Map(Array.from(stored?.keys() ?? [], (sha,i)=>[sha,i+1]));
  const available = request.kind==="save" ? request.source.files?.size ?? 0 : 0;
  const unique = new Set(originals?.filter(o=>o.kind==="FCS").map(o=>o.sha256)).size;
  const problem = issue || error;
  const explain = !file
    ? label("Could not create a verified package. Keep the original and save a separate JSON copy.",
      "项目包未能通过保存校验。请保留原文件，另存一份 JSON。")
    : /Unsupported|Incompatible|不支持/i.test(problem)
      ? label("Unsupported package or project version. Keep the file and reopen it in a compatible version.",
        "项目版本或视图不兼容。请保留原文件，使用支持该版本的软件打开。")
      : /No earlier CytoGlint revision/.test(problem)
        ? label("No earlier index found. Keep the file and try a separate backup.",
          "未找到可恢复的历史索引。请保留原文件，尝试单独的备份。")
        : label("Could not verify the package. It may be incomplete or damaged. Keep the file and try a previous version or a separate backup.",
          "项目包校验失败，文件可能不完整或已损坏。请保留原文件，尝试上一版或其他备份。");
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    inspectPack(file).then(result => { if (!cancelled) setRev(result); },
      e => { if (!cancelled) setIssue(String(e)); });
    return () => { cancelled = true; };
  }, [file]);
  useLayoutEffect(()=>{
    if (problem) dialog.current?.querySelector<HTMLElement>('[role="alert"]')?.scrollIntoView({block:"nearest"});
  },[problem]);
  async function inspect(job: () => Promise<void>) {
    clearError(); setIssue(""); setMatch(""); setPending(true);
    try { await job(); } catch(e) { setIssue(String(e)); } finally { setPending(false); }
  }
  const verify = (input:File) => inspect(async () => {
    const digest = await fileDigest(input);
    const found = originals?.flatMap((o,i) => o.sha256 === digest && (o.bytes === undefined || o.bytes === input.size) ? ["#"+(i+1)] : []) ?? [];
    setMatch(found.length ? label("SHA-256 matches", "SHA-256 匹配") + " · " +
      found.join(", ") : label("No matching SHA-256", "SHA-256 不匹配"));
  });
  return createPortal(<dialog ref={dialog} className="ff-package" aria-label={title}
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault(); if(!disabled) close();}}>
    <header>{title} · .ffpack</header>
    <section>
      {file && <>
        <strong dir="auto">{file.name}</strong>
        {rev && <>
          <div className="ff-package-version">
            <b>v{rev.index.sequence}</b>
            {new Date(rev.index.time).toLocaleString(zh?"zh-CN":"en-US")}
            {rev.end < file.size && <span>{label("Earlier version","历史版本")}</span>}
          </div>
          <div>
            <button className="button compact" disabled={disabled || !rev.index.previous}
              onClick={()=>void inspect(async()=>setRev(await previousRevision(file, rev)))}>
              {label("Previous", "上一版")}</button>{" "}
            <button className="button compact" disabled={disabled || rev.end===file.size}
              onClick={()=>void inspect(async()=>setRev(await inspectPack(file)))}>
              {label("Latest","最新版")}</button>
          </div>
        </>}
        {!rev && issue && <button className="button compact" disabled={disabled}
          onClick={()=>void inspect(async()=>setRev(await recoverIndex(file)))}>
          {label("Find earlier intact index", "查找之前的完整索引")}</button>}
      </>}
      {request.kind === "save" && <>
        <p>{label("New unencrypted download. Includes all events still in the project, its saved metadata, analysis settings and available fingerprints. This does not anonymize data.",
          "下载为新的未加密文件，含项目内仍保留的全部事件、元数据、分析设置和已有指纹。不会自动脱敏。")}</p>
        {available>0 && <label><input type="checkbox" data-pack-sources checked={embed}
          disabled={disabled} onChange={e=>setEmbed(e.currentTarget.checked)}/>
          {label("Include available original FCS bytes", "封存可用的 FCS 原始字节")} ({available}/{unique})
          <small>{label(" Original files include all input events and metadata, including any removed from this project.",
            " 附上原文件全部事件和元数据，包括从当前项目删去的部分。")}</small></label>}
        {request.source.file && <label><input type="checkbox" data-pack-history checked={retain} disabled={disabled}
          onChange={e=>setRetain(e.currentTarget.checked)}/>
          {label("Include history through", "保留历史至")} v{request.source.sequence}
          {" · "}{label("Keeps previous files and deleted data even with embedding off. Each version is checked when opened.",
            "即使不勾选封存，历史仍保留旧文件及已删内容。各版打开时单独校验。")}</label>}
      </>}
      {!!originals?.length ? <details className="ff-source-list" open key={rev?.hash}>
        <summary>{label("Source references","原件引用")} · {originals.length}
          {" · "}{file ? label("Embedded","已封存") : label("To include","将封存")} {positions.size}</summary>
        <small>{label("Scroll to see all SHA-256 values. Shared file numbers indicate identical bytes.",
          "可滚动核对全部 SHA-256。相同原件编号共用一份字节。")}</small>
        <ul tabIndex={0} aria-label={label("Source fingerprints","原件指纹")}>
          {originals.map((o,i)=>{
            const bytes = o.kind==="FCS" ? stored?.get(o.sha256) : undefined;
            const status = bytes ? (file ? label("Embedded","已封存") : label("To include","将封存")) +
              " · "+label("File ","原件 ")+positions.get(o.sha256) : label("Fingerprint only","仅指纹");
            return <li key={i} data-reference={i+1}>
              <div><strong>#{i+1} · {o.kind==="library" ? label("Library","实验库") : o.kind}</strong>
                {o.owner && <bdi> · {o.owner}</bdi>}{o.sample && <bdi> · {o.sample}</bdi>}</div>
              <div>{status}{(o.bytes ?? bytes?.size) !== undefined && " · "+(o.bytes ?? bytes?.size)+" B"}</div>
              <code dir="ltr" tabIndex={0}>{o.sha256}</code>
              {file && bytes && <button type="button" className="button compact"
                disabled={disabled} data-source={o.sha256}
                onClick={()=>void inspect(async()=>downloadOriginal(await verifyOriginal(bytes,o.sha256),o.sha256))}>
                {label("Verify and retrieve FCS","校验并取回 FCS")} · #{i+1}
              </button>}
            </li>;
          })}
        </ul>
        <label className="button compact ff-source-picker">{label("Check local original…","选择本地原件核对…")}
          <input type="file" aria-label={label("Check local original by SHA-256","选择本地原件核对 SHA-256")}
            disabled={disabled} onChange={e=>{
              const f=e.target.files?.[0];e.target.value="";if(f)void verify(f);
            }}/></label>
        <output>{match}</output>
      </details> : (rev || !file) && <small>{label("No source fingerprints available.", "无可用原件指纹。")}</small>}
      <small>{label("Keep the originals. A fingerprint alone cannot recover a file. Analysis uses 32-bit floats. Only embedded FCS files retain the original bytes. No NCF writing, encryption, audit trail or compliance transfer.",
        "请保留原件，指纹不能还原文件。分析按 32 位浮点保存，只有封存的 FCS 保留原始字节。不写回 NCF，不继承加密、审计链或合规状态。")}</small>
      {problem && <>
        <div role="alert">{explain} {label("The current workspace and file have not been replaced.",
          "当前工作区和原文件均未被替换。")}</div>
        <details className="ff-package-diagnostic">
          <summary>{label("Diagnostic details","诊断详情")}</summary>
          <code dir="auto">{problem}</code>
        </details>
      </>}
    </section>
    {request.kind==="save" && <div data-pack-scope aria-live="polite" aria-atomic="true">
      <strong>{label("Current project · not limited to a gate or filter", "当前项目 · 不限于门内或筛选结果")}</strong>
      <div data-warn={embed || undefined}>{embed
        ? label("Full FCS files: ","完整 FCS × ")+positions.size+
          label(" · may include deleted events and metadata", "，可能含已删事件和元数据")
        : label("No originals attached to this revision", "本版不附原件")}</div>
      <div data-warn={retain || undefined}>{retain
        ? label("History through v","历史至 v")+request.source.sequence+
          label(" · may include previous originals and deleted data", "，可能含旧版原件和已删内容")
        : label("No history", "无历史")}</div>
    </div>}
    <footer>
      {disabled && <span role="status">{label("Checking…", "正在校验…")}</span>}
      <button className="button" disabled={disabled} onClick={close}>{label("Cancel","取消")}</button>
      <button className="button primary" disabled={disabled || (!!file && !rev)}
        onClick={()=>file ? rev && open(rev) : save(retain,embed)}>
        {file ? label("Verify and open", "校验并打开") : label("Verify and download", "校验并下载")}
      </button>
    </footer>
  </dialog>, document.body);
}
