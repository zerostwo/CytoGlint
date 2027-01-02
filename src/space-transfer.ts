import { importStatus, type ImportStatus } from "./import-progress.ts";

type Request = (path: string, body?: unknown, signal?: AbortSignal) => Promise<Response>;
type Update = (status: ImportStatus) => void;
export class TransferError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const retryableStatus = [408, 502, 503, 504, 520, 522, 524];
// Some gateways return a JSON error even for a temporary outage. On a
// replayable chunk or read it must not suppress the bounded retry. For a
// finish request, a transient failure only authorizes reading its receipt.
export function retryableTransferStatus(path: string, status: number, reason: unknown) {
  if (!retryableStatus.includes(status)) return false;
  if (path === "library" || path.startsWith("sample/")) return true;
  return path.startsWith("space/") && (!reason || /^space\/(uploads|result|stop|finish|reuse)\//.test(path));
}

function transient(e: unknown) {
  return (
    e instanceof TypeError || (e instanceof TransferError && retryableStatus.includes(e.status))
  );
}

// Include the response body in the retry. A proxy may break a long metadata
// read after returning 200. A valid analysis refusal (422) is authoritative.
export function readCatalogue<T>(
  get: () => Promise<Response>,
  signal: AbortSignal | undefined,
  incomplete: string,
) {
  return retryTransfer(
    async () => {
      const response = await get();
      if (retryableStatus.includes(response.status)) {
        await response.body?.cancel().catch(() => {});
        throw new TransferError(response.status, incomplete);
      }
      if (!response.ok && !(response.status === 422 && response.headers.has("X-Flow-NCF-Stage")))
        throw Error(String(response.status));
      try {
        const data: T = await response.json();
        signal?.throwIfAborted();
        return { response, data };
      } catch (e) {
        signal?.throwIfAborted();
        if (e instanceof TypeError || e instanceof SyntaxError)
          throw new TransferError(503, incomplete);
        throw e;
      }
    },
    signal,
    2,
  );
}

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const cancel = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

// Retry only exact chunk replays and read-only requests. A lost acknowledgement
// for a commit is resolved through its receipt, never another import POST.
export async function retryTransfer<T>(run: () => Promise<T>, signal?: AbortSignal, attempts = 3) {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await run();
    } catch (e) {
      if (!transient(e) || attempt >= attempts) throw e;
      await wait(Math.min(4000, 200 * 2 ** (attempt - 1)), signal);
    }
  }
}

// A saved NCF has its own read path. Never fall through to an import if
// the listing went stale, the network dropped or the user cancelled.
export async function openSavedCopy(
  api: Request,
  drive: string,
  ticket: string,
  copy: { id: string; digest: string; samples: { id: string; error?: string }[] },
  zh: boolean,
  signal: AbortSignal,
) {
  const check = zh
    ? "无法核对云端版本。请刷新云盘列表，或在个人空间打开已保存的副本。"
    : "Could not verify the cloud version. Refresh the drive or open the saved copy in My space.";
  const { data } = await readCatalogue<{ id: string; sha: string; sd: string; reused: boolean }>(
    () => api("space/reuse/" + drive, { ticket, id: copy.id }, signal),
    signal,
    check,
  ).catch((e) => {
    if (e instanceof TransferError || e instanceof TypeError) throw Error(check);
    throw e;
  });
  signal.throwIfAborted();
  if (
    !data?.reused || data.id !== copy.id || data.sha !== copy.digest ||
    !copy.samples.some((sample) => sample.id === data.sd && !sample.error)
  ) throw Error(check);
  return data;
}

