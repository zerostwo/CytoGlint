import {spaceFetch,spaceId,accountChannel as account} from "./space-context.ts";
import {startUsageActivity} from "./usage-activity.ts";
import React from 'react';
import {createRoot} from 'react-dom/client';
import App from './App';
import './styles/styles.css';
import './styles/library.css';
import './styles/gating.css';
import './styles/workstation.css';
import './styles/sheet.css';
import './styles/controls.css';
import './styles/studio.css';
import './styles/v8-tokens.css';
import './styles/v8-windows.css';
import './styles/v8-actions.css';
import './styles/v8-panels.css';
import './styles/v8-plot.css';
import './styles/v8-desktop.css';
import './styles/v8-settings.css';
import './styles/PlotStudio.css';
import './styles/BatchStudio.css';
import './styles/HeatStudio.css';
import './styles/v8-polish.css';
import './styles/v8-raw.css';
import './styles/v8-files.css';
import './styles/v8-interactions.css';
import './styles/v8-source.css';
import './styles/v8-package.css';
import './styles/ask-confirmation.css';
import { installConfirmationGuards } from './ask-confirmation';
installConfirmationGuards();
import {installSnapshot} from './NcfReview';
import type {Snapshot} from './ncf-data';
import {deviceMemory, ncfOpening, preferSingle} from "./ncf-opening";
import {hosted, serverListing} from './library';
import {readCatalogue, TransferError} from "./space-transfer";
import type {SpecimenRecord} from "./ncf-experiment";
import {getLocale} from './locale-store';
import {OpeningScreen} from './SampleTransfer';

