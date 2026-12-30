import assert from "node:assert/strict";
import test from "node:test";
import { startUsageActivity } from "../src/usage-activity.ts";

class Page extends EventTarget {
  time = 0;
  next = 0;
  tasks = new Map<number, { time: number; run: () => void }>();
  setTimeout(run: () => void, delay: number) {
    this.tasks.set(++this.next, { time: this.time + delay, run });
    return this.next;
  }
  clearTimeout(id: number) { this.tasks.delete(id); }
  advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      const entry = [...this.tasks].sort((a, b) => a[1].time - b[1].time)[0];
      if (!entry || entry[1].time > end) break;
      this.time = Math.max(this.time, entry[1].time);
      this.tasks.delete(entry[0]);
      entry[1].run();
    }
    this.time = end;
  }
  fire(type: string, trusted = true) {
    this.dispatchEvent(Object.defineProperty(new Event(type), "isTrusted", { value: trusted }));
  }
}

function fixture() {
  const page = new Page();
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible" as DocumentVisibilityState,
    focused: true,
    hasFocus() { return this.focused; },
  });
  const posts: { path: string; init: RequestInit }[] = [];
  let connected = true;
  const env = {
    page, doc, now: () => page.time, online: () => connected,
    request: (path: string, init: RequestInit = {}) => {
      posts.push({ path, init });
      return Promise.resolve(new Response(null, { status: 204 }));
    },
  };
  function visibility(visible: boolean) {
    doc.visibilityState = visible ? "visible" : "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
  }
  function focus(focused: boolean) {
    doc.focused = focused;
    page.fire(focused ? "focus" : "blur");
  }
  function online(value: boolean) {
    connected = value;
    page.fire(connected ? "online" : "offline");
  }
  const durations = () => posts.map(({init}) => JSON.parse(String(init.body)).active_ms);
  const start = () => startUsageActivity(true, "owner", false, env);
  return { page, env, posts, visibility, focus, online, durations, start };
}

test("only signed-in hosted workbench and library pages send aggregate time", () => {
  const { page, env, posts, durations } = fixture();
  const uid = "0123456789abcdef".repeat(2);
  startUsageActivity(false, uid, false, env);
  startUsageActivity(true, uid, true, env);
  startUsageActivity(true, "", false, env);
  startUsageActivity(true, "synthetic", false, env);
  page.fire("pointerdown");
  page.advance(20_000);
  assert.equal(page.tasks.size, 0);
  assert.deepEqual(durations(), []);
  const stop = startUsageActivity(true, uid, false, env);
  page.fire("pageshow");
  page.fire("focus");
  page.advance(20_000);
  assert.deepEqual(durations(), [0, 20_000]);
  for (const {path, init} of posts) {
    assert.equal(path, "/api/activity");
    assert.equal(init.method, "POST");
    assert.equal(init.keepalive, true);
    assert.deepEqual(init.headers, { "X-FlowForge": "1", "Content-Type": "application/json" });
    assert.match(String(init.body), /^\{"active_ms":(0|20000)\}$/);
  }
  stop();
});

test("focus, visibility and page cache transitions flush once and skip background time", () => {
  const { page, visibility, focus, durations, start } = fixture();
  visibility(false);
  focus(false);
  const stop = start();
  page.advance(80_000);
  visibility(true);
  assert.deepEqual(durations(), []);
  focus(true);
  page.advance(23_456);
  focus(false);
  visibility(false);
  page.fire("pagehide");
  page.advance(120_000);
  page.fire("pointerdown");
  visibility(true);
  focus(true);
  assert.deepEqual(durations(), [0, 20_000, 3_456]);
  page.fire("pageshow");
  page.advance(850);
  visibility(false);
  page.advance(3_000);
  visibility(true);
  page.advance(125);
  page.fire("pagehide");
  assert.deepEqual(durations(), [0, 20_000, 3_456, 0, 850, 0, 125]);
  stop();
});

test("idle cutoff follows the last trusted input, even between heartbeats", () => {
  const { page, durations, start } = fixture();
  const stop = start();
  page.advance(7_500);
  page.fire("keydown");
  page.advance(58_000);
  page.fire("pointermove", false);
  page.advance(90_000);
  assert.deepEqual(durations(), [0, 20_000, 20_000, 20_000, 7_500]);
  assert.equal(page.tasks.size, 0);
  page.fire("wheel", false);
  assert.equal(page.tasks.size, 0);
  page.fire("pointerdown");
  page.advance(20_000);
  assert.deepEqual(durations().slice(-2), [0, 20_000]);
  stop();
});

test("disconnects, delayed timers and sleeping through the next input never backfill gaps", () => {
  const { page, durations, start, online } = fixture();
  online(false);
  const stop = start();
  page.advance(90_000);
  assert.deepEqual(durations(), []);
  online(true);
  page.advance(5_000);
  online(false);
  page.advance(90_000);
  page.fire("wheel");
  online(true);
  page.time += 90_000;
  page.advance(0);
  assert.deepEqual(durations(), [0, 0]);
  page.fire("pointermove");
  page.time += 3_600_000;
  page.fire("touchstart");
  page.advance(20_000);
  assert.deepEqual(durations(), [0, 0, 0, 0, 20_000]);
  stop();
});

test("timeouts and account changes abort requests, disarm listeners and ignore late responses", async () => {
  const { page, env, start } = fixture();
  const pending: { signal: AbortSignal; resolve: (response: Response) => void }[] = [];
  env.request = (_, init) => new Promise(resolve => pending.push({signal: init!.signal!, resolve}));
  const stop = start();
  page.advance(9_000);
  assert.equal(pending[0].signal.aborted, true);
  pending[0].resolve(new Response(null, {status:401}));
  await Promise.resolve();
  page.advance(11_000);
  assert.equal(pending.length, 2);
  assert.equal(pending[1].signal.aborted, false);
  stop();
  assert.equal(pending[1].signal.aborted, true);
  page.fire("focus");
  page.fire("pointerdown");
  page.advance(50_000);
  assert.equal(pending.length, 2);
  assert.equal(page.tasks.size, 0);
});

test("a failed post is neither replayed nor fatal, and stale-account responses stop tracking", async () => {
  const { page, env, start } = fixture();
  const amounts: number[] = [];
  env.request = async (_, init) => {
    amounts.push(JSON.parse(String(init!.body)).active_ms);
    if (amounts.length === 1) throw Error("network");
    return new Response(null, { status:401 });
  };
  start();
  await Promise.resolve();
  page.advance(20_000);
  await Promise.resolve();
  page.fire("pointerdown");
  page.advance(80_000);
  assert.deepEqual(amounts, [0, 20_000]);
  assert.equal(page.tasks.size, 0);
});