export async function finishTransfer(
  api: Request,
  path: string,
  data: object,
  zh: boolean,
  show: Update,
  signal?: AbortSignal,
) {
  const ref = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  const check = zh
    ? "未能确认导入结果，请刷新个人空间核对文件。"
    : "Import could not be confirmed. Refresh My space to check for the file.";
  const receipt = async (response: Response) => {
    const result = await response.json();
    if (
      typeof result?.id !== "string" ||
      !/^[0-9a-f]{64}$/.test(result.id) ||
      ("open" in data &&
        data.open &&
        (typeof result.sha !== "string" ||
          !/^[0-9a-f]{64}$/.test(result.sha) ||
          typeof result.sd !== "string" ||
          !/^\d{1,19}$/.test(result.sd)))
    )
      throw Error(check);
    return result;
  };
  signal?.throwIfAborted();
  let uncertain = false;
  try {
    const response = await api(path, { ...data, background: true, progress: ref });
    if (response.status !== 202) return await receipt(response); // Previous synchronous server.
  } catch (e) {
    if (!transient(e) && !(e instanceof SyntaxError)) throw e;
    uncertain = true;
    show(importStatus(zh, "waiting"));
  }
  let stopping = false;
  let stopAnswered = false;
  for (let delay = 100; ; delay = 450) {
    await wait(delay);
    if (signal?.aborted && !stopAnswered) {
      // Only a confirmed server cancellation is a cancellation. If the file
      // has already committed, still display the authoritative receipt.
      const reply = await retryTransfer(() => api("space/stop/" + ref, {})).catch(() => undefined);
      const answer = await reply?.json().catch(() => null);
      stopAnswered = typeof answer?.cancelling === "boolean";
      if (answer?.cancelling === true) {
        stopping = true;
        show(importStatus(zh, "cancelling"));
      }
    }
    try {
      const result = await retryTransfer(
        async () => {
          try {
            const reply = await api("space/result/" + ref);
            if (reply.status !== 202) return { done: true as const, data: await receipt(reply) };
            return { done: false as const, data: await reply.json() };
          } catch (e) {
            // A proxy can truncate either the status or the final JSON after
            // sending a successful HTTP header. Only re-read the same receipt.
            if (
              e instanceof SyntaxError ||
              (uncertain && e instanceof TransferError && e.status === 404)
            )
              throw new TransferError(503, check);
            throw e;
          }
        },
        undefined,
        6,
      );
      uncertain = false;
      if (result.done) return result.data;
      const state = result.data;
      if (!stopping) show(importStatus(zh, state?.stage, state?.received, state?.total));
    } catch (e) {
      if (
        transient(e) ||
        e instanceof SyntaxError ||
        (e instanceof TransferError && e.status === 404)
      )
        throw Error(check);
      throw e;
    }
  }
}

export async function uploadToSpace(
  api: Request,
  file: File,
  parent: string,
  zh: boolean,
  show: Update,
  signal: AbortSignal,
) {
  if (!file.size) throw Error(zh ? "无法上传空文件。" : "Cannot upload an empty file.");
  if (/\.fcs$/i.test(file.name) && file.size > 500 * 1024 ** 2)
    throw Error(zh ? "单个 FCS 文件上限为 500 MiB。" : "FCS files must be 500 MiB or smaller.");
  if (file.size > 12 * 1024 ** 3)
    throw Error(zh ? "单个 NCF 文件上限为 12 GiB。" : "NCF files must be 12 GiB or smaller.");
  const meta = { parent, name: file.name, size: file.size };
  signal.throwIfAborted();
  const { id } = await (await api("space/uploads", meta)).json();
  if (!/^[0-9a-f]{32}$/.test(id))
    throw Error(zh ? "无法开始上传。" : "Could not start the upload.");
  try {
    let block = 8 * 1024 ** 2;
    let offset = 0;
    while (offset < file.size) {
      show(importStatus(zh, "uploading", offset, file.size));
      const part = file.slice(offset, offset + block);
      try {
        await retryTransfer(() => api("space/uploads/" + id + "/" + offset, part, signal), signal);
      } catch (e) {
        if (e instanceof TransferError && e.status === 413 && block > 1024 ** 2) {
          block /= 2;
          continue;
        }
        throw e;
      }
      offset += part.size;
    }
    signal.throwIfAborted();
    show(importStatus(zh, "indexing"));
    return await finishTransfer(api, "space/finish/" + id, meta, zh, show);
  } catch (e) {
    await api("space/cancel/" + id, {}).catch(() => {});
    if (signal.aborted) throw signal.reason;
    if (transient(e))
      throw Error(
        zh
          ? "上传中断。请检查网络后重试。"
          : "Upload interrupted. Check your connection and retry.",
      );
    throw e;
  }
}
