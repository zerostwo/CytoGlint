// The server reports the file offset even while indexing. Only 'copying'
// measures work in bytes. A successful POST (not a poll) finishes the import.
export type ImportStatus = {
  stage: "connecting" | "copying" | "checking" | "indexing" | "saving" | "waiting" | "listing";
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
    case "connecting":
      return {stage, label:text("正在连接云盘…","Connecting to drive…"),
        detail:text("正在确认文件和访问权限。","Checking the file and access permissions.")};
    case "copying": {
      const measured = count(received) && count(total) && total > 0 && received <= total;
      return {
        stage, label:text("正在复制到个人空间…","Copying to your space…"),
        detail:measured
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
    case "saving":
      return {stage, label:text("正在保存到个人空间…","Saving to your space…"),
        detail:text("正在保存文件和采集记录。","Saving the file and acquisition records.")};
    case "listing":
      return {stage, label:text("正在刷新文件列表…","Refreshing files…"),
        detail:text("已完成导入。","Import complete.")};
    default:
      return {stage:"waiting", label:text("正在等待服务器响应…","Waiting for server response…"),
        detail:text("暂时无法获取进度。","Progress temporarily unavailable.")};
  }
}
