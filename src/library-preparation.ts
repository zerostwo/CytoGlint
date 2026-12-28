import type {Entry} from "./library";

// The server may be older than this client. Never put arbitrary job messages,
// CLI output, DAV URLs, or exception text in an alert or tooltip.
const problems: Record<string, [string, string]> = {
  auth_expired: ["Reconnect Nextcloud in Library, then retry.", "请在实验库中重新连接 Nextcloud 后重试。"],
  source_changed: ["The source changed. Sync Library and select the current version.", "源文件已更改，请同步实验库并选择最新版本。"],
  download_failed: ["Download failed. Check the connection and file access, then retry.", "下载失败，请检查网络与文件访问权限后重试。"],
  low_space: ["Insufficient server space. Ask an administrator to free space, then retry.", "服务器空间不足，请联系管理员释放空间后重试。"],
  invalid_size: ["Empty or oversized file. Check the source size and sync Library.", "源文件为空或过大，请核对文件大小并同步实验库。"],
  integrity_failed: ["File verification failed. Refresh Library and read the sample list again.", "文件校验失败，请刷新实验库并重新读取样本列表。"],
  inventory_failed: ["Could not read the sample list. Check the file format or re-export the source.", "无法读取样本列表，请核对文件格式或重新导出源文件。"],
  inventory_timeout: ["Reading the sample list timed out. Retry or contact an administrator.", "读取样本列表超时，请重试或联系管理员。"],
  storage_failed: ["Server storage failed. Ask an administrator to check the cache, then retry.", "服务器存储异常，请联系管理员检查缓存后重试。"],
  fcs_invalid: ["Invalid or incomplete FCS. Re-export the file and sync Library.", "FCS 文件无效或不完整，请重新导出并同步实验库。"],
  fcs_unsupported: ["Unsupported FCS format. Export a single sample as list-mode FCS 3.1 and sync Library.", "不支持此 FCS 格式，请导出为单样本列表模式 FCS 3.1 并同步实验库。"],
  fcs_text: ["Check FCS keywords and encoding. Re-export a single sample as UTF-8 FCS 3.1.", "请核对 FCS 关键字和编码，重新导出为 UTF-8 单样本 FCS 3.1。"],
  fcs_data: ["FCS event data is incomplete or inconsistent. Check the original and re-export.", "FCS 事件数据不完整或偏移不一致，请核对原文件并重新导出。"],
  fcs_too_large: ["FCS exceeds the browser limit (500 MiB, 1,024 channels or 100 million values). Export a smaller file.", "FCS 超过浏览器限制（500 MiB、1,024 个通道或 1 亿个数值），请导出更小的文件。"],
  inventory_unavailable: ["Sample reader unavailable. Ask an administrator to check the server installation.", "样本读取服务不可用，请联系管理员检查服务器安装。"],
};
export function preparationError(code: unknown, zh: boolean) {
  if (typeof code === "string" && Object.hasOwn(problems,code)) return problems[code][zh ? 1 : 0];
  return zh ? "准备样本失败，请重试。若仍失败，请联系管理员。" :
    "Sample preparation failed. Retry or contact an administrator if the problem persists.";
}

export function preparationStatus(file: Entry, zh: boolean) {
  const job = file.job;
  if (job?.state === "error") return preparationError(job.code,zh);
  if (job?.state !== "loading") return "";
  if (!job.bytes) return zh ? "正在准备文件…" : "Preparing file…";
  if (job.bytes >= file.size) return zh ? "正在读取样本列表…" : "Reading sample list…";
  return Math.floor(job.bytes*100/file.size)+"%";
}
