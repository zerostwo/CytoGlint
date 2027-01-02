// Byte counters describe only copying or acknowledged chunks. Only an import
// receipt (never a progress update) confirms the final commit.
export type ImportStatus = {
  stage: "connecting" | "reuse" | "copying" | "uploading" | "checking" | "indexing" | "verifying" | "saving" | "waiting" | "listing" | "cancelling";
  label: string;
  detail: string;
  bytes?: string;
  percent?: number;
};

export function fileSize(n: number) {
  const i = Math.max(0, Math.min(4, Math.floor(Math.log(n || 1) / Math.log(1024))));
  return (n / 1024 ** i).toLocaleString(undefined, { maximumFractionDigits: 2 }) +
    " " + ["B", "KiB", "MiB", "GiB", "TiB"][i];
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export function importStatus(zh: boolean, stage: unknown, received?: unknown, total?: unknown): ImportStatus {
  const text = (cn: string, en: string) => zh ? cn : en;
  switch (stage) {
    case "reuse":
      return {stage, label:text("正在核对已导入的副本…","Checking saved copy…"),
        detail:text("核对云端版本和本地文件，未变化时直接打开。","If the versions match, the file opens from My space.")};
    case "connecting":
      return {stage, label:text("正在连接云盘…","Connecting to drive…"),
        detail:text("正在确认文件和访问权限。","Checking the file and access permissions.")};
    case "uploading":
    case "copying": {
      const measured = count(received) && count(total) && total > 0 && received <= total;
      return {
        stage, label:stage==="uploading" ? text("正在上传文件…","Uploading file…") : text("正在复制到个人空间…","Copying to your space…"),
        detail:stage==="uploading" ? text("仅统计服务器已接收的数据。","Counts only bytes acknowledged by the server.") : measured
          ? text("百分比仅表示文件复制进度。","This percentage covers the file copy only.")
          : text("文件复制进度暂不可用。","The copy percentage is unavailable."),
        bytes:measured ? fileSize(received) + " / " + fileSize(total)
          : count(received) ? fileSize(received) + text(" 已复制"," copied") : undefined,
        percent:measured ? Math.floor(100 * received / total) : undefined,
      };
    }
    case "checking":
      return {stage, label:text("正在核对源版本…","Checking source version…"),
        detail:text("文件已复制，正在核对云盘文件是否有变动。","File copied. Checking for changes to the source.")};
    case "indexing":
      return {stage, label:text("正在索引采集记录…","Indexing acquisitions…"),
        detail:text("文件已复制。服务器不提供索引进度，此阶段无法取消。",
          "File copied. Indexing progress is unavailable. This step cannot be cancelled.")};
    case "verifying":
      return {stage, label:text("正在校验本地副本…","Verifying the local copy…"),
        detail:text("正在计算文件校验值，此阶段无法取消。","Computing the file checksum. This step cannot be cancelled.")};
    case "saving":
      return {stage, label:text("正在保存到个人空间…","Saving to your space…"),
        detail:text("正在保存文件和采集记录。","Saving the file and acquisition records.")};
    case "listing":
      return {stage, label:text("正在刷新文件列表…","Refreshing files…"),
        detail:text("已完成导入。","Import complete.")};
    case "cancelling":
      return {stage,label:text("正在取消…","Cancelling…"),detail:text("正在等待服务器确认。","Waiting for confirmation from the server.")};
    default:
      return {stage:"waiting", label:text("正在等待服务器响应…","Waiting for server response…"),
        detail:text("暂时无法获取进度。","Progress temporarily unavailable.")};
  }
}
