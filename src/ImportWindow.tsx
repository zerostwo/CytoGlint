import { useId } from "react";
import { BrandMark } from "./WorkspaceSettings";
import { createRoot } from "react-dom/client";
import { Cloud, FileChartColumn } from "lucide-react";
import type { ImportStatus } from "./import-progress";
import styles from "./styles/ImportWindow.css?inline";

export function ImportProgress({ status, name, stop }: { status: ImportStatus; name?:string; stop?:{label:string;run:()=>void} }) {
  const {label, bytes, percent, detail} = status;
  const description = useId();
  return (
    <section data-import-stage={status.stage} className="import-progress">
      <strong role="status" aria-atomic="true">{label}</strong>
      {name && <bdi title={name}>{name}</bdi>}
      {bytes && <span className="import-bytes">
        {bytes}{percent !== undefined && <b>{percent}%</b>}
      </span>}
      {stop && <button type="button" onClick={stop.run}>{stop.label}</button>}
      <progress aria-label={label} aria-describedby={description} max={100} value={percent} />
      <span id={description} className="import-detail">{detail}</span>
    </section>
  );
}

// Keep the original user-gesture tab and opener isolation. Losing the tab
// cannot cancel the server job or turn a later success into a navigation.
export function importWindow(tab: Window, source: HTMLElement, name: string, provider: string, zh: boolean) {
  tab.opener = null;
  const doc = tab.document;
  doc.documentElement.lang = zh ? "zh-CN" : "en";
  const theme = source.closest<HTMLElement>("[data-theme]")?.dataset.theme;
  doc.documentElement.dataset.theme = theme ?? (window.matchMedia("(prefers-color-scheme:dark)").matches ? "dark" : "light");
  const colors = getComputedStyle(source);
  for (const token of ["--ff-paper","--ff-chrome","--ff-ink","--ff-muted","--ff-hair","--ff-blue","--ff-accent","--ff-head","--ff-desk","--ff-focus"]) {
    const value = colors.getPropertyValue(token);
    if (value) doc.documentElement.style.setProperty(token, value);
  }
  const viewport = doc.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width,initial-scale=1";
  const style = doc.createElement("style");
  style.textContent = styles;
  doc.head.append(viewport, style);
  const main = doc.createElement("main");
  doc.body.replaceChildren(main);
  const root = createRoot(main);
  const active = () => {
    try { return !tab.closed && tab.document === doc && main.isConnected; }
    catch { return false; } // User navigated to a different origin.
  };
  const render = (status?: ImportStatus, cancelled=false) => {
    if (!active()) return;
    const failed = cancelled ? (zh ? "已取消打开" : "Opening cancelled") : zh ? "未能打开文件" : "Could not open file";
    doc.title = (status?.label ?? failed) + " · CytoGlint";
    root.render(<>
      <header><BrandMark/>CytoGlint
        <span><Cloud size={16} aria-hidden="true"/>{provider}</span>
      </header>
      <div className="file">
        <FileChartColumn size={17} aria-hidden="true"/>
        <bdi title={name}>{name}</bdi>
      </div>
      {status ? <ImportProgress status={status}/> :
        <section data-import-stage="error">
          <div role="alert">
            <strong>{failed}</strong>
            {!cancelled && <p>{zh ? "请返回实验库查看错误和文件状态，再重试。" :
              "Return to the library to check the error and file status before retrying."}</p>}
          </div>
          <button type="button" onClick={()=>tab.close()}>{zh ? "关闭此页" : "Close tab"}</button>
        </section>}
    </>);
  };
  return {
    show: render,
    fail: (cancelled=false) => render(undefined,cancelled),
    open: (url: string) => { if (active()) tab.location.replace(url); },
  };
}