// The service marker is fixed at startup. Rechecking it with html:has([name])
// makes even React's temporary input name changes invalidate the page styles.
document.documentElement.toggleAttribute("data-flow-service", hosted);
const root = createRoot(document.getElementById("root")!);
let stopActivity: (() => void) | undefined;
let accountChanged = false;
function showApp(view: React.ReactElement) {
  root.render(<React.StrictMode>{view}</React.StrictMode>);
  if (!accountChanged) {
    stopActivity ??= startUsageActivity(hosted, spaceId, !!document.querySelector('meta[name="flow-review"]'));
  }
}
async function boot() {
  const params = new URLSearchParams(location.search);
  if (hosted && params.has("ncf") && !window.__ncf) {
    const key = params.get("ncf")!,
      sd = params.get("sd") || "",
      sha = params.get("sha") || "";
    const zh = getLocale() === "zh-CN";
    const unavailable = zh
      ? "无法核验该 NCF 的原始分析。可返回实验库，选择原始事件。"
      : "This NCF analysis could not be verified. You can open raw events in the library.";
    const reading = new AbortController();
    root.render(
      <OpeningScreen status={zh ? "正在读取原始图、门与补偿…" : "Reading saved plots, gates and compensation…"}>
        <button type="button" onClick={() => reading.abort()}>{zh ? "取消载入" : "Cancel load"}</button>
      </OpeningScreen>,
    );
    try {
      const valid = /^[0-9a-f]{64}$/;
      if (
        !valid.test(key) ||
        !/^\d{1,19}$/.test(sd) ||
        (sha && !valid.test(sha))
      )
        throw Error();
      if (["ncf","sd","sha","revision","engine","scope"].some(key => params.getAll(key).length > 1)) throw Error("409");
      const scope = params.get("scope");
      const single = scope === "selected" || preferSingle();
      const url = "/api/ncf-analysis/" + key + (sha ? "?sha=" + sha : "");
      const {response:res, data:payload} = await readCatalogue<Snapshot | {specimens?:SpecimenRecord[];detail?:string}>(
        ()=>spaceFetch(url, {signal:reading.signal}), reading.signal,
        zh?"读取 NCF 信息时连接中断，请检查网络后重试。":"NCF transfer interrupted. Check your connection and retry.",
      );
      if (res.status === 422) {
        const stage = res.headers.get("X-Flow-NCF-Stage") ?? "";
        const reasons: Record<string,string> = {
          experiment: zh ? "实验图信息缺失或不支持" : "Missing or unsupported experiment graph",
          acquisitions: zh ? "采集类型或数量不支持" : "Unsupported record type or count",
          layout: zh ? "无法还原图布局" : "Unsupported plot layout",
          matrix: zh ? "补偿模型未通过核验" : "Unverified compensation model",
          gates: "detail" in payload && payload.detail === "quadrants"
            ? zh ? "暂不支持还原原文件中的象限门" : "Original NCF quadrant gates cannot be restored"
            : zh ? "未能核验原门" : "Unverified gates",
          version: zh ? "软件版本不支持" : "Unsupported software version",
          composite: zh ? "叠加或缩放图不支持" : "Unsupported overlay or zoom",
          plate: zh ? "孔板类型不支持" : "Unsupported plate",
        };
        // A saved revision must never silently turn into a new project.
        // Limit fallback to recognized projection failures. Every event stream
        // is still verified against the selected immutable digest on the server.
        if (sha && Object.hasOwn(reasons, stage) && !params.has("revision")) {
          const lib = await serverListing(reading.signal);
          const file = lib.files.find(f => f.id === key && f.digest === sha && f.cached);
          const tube = file?.samples.find(t => t.id === sd && !t.error);
          if (!file || !tube) throw Error("409");
          const specimens="specimens" in payload && Array.isArray(payload.specimens) ? payload.specimens : undefined;
          const {onDemand,canCombine} = ncfOpening(file.samples, deviceMemory(), single);
          const selectedOnly = onDemand && !(scope === "all" && canCombine);
          showApp(<App experimentSession={{file,tube,edits:lib.edits,reason:reasons[stage],specimens,selectedOnly}}/>);
          return;
        }
        if (params.has("revision")) throw Error("revision");
        throw Error(stage === "inventory" ? "409" : stage === "timeout" ? "timeout" : "422");
      }
      if (!("samples" in payload)) throw Error("422");
      const data = payload;
      if (
        !valid.test(data.sha) ||
        (sha && sha !== data.sha) ||
        !data.samples.some((t) => t.id === sd)
      )
        throw Error();
      const mode = params.get("engine");
      const compute =
        mode !== "browser" &&
        /^wasm-[0-9a-f]{12}$/.test(res.headers.get("X-Flow-Compute") ?? "");
      if (mode === "server" && !compute) throw Error("offline");
      const revision = params.get("revision") ?? undefined;
      if (
        revision !== undefined &&
        (!compute || !/^[0-9a-f]{32}$/.test(revision))
      )
        throw Error("offline");
      // Never stage a whole plate into a single WASM heap when only one
      // well fits. Saved revisions and explicit engines remain per-well.
      const opening = ncfOpening(data.samples, deviceMemory(), single);
      const onDemand = !revision && !mode && opening.onDemand && !(scope === "all" && opening.canCombine);
      if (!revision && !mode && !onDemand && data.samples.length>1) {
        const lib = await serverListing(reading.signal);
        const file = lib.files.find(f=>f.id===key && f.digest===data.sha && f.cached);
        const tube = file?.samples.find(t=>t.id===sd && !t.error);
        if (!file || !tube) throw Error("409");
        showApp(<App experimentSession={{file,tube,edits:lib.edits,review:data,server:compute}}/>);
        return;
      }
      installSnapshot({ ...data, library: { key, sd, compute, revision, onDemand, canCombine: opening.canCombine, allowBrowser: !mode && !revision } });
    } catch (error) {
      const code = (error as Error).message;
      const message =
        reading.signal.aborted ? (zh ? "载入已取消" : "Sample load cancelled") :
        error instanceof TransferError ? error.message :
        error instanceof TypeError ? (zh ? "NCF 读取中断，请重试。" : "NCF read interrupted. Please retry.") :
        code === "revision" ? (zh ? "无法核验此版本的原始分析。未加载其他数据。" : "The saved analysis could not be verified. No other data was loaded.") :
        code === "422" ? (zh ? "原始分析读取器未完成校验，请重试或从实验库选择原始事件。" : "The analysis reader could not finish verification. Retry or select raw events in the library.") :
        code === "timeout" ? (zh ? "读取原始分析超时，请重试。" : "Analysis reader timed out. Please retry.") :
        code === "offline"
          ? zh
            ? "当前服务器不支持远程计算。"
            : "Server analysis is unavailable."
          : code === "409"
            ? zh
              ? "文件已更新或需要重新准备，请从实验库重新打开。"
              : "The source changed or needs preparation. Reopen from the library."
            : code === "401"
              ? zh
                ? "请重新登录。"
                : "Please sign in again."
              : unavailable;
      root.render(<OpeningScreen status={message} retry={() => location.reload()}/>);
      return;
    }
  }
  showApp(<App />);
}
if(account){
  account.onmessage=event=>{
    if(event.data!==spaceId) {
      accountChanged = true;
      stopActivity?.();
      location.replace("/login");
    }
  };
  account.postMessage(spaceId);
}
void boot();
