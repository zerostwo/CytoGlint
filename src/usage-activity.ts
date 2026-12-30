import { spaceFetch } from "./space-context.ts";

const INTERVAL = 20_000;
const IDLE = 60_000;
const MAX_SEGMENT = 30_000;

type ActivityEnvironment = {
  page: EventTarget & {
    setTimeout(task: () => void, delay: number): number;
    clearTimeout(id: number): void;
  };
  doc: EventTarget & Pick<Document, "visibilityState" | "hasFocus">;
  online: () => boolean;
  now: () => number;
  request: typeof spaceFetch;
};

// One per signed-in page, independent of React renders and workspace changes.
// The server merges simultaneous tabs and determines session boundaries.
export function startUsageActivity(hosted: boolean, space: string, review: boolean, env?: ActivityEnvironment) {
  // The host issues "owner" or a 16-byte hex member ID. Standalone pages,
  // reviews and mock spaces (e.g. synthetic browser fixtures) never report.
  if (!hosted || review || !/^(owner|[0-9a-f]{32})$/.test(space)) return () => {};
  const { page, doc, now, online, request } = env ?? {
    page: window, doc: document, now: Date.now, online: () => navigator.onLine, request: spaceFetch,
  };
  const events = new AbortController();
  const { signal } = events;
  const pending = new Map<AbortController, number>();
  let hidden = false;
  let timer: number | undefined;
  let since: number | undefined;
  let expires = 0;

  function stop() {
    events.abort();
    pause(false);
    for (const [task, timeout] of pending) {
      page.clearTimeout(timeout);
      task.abort();
    }
    pending.clear();
  }

  async function report(active_ms: number) {
    const task = new AbortController();
    const timeout = page.setTimeout(() => {
      pending.delete(task);
      task.abort();
    }, 8_000);
    pending.set(task, timeout);
    try {
      const response = await request("/api/activity", {
        method: "POST",
        headers: { "X-FlowForge": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ active_ms }),
        keepalive: true,
        signal: task.signal,
      });
      if (!task.signal.aborted && [401, 403, 412].includes(response.status)) stop();
    } catch {
      // Best effort. Never retry elapsed time under a later session.
    } finally {
      page.clearTimeout(timeout);
      pending.delete(task);
    }
  }

  function foreground() {
    return !signal.aborted && !hidden && online() && doc.visibilityState === "visible" && doc.hasFocus();
  }

  // Wall time also advances when the machine sleeps. Discard delayed ticks
  // and clock jumps instead of crediting a capped chunk after a long gap.
  function continuous(time: number) {
    return since !== undefined && time >= since && time - since <= MAX_SEGMENT;
  }
  function flush(time: number) {
    if (since === undefined || !continuous(time)) return;
    const elapsed = Math.floor(Math.min(time, expires) - since);
    if (elapsed > 0) void report(elapsed);
  }
  function pause(send: boolean) {
    if (timer !== undefined) page.clearTimeout(timer);
    timer = undefined;
    if (send && online()) flush(now());
    since = undefined;
  }
  function tick() {
    const time = now();
    if (!foreground() || !continuous(time)) return pause(false);
    flush(time);
    if (time >= expires) return pause(false);
    since = time;
    timer = page.setTimeout(tick, Math.min(INTERVAL, expires - time));
  }
  function resume() {
    if (!foreground()) return;
    const time = now();
    if (continuous(time) && time < expires) return;
    pause(true);
    since = time;
    expires = time + IDLE;
    timer = page.setTimeout(tick, INTERVAL);
    void report(0);
  }
  function input(event: Event) {
    // Only the presence of user interaction matters. Do not inspect its
    // target, key, value, coordinates or any experiment content.
    if (!event.isTrusted || !foreground()) return;
    const time = now();
    if (!continuous(time) || time >= expires) resume();
    else expires = time + IDLE;
  }
  const leave = () => pause(true);
  page.addEventListener("blur", leave, { signal });
  page.addEventListener("focus", resume, { signal });
  page.addEventListener("offline", () => pause(false), { signal });
  page.addEventListener("online", resume, { signal });
  page.addEventListener("pagehide", () => { hidden = true; leave(); }, { signal });
  page.addEventListener("pageshow", () => { hidden = false; resume(); }, { signal });
  doc.addEventListener("visibilitychange", () => doc.visibilityState === "visible" ? resume() : leave(), { signal });
  for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"]) {
    page.addEventListener(type, input, { capture: true, passive: true, signal });
  }
  resume();
  return stop;
}
