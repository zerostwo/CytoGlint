import { useEffect, useRef, useState } from "react";
import { Download, FolderOpen, GitMerge } from "lucide-react";
import { mergeSeconds } from "./MergeSeconds";
import MergeDestination from "./MergeDestination";
import { initialMergeTarget, mergePlacement, mergedName, nextMergedName } from "./merge-target";
import { appendMergedFcs, importOrganized } from "./bridge";
import {
  mergeHistoryError,
  mergeSourceId,
  checkMergeTimeline,
  mergeSources,
  planMerge,
  mergeFcs,
  readMergeHistory,
  type MergeInfo,
  type CheckedMergePlan,
} from "./fcs-merge";
import { formatNumber } from "./display-number";
import type { Label } from "./batch-data";
import type { Sample, Workspace } from "./types";

function download(data: Blob, name: string) {
  const a = document.createElement("a");
  a.download = name;
  a.href = URL.createObjectURL(data);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
const count = (n: number) => formatNumber(n, 0);

export default function MergeFcs({
  l,
  busy,
  samples,
  workspace,
  onMerge,
  run,
}: {
  l: Label;
  busy: boolean;
  samples: Sample[];
  workspace?: Workspace;
  onMerge?: (ids: string[]) => void;
  run: (action: () => Promise<Workspace>) => Promise<boolean>;
}) {
  const [plan, setPlan] = useState<CheckedMergePlan>();
  const [file, setFile] = useState<File>();
  const [info, setInfo] = useState<MergeInfo>();
  const [gapVerified, setGapVerified] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState("");
  const [name, setName] = useState(() => nextMergedName(samples, l));
  const [target, change] = useState(() => workspace && initialMergeTarget(workspace, [], l));
  const [added, setAdded] = useState(false);
  const locked = busy || progress != null;
  const { file: filename, error: nameError } = mergedName(name, samples, l);
  const placement = workspace && target ? mergePlacement(workspace, target, l, file) : undefined;
  const problem = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const choose = async (files: File[]) => {
    if (!files.length) return;
    pending.current?.abort();
    const check = new AbortController();
    pending.current = check;
    setProgress(0);
    setError("");
    setPlan(undefined);
    setInfo(undefined);
    setFile(undefined);
    setAdded(false);
    try {
      if (files.length === 1) {
        const history = await readMergeHistory(files[0], l);
        check.signal.throwIfAborted();
        setGapVerified(history.gapVerified);
        setInfo(history.info);
      } else {
        const sources = await planMerge(files, l, check.signal);
        const preview = await checkMergeTimeline(sources, l, check.signal);
        if (!check.signal.aborted) setPlan(preview);
      }
    } catch (e) {
      if (!check.signal.aborted) problem(e);
    } finally {
      if (!check.signal.aborted) setProgress(undefined);
      if (pending.current === check) pending.current = null;
    }
  };
  const build = async () => {
    if (!plan || locked) return;
    setProgress(0);
    setError("");
    try {
      const merged = await mergeFcs(plan, filename, l, setProgress);
      setFile(merged.file);
      setInfo(merged.info);
    } catch (e) {
      problem(e);
    } finally {
      setProgress(undefined);
    }
  };
  const first = plan?.parts[0];
  const inputs = info?.inputs ?? (plan ? mergeSources(plan) : []);
  const problemName =
    (file && info ? mergeHistoryError(info, l) : "") ||
    nameError ||
    (plan?.parts.some((p) => p.file.name.normalize().toUpperCase() === filename.normalize().toUpperCase())
      ? l("Choose a distinct name.", "请使用不同的名称。")
      : "");
  return (
    <>
      <div className="bt-tools">
        <label className="bt-file">
          <FolderOpen size={14} />
          {l("Select FCS files", "选择 FCS 文件")}
          <input
            type="file"
            accept=".fcs"
            multiple
            disabled={locked}
            aria-label={l("Select FCS files", "选择 FCS 文件")}
            onChange={(e) => {
              void choose(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
        </label>
        {onMerge && (
          <button
            disabled={locked || samples.length < 2}
            onClick={() => onMerge(samples.map((s) => s.id))}
          >
            <GitMerge size={14} />
            {l("Merge loaded samples…", "合并已载入样本…")}
          </button>
        )}
        <small>{l("Select 2+ to merge or 1 to view history.", "多选合并，单选查看来源。")}</small>
      </div>
      <details className="bt-note">
        <summary>{l("Compatibility requirements", "兼容条件")}</summary>
        <p>
          {l(
            "Single-dataset FCS 3.0/3.1 list mode. The instrument, optical configuration, acquisition settings, channel order, units and absolute count mode must match. Missing fields block the merge.",
            "仅支持单数据集 FCS 3.0/3.1 列表模式。仪器、光学配置、采集设置、通道顺序、单位和绝对计数模式均需一致，缺少必要字段时无法合并。",
          )}
        </p>
        <p>
          {l("Required metadata", "必需标识")} · $CYT · $CYTSN · $DATE · $BTIM · Time · $TIMESTEP ·
          $PnN/B/E/R
        </p>
        <p>
          {l("Required extensions", "必需扩展字段")} · OPTICAL_CONFIGURATION · ABSOLUTE_COUNT_MODE (on/off,
          true/false, 1/0) · $VOL {l("if enabled", "开启时必需")}
        </p>
        <p>
          {l(
            "Fewer than 10 million events, up to 100 million measurements. Time must increase or remain constant. All processing stays in this browser.",
            "总事件少于 1,000 万，最多 1 亿个通道值。Time 必须单调不减。全部处理在当前浏览器完成。",
          )}
        </p>
      </details>
      {error && <p role="alert">{error}</p>}
      {progress != null && <progress max={plan?.events ?? 1} value={progress} />}
      {(first || info) && (
        <>
          <p>
            {info
              ? file ? l("Merge information", "合并说明") : l("Recorded sources", "文件来源记录")
              : l("Acquisition order", "采集顺序")} ·{" "}
            {info?.instrument ?? first?.model} · {info?.serial ?? first?.serial}
            {" · "}
            {count(info?.events ?? plan!.events)} {l("events", "个事件")} · {" "}
            {info && !file && !gapVerified
              ? l("Original 30 s gap unverified", "原始 30 秒间隔未证实")
              : l("30 s gap", "间隔 30 秒")} ·{" "}
            {l("Absolute count", "绝对计数")}{" "}
            {(info?.absoluteCount ?? first?.absolute) ? l("On", "开启") : l("Off", "关闭")}
          </p>
          <article className="bt-scroll">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>{l("Source", "源文件")}</th>
                  <th>{l("Specimen / sample", "标本 / 样本")}</th>
                  <th>{l("Acquired", "采集时间")}</th>
                  <th>{l("Events", "事件数")}</th>
                  <th>{info ? l("Event range", "事件编号") : l("Planned range", "预计事件编号")}</th>
                  {plan && <th>{file ? l("Merged (s)", "合并时间 (秒)") : l("Planned (s)", "预计时间 (秒)")}</th>}
                </tr>
              </thead>
              <tbody>
                {inputs.map((s, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td title={s.file}>{[mergeSourceId(s.sourceIdAtMerge), s.file].filter(Boolean).join(" · ")}</td>
                    <td>{[s.specimen, s.sample].filter(Boolean).join(" / ") || "—"}</td>
                    <td>
                      {s.date} {s.time}
                    </td>
                    <td>{count(s.events)}</td>
                    <td>
                      {count(s.start)}–{count(s.end)}
                    </td>
                    {plan && <td>{mergeSeconds(plan.timeline[i].firstTick, plan.timeline[i].lastTick, plan.parts[i].step)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </article>
          {file && !added && workspace && target && (
            <>
              <MergeDestination
                workspace={workspace}
                target={target}
                change={change}
                disabled={locked}
                l={l}
              />
              {(placement?.error || problemName) && (
                <span role="alert">{placement?.error || problemName}</span>
              )}
            </>
          )}
          <div className="bt-tools">
            {plan && !file && (
              <>
                <label>
                  {l("New sample", "新样本")}{" "}
                  <input
                    value={name}
                    maxLength={110}
                    disabled={locked}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <button disabled={locked || !!problemName} onClick={() => void build()}>
                  {l("Generate merged FCS", "生成合并 FCS")}
                </button>
                {problemName && <span role="alert">{problemName}</span>}
              </>
            )}
            {info && (
              <>
                <strong>{info.name}</strong>
                <button
                  onClick={() =>
                    download(
                      new Blob([JSON.stringify(info, null, 2)], {
                        type: "application/json",
                      }),
                      "merge-info.json",
                    )
                  }
                >
                  <Download size={13} />
                  {l("Merge information", "合并说明")} JSON
                </button>
                {file && (
                  <>
                    <button onClick={() => download(file, file.name)}>
                      <Download size={13} />
                      FCS
                    </button>
                    <span className="bt-gap" />
                    {added ? (
                      <span role="status">{l("Sample added", "已追加新样本")}</span>
                    ) : (
                      <button
                        disabled={
                          locked || !!problemName || (!!workspace && !placement?.flat && !placement?.input)
                        }
                        onClick={async () => {
                          const input = placement?.input;
                          if (workspace && !placement?.flat && !input) return;
                          if (await run(() => (input ? importOrganized(input) : appendMergedFcs(file))))
                            setAdded(true);
                        }}
                      >
                        {l("Append as new sample", "追加为新样本")}
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </>
      )}
    </>
  );
}
