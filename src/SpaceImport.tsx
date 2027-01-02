import { useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { ImportProgress } from "./ImportWindow";
import { importStatus, type ImportStatus } from "./import-progress";

// One owner per tab. Moving between Files, Versions and the workbench must
// neither detach the cancel button nor interrupt a server commit.
type State =
  | { name: string; status: ImportStatus; controller: AbortController }
  | { message: string; failed: boolean; opening: boolean }
  | undefined;
let current: State;
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
function update(next: State) {
  current = next;
  for (const notify of listeners) notify();
}
const reading = () => !!current && "controller" in current;
export function useImporting() {
  return useSyncExternalStore(subscribe, reading, () => false);
}
export type ImportJob = {
  start: (name: string, stage: ImportStatus) => void;
  show: (status: ImportStatus) => void;
  signal: AbortSignal;
};
export async function runSpaceImport(zh: boolean, run: (job: ImportJob) => Promise<void>) {
  if (reading()) return;
  const warn = (e: BeforeUnloadEvent) => {
    e.preventDefault();
    e.returnValue = true;
  };
  const controller = new AbortController();
  window.addEventListener("beforeunload", warn);
  let result: State = undefined;
  let opening = false;
  try {
    await run({
      signal: controller.signal,
      start: (name, status) => {
        opening = status.stage === "reuse";
        update({ name, status, controller });
      },
      show: (status) => {
        if (current && "controller" in current && current.controller === controller)
          update({ ...current, status });
      },
    });
  } catch (e) {
    const cancelled = e instanceof DOMException && e.name === "AbortError";
    const cancelMessage = opening
      ? zh ? "已取消打开。" : "Opening cancelled."
      : zh ? "已取消导入。" : "Import cancelled.";
    result = {
      failed: !cancelled,
      opening,
      message: cancelled ? cancelMessage : e instanceof Error ? e.message : String(e),
    };
  } finally {
    window.removeEventListener("beforeunload", warn);
    update(result);
    window.dispatchEvent(new Event("cytoglint-space"));
  }
}

export function SpaceImport({ zh, open }: { zh: boolean; open?: () => void }) {
  const state = useSyncExternalStore(
    subscribe,
    () => current,
    () => undefined,
  );
  if (!state) return null;
  if (open) {
    const label =
      "message" in state
        ? state.message
        : [state.status.label, state.name, state.status.bytes].filter(Boolean).join(" · ");
    let summary: string;
    if (!("message" in state)) {
      const { percent, label } = state.status;
      summary = percent !== undefined ? percent + "%" : label;
    } else if (!state.failed) {
      summary = zh ? "已取消" : "Cancelled";
    } else if (state.opening) {
      summary = zh ? "未能打开" : "Could not open";
    } else {
      summary = zh ? "导入失败" : "Import failed";
    }
    return (
      <button type="button" className="space-import-link" title={label} onClick={open}>
        {zh ? "文件" : "Files"} · {summary}
      </button>
    );
  }
  if ("message" in state)
    return (
      <p role={state.failed ? "alert" : "status"} className="ff-info space-import-message">
        <span>{state.message}</span>
        <button
          type="button"
          aria-label={zh ? "关闭" : "Dismiss"}
          onClick={() => update(undefined)}
        >
          <X size={13} />
        </button>
      </p>
    );
  const { status, name, controller } = state;
  return (
    <ImportProgress
      status={status}
      name={name}
      stop={
        !controller.signal.aborted && ["uploading", "connecting", "reuse", "copying"].includes(status.stage)
          ? {
              label: zh ? "取消" : "Cancel",
              run: () => {
                if (
                  !current ||
                  !("controller" in current) ||
                  controller !== current.controller ||
                  !["uploading", "connecting", "reuse", "copying"].includes(current.status.stage)
                )
                  return;
                controller.abort();
                update({ ...current, status: importStatus(zh, "cancelling") });
              },
            }
          : undefined
      }
    />
  );
}
