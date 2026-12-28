import { emptyExperiment } from "./experiment-source";

const channel = "flowforge-new-experiment";
const timeout = 90_000;
export function copyTicket(hash: string) {
  return /^#new-experiment=([0-9a-f-]{36})$/.exec(hash)?.[1];
}

function matches(e: MessageEvent, other: Window, ticket: string) {
  return e.source === other && e.origin === window.location.origin &&
    e.data?.channel === channel && e.data?.ticket === ticket;
}

// Keep the JSON in memory. A one-use rendezvous in the fragment carries no
// sample data and never reaches the server. Acknowledge only after import.
export function launchCopy(text: string, signal: AbortSignal, zh: boolean) {
  const l = (en:string,cn:string) => zh ? cn : en;
  return new Promise<void>((resolve,reject) => {
    signal.throwIfAborted();
    if (!emptyExperiment(text)) throw Error(l("Invalid experiment.","实验数据无效。"));
    const ticket = crypto.randomUUID();
    const win = window.open(location.pathname + "#new-experiment=" + ticket, "_blank");
    if (!win) throw Error(l("Allow a new tab or download the JSON.","请允许打开新标签页，或下载 JSON。"));
    let sent = false;
    function receive(e: MessageEvent) {
      if (!win || !matches(e, win, ticket)) return;
      if (e.data.stage === "ready" && !sent) {
        sent = true;
        win.postMessage({channel,ticket,stage:"project",text},window.location.origin);
      } else if (sent && e.data.stage === "opened") finish(true);
      else if (e.data.stage === "error") finish(false);
    }
    function stop() { finish(false); }
    function finish(done:boolean) {
      clearTimeout(expiry);
      clearInterval(check);
      window.removeEventListener("message",receive);
      signal.removeEventListener("abort",stop);
      if (done) resolve();
      else reject(Error(l("Could not confirm the new tab. Check it or download JSON.",
        "未确认新标签页已打开，请查看该页或下载 JSON。")));
    }
    const expiry = setTimeout(stop,timeout);
    const check = setInterval(()=>{if(win.closed)stop()},600);
    window.addEventListener("message",receive);
    signal.addEventListener("abort",stop,{once:true});
  });
}

export function receiveCopy(ticket:string, load:(text:string)=>Promise<void>, zh:boolean) {
  const owner: Window | null = window.opener;
  const failed = zh ? "新实验传送已失效，请从来源重新创建。" : "Transfer expired. Create the experiment again from its source.";
  history.replaceState(null,"",location.pathname);
  return new Promise<void>((resolve,reject)=>{
    if (!owner || owner.closed) throw Error(failed);
    const reply = (stage:string) => owner.postMessage({channel,ticket,stage},location.origin);
    function cleanup() {
      window.removeEventListener("message",receive);
      clearTimeout(expiry);
      window.opener = null;
    }
    async function receive(e:MessageEvent) {
      if (!owner || !matches(e,owner,ticket) || e.data.stage!=="project") return;
      cleanup();
      try {
        if(!emptyExperiment(e.data.text))throw Error(failed);
        await load(e.data.text);
      } catch(error) {
        reply("error"); reject(error); return;
      }
      reply("opened"); resolve();
    }
    const expiry=setTimeout(()=>{cleanup(); reject(Error(failed));},timeout);
    window.addEventListener("message",receive);
    reply("ready");
  });
}
