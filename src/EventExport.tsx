import {preferences as spacePreferences} from "./space-context.ts";
import { useEffect, useRef, useState } from "react";
import {
  Download,
  X,
  FolderOpen,
  Save,
} from "lucide-react";
import { Zip, ZipPassThrough } from "fflate";
import { filePickers } from "./gate-file-output";
import { eventDestination, reserveEventPaths, writeEventFile } from "./event-output";
import { useI18n } from "./i18n";
import { useChannelAliases } from "./AliasContext";
import { fcsAliasParts } from "./fcs-aliases";
import { eventExportFields, exportEventSelection } from "./bridge";
import {
  editableFcsPlan,
  editableFcsTitle,
  editableFcsHint,
  editableFcsErrors,
} from "./editable-fcs";
import { sourceKeywordConflicts } from "./blank-planning";
import {
  eventNamePlan,
  fcsExchangeHint,
  keywordId,
  statisticalValues,
  exportScope,
  gateOptions,
  gateKey,
  loadExportPrefs,
  detailedExport,
  lastExport,
  rememberExport,
  restoredNameFields,
  nameFields,
  type NameField,
  prefsKey,
  type ExportPrefs,
  type ExportFields,
  type ExportScope,
} from "./event-export";
import type { Sample, Workspace } from "./types";
import ExportKeywordDialog from "./ExportKeywordDialog";
import "./styles/EventExport.css";

interface Props {
  workspace: Workspace;
  source: ExportScope;
  gains: (s: Sample) => number[] | undefined;
  close: () => void;
}
function download(data: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(data);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
const own = (bytes: Uint8Array) =>
  bytes.buffer instanceof ArrayBuffer &&
  bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer
    : bytes.slice().buffer;
export default function EventExport({
  workspace,
  source,
  gains,
  close,
}: Props) {
  const { locale, diagnostic } = useI18n(),
    zh = locale === "zh-CN";
  const l = (en: string, cn: string) => (zh ? cn : en);
  const dialog = useRef<HTMLDialogElement>(null),
    cancel = useRef(false);
  const aliases = useChannelAliases();
  const [prefs, setPrefs] = useState(() => {
    const p = loadExportPrefs();
    return { ...p, kind: source.kind ?? p.kind };
  });
  const [previous] = useState(() => lastExport(workspace, source, aliases));
  const [raw, setRaw] = useState(previous?.raw ?? !!source.raw);
  const [gate, chooseGate] = useState(previous?.gate ?? source.gate ?? "");
  const [include, post] = useState(previous?.post ??
    (!!source.post && !source.raw && source.ids.length === 1 && source.object === undefined));
  const [editableConsent, allowOriginals] = useState("");
  const [consent, confirmScope] = useState("");
  const [folder, setFolder] = useState<FileSystemDirectoryHandle>();
  const [saved, record] = useState(
    new Map<
      string,
      {
        path: string;
        scope: ReturnType<typeof exportScope>;
        post: boolean;
        editable: boolean;
      }
    >(),
  );
  const picker = filePickers();
  const [fields, setFields] = useState<ExportFields[]>();
  const [failed, setFailed] = useState("");
  const [excluded, skip] = useState<string[]>([]);
  const [editingNames, editNames] = useState(false);
  const [useNames, enableNames] = useState(true);
  const [chosenNames, setKeywords] = useState<NameField[]>();
  // Explicit per-download choices. Keep note/keyword consent out of saved preferences.
  const [includeKeywords, setIncludeKeywords] = useState(false);
  const [includeStatistics, setIncludeStatistics] = useState(false);
  const [includeNote, setIncludeNote] = useState(false);
  const [custom, rename] = useState("");
  const [progress, tick] = useState("");
  const [error, fail] = useState("");
  const busy = !!progress;
  const samples = source.ids
    .map((id) => workspace.samples.find((s) => s.id === id))
    .filter((s): s is Sample => !!s);
  const single = samples.length === 1 && source.object === undefined;
  const hierarchy = workspace.experiment_hierarchy;
  const objectName =
    source.object === null
      ? hierarchy?.name
      : hierarchy?.nodes.find((n) => n.id === source.object)?.name;
  const csv = prefs.kind === "csv";
  const gates = gateOptions(samples, single);
  const options = nameFields(samples, fields ?? []);
  // Resolve names against the new metadata response; never overwrite manual
  // choices if a response arrives after the dialog has already been edited.
  const keywords = chosenNames ?? (fields && previous ? restoredNameFields(options, previous.fields) : []);
  const hasKeywords = options.some((o) => o.working);
  const hasNote = samples.some((s) => s.annotations?.note.trim());
  const targets = samples.map((s) => ({
    s,
    scope: saved.get(s.id)?.scope ?? exportScope(s, gate, single, !!prefs.fallback),
    g: gains(s),
  }));
  const skipped = new Set(excluded);
  const planNames = (keys: NameField[], first: boolean) => eventNamePlan(
    targets.map(({ s, scope }) => ({
      sample: s, saved: saved.has(s.id), included: scope.count > 0 && !skipped.has(s.id),
    })),
    hierarchy, fields ?? [], { ...prefs, first }, keys, custom, !single,
  );
  const namePlan = planNames(useNames ? keywords : [], prefs.first);
  const availableNames = options.filter((k) => namePlan.coverage.has(keywordId(k)));
  const activeNames = keywords.filter((k) => namePlan.coverage.has(keywordId(k)));
  const rows = targets.map((r) => ({
    ...r,
    path: namePlan.paths.get(r.s.id) ?? "",
  }));
  const selected = rows.filter((r) => namePlan.paths.has(r.s.id));
  const seenNames = new Set<string>();
  const repeatedNames = new Set<string>();
  for (const s of samples) {
    if (seenNames.has(s.name)) repeatedNames.add(s.name);
    seenNames.add(s.name);
  }
  const eligible = rows.filter((r) => r.scope.count && !saved.has(r.s.id));
  const allSelected =
    selected.length > 0 && selected.length === eligible.length;
  const expanded = selected.filter((r) => r.scope.fallback);
  const conflicts = sourceKeywordConflicts(
    selected.map((r) => r.s),
    fields ?? [],
  );
  const workingBlocked = !csv && !!conflicts.working;
  const statisticsBlocked = !csv && !!conflicts.statistic;
  const conflictHint = (key: string) =>
    key +
    " · " +
    l(
      "Rename this keyword to keep it separate from source metadata. Export without it is available.",
      "请重命名这个关键字以免混入原始记录，仍可不带该项导出。",
    );
  const scopeKey = expanded.length
    ? JSON.stringify([
        gate,
        raw,
        selected.map((r) => [
          r.s.id,
          r.scope.id,
          r.scope.reason,
          r.scope.count,
        ]),
      ])
    : "";
  useEffect(() => {
    confirmScope("");
  }, [scopeKey]);
  const canSave =
    !busy &&
    !!fields &&
    !!selected.length &&
    source.ids.length === samples.length &&
    (!scopeKey || consent === scopeKey);
  const statRows = selected.filter(
    (r) => Object.keys(r.s.annotations?.statistics ?? {}).length,
  );
  const available =
    !!statRows.length && statRows.every((r) => statisticalValues(r.s));
  const hasStatistics = samples.some(
    (s) => Object.keys(s.annotations?.statistics ?? {}).length,
  );
  useEffect(() => {
    if (!available || csv || statisticsBlocked) setIncludeStatistics(false);
    if (workingBlocked) setIncludeKeywords(false);
  }, [available, csv, statisticsBlocked, workingBlocked]);
  const warnings: Record<string, string> = {
    missing: l("Gate missing", "无此门"),
    empty: l("Empty", "空门"),
    ambiguous: l("Ambiguous gate", "门路径重复"),
    unavailable: l("Unavailable", "不可用"),
  };
  const postGains = rows.some((r) => r.g);
  const offerEditable = rows.some(
    ({ s, g }) =>
      s.editable_fcs_available &&
      (s.compensation_state?.method === "compensation" ||
        g?.some((v) => v !== 1)),
  );
  const plan = editableFcsPlan(selected, {
    format: prefs.kind,
    range: prefs.range,
    raw,
    aliases: prefs.aliases,
    post: include,
    gate,
    fallback: prefs.fallback,
    includeKeywords,
    includeStatistics,
    includeNote,
  });
  useEffect(() => {
    allowOriginals("");
  }, [plan.key, folder, source, workspace.samples]);
  const editable = !!plan.key && editableConsent === plan.key;
  const editableLabel = l("Editable FCS 3.1", "可编辑 FCS 3.1");
  const editableHint = editableFcsHint(plan.reason, zh);
  const key = (name: keyof ExportPrefs) => ({
    checked: !!prefs[name],
    onChange: () => setPrefs((p) => ({ ...p, [name]: !p[name] })),
  });
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => {
      cancel.current = true;
      d.close();
    };
  }, []);
  useEffect(() => {
    let done = false;
    eventExportFields(source.ids)
      .then((values) => {
        if (
          !done &&
          values.length === source.ids.length &&
          values.every((v, i) => v.id === source.ids[i])
        )
          setFields(values);
        else if (!done) setFailed(l("Sample list changed", "样本已改变"));
      })
      .catch((e) => {
        if (!done) setFailed(diagnostic(String(e)));
      });
    return () => {
      done = true;
    };
  }, [source]);
  const chooseFolder = async () => {
    if (busy || !picker.showDirectoryPicker) return;
    fail("");
    tick(l("Choose folder…", "选择文件夹…"));
    cancel.current = false;
    try {
      const dest = await picker.showDirectoryPicker({
        id: "flowforge-events",
        mode: "readwrite",
      });
      if (!cancel.current) setFolder(dest);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError"))
        fail(diagnostic(String(e)));
    } finally {
      tick("");
    }
  };
  const save = async (saveAs = false) => {
    if (!canSave) return;
    fail("");
    cancel.current = false;
    let filename = "",
      size = 0,
      archiveError: Error | undefined;
    const parts: BlobPart[] = [];
    const mime = csv ? "text/csv" : "application/octet-stream";
    const archive =
      single || folder
        ? null
        : new Zip((e, part) => {
            if (e) archiveError = e;
            else parts.push(own(part));
          });
    try {
      let destination: FileSystemFileHandle | undefined;
      if (saveAs) {
        if (!single || !picker.showSaveFilePicker) return;
        tick(l("Save as…", "另存为…"));
        try {
          destination = await picker.showSaveFilePicker({
            id: "flowforge-events",
            suggestedName: selected[0].path,
            types: [
              {
                description: csv ? "CSV" : "FCS",
                accept: { [mime]: [csv ? ".csv" : ".fcs"] },
              },
            ],
            excludeAcceptAllOption: true,
          });
        } catch (e) {
          if (e instanceof DOMException && e.name === "AbortError") return;
          throw e;
        }
      }
      const reserved = folder ? reserveEventPaths(namePlan.paths.values()) : undefined;
      for (const [i, r] of selected.entries()) {
        if (cancel.current) return;
        const { s, path, scope, g } = r;
        filename = path;
        tick(i + 1 + " / " + selected.length + " · " + s.name);
        const bytes = await exportEventSelection({
          sample_id: s.id,
          gate_id: scope.id,
          expected_count: scope.count,
          raw,
          format: prefs.kind,
          range: csv ? "default" : prefs.range,
          aliases: !csv && prefs.aliases,
          ...(!csv && includeKeywords && hasKeywords && !workingBlocked
            ? { include_keywords: true }
            : {}),
          ...(!csv &&
          includeStatistics &&
          available &&
          !statisticsBlocked &&
          statisticalValues(s)
            ? { statistical_keywords: statisticalValues(s) }
            : {}),
          ...(!csv && includeNote && hasNote ? { include_note: true } : {}),
          ...(!raw && include && g ? { gains: g } : {}),
          ...(editable && plan.ids.has(s.id) ? { editable: true } : {}),
        });
        if (cancel.current) return;
        if (!(bytes instanceof Uint8Array) || !bytes.length)
          throw Error("Empty export");
        const blocks =
          prefs.aliases && prefs.kind !== "csv"
            ? fcsAliasParts(bytes, s, aliases, raw, scope.count, prefs.kind)
            : [bytes];
        if (archive) {
          size += blocks.reduce((n, block) => n + block.length, 1024);
          if (size >= 0xfff00000 || selected.length >= 65535)
            throw Error(
              l(
                "ZIP too large. Select fewer samples.",
                "压缩包过大，请减少样本数。",
              ),
            );
          const entry = new ZipPassThrough(path);
          archive.add(entry);
          for (const [j, block] of blocks.entries()) {
            entry.push(block, j === blocks.length - 1);
            if (archiveError) throw archiveError;
          }
        } else if (folder || destination) {
          const target = folder
            ? await eventDestination(folder, path, reserved)
            : { file: destination!, path: destination!.name };
          filename = target.path;
          if (
            cancel.current ||
            !(await writeEventFile(
              target.file,
              new Blob(blocks.map(own), { type: mime }),
              () => cancel.current,
              folder ? "folder" : "saveAs",
            ))
          )
            return;
          if (folder)
            record((prev) =>
              new Map(prev).set(s.id, {
                path: folder.name + "/" + target.path,
                scope,
                post: !!(!raw && include && g),
                editable: editable && plan.ids.has(s.id),
              }),
            );
        } else parts.push(...blocks.map(own));
      }
      archive?.end();
      if (archiveError) throw archiveError;
      if (cancel.current) return;
      if (parts.length)
        download(
          new Blob(parts, {
            type: archive
              ? "application/zip"
              : csv
                ? "text/csv;charset=utf-8"
                : "application/octet-stream",
          }),
          archive ? "CytoGlint-events.zip" : selected[0].path,
        );
      if (detailedExport(source)) {
        // A partial selection or a resumed folder write cannot stand for the
        // entire scope on the next opening.
        rememberExport(workspace, source, aliases, selected.length === samples.length ? {
          gate, raw, post: include && postGains,
          fields: useNames && !custom.trim() ? activeNames.map(keywordId) : [],
        } : undefined);
        try {
          spacePreferences.setItem(prefsKey, JSON.stringify(prefs));
        } catch {}
      }
      if (!folder) close();
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      const labels: Record<string, string> = {
        ...editableFcsErrors,
        "Name collision": "文件名冲突，请选择其他目录。",
        "Invalid event output path": "无效的事件导出路径。",
        "Use FCS 3.1 for non-ASCII labels or keywords":
          "标签或关键字含非 ASCII 字符，请使用 FCS 3.1。",
        "No unambiguous FCS delimiter":
          "找不到可用的 FCS 分隔符，请检查关键字或备注的首字符。",
        "Parameter aliases are blank or ambiguous":
          "通道别名为空或重复，请保留通道名。",
        "Keep detector names for files with channel-linked metadata":
          "文件含通道关联信息，请保留原通道名。",
        "Cannot verify FCS channel identities and data offsets":
          "无法核对导出通道或数据位置，请保留原通道名。",
        "TEXT exceeds 16 MiB": "FCS 元数据超过 16 MiB。",
        "No compatible plot range": "没有可用的图范围，请使用自动或默认范围。",
        "Export population is empty or changed":
          "群体为空或已改变，请重新选择。",
      };
      fail(
        (filename ? filename + " · " : "") +
          ((zh && labels[text]) || diagnostic(text)),
      );
    } finally {
      allowOriginals("");
      if (cancel.current || archiveError) archive?.terminate();
      tick("");
    }
  };
  const dismiss = () => {
    if (busy) {
      cancel.current = true;
      tick(l("Cancelling…", "正在取消…"));
    } else close();
  };
  const eventCount = selected.reduce((n, r) => n + r.scope.count, 0);
  const savedCount = Array.from(saved.values()).reduce((n, r) => n + r.scope.count, 0);
  const events = (n: number) => n.toLocaleString("en-US") + " " + l(n === 1 ? "event" : "events", "个事件");
  const summary = [
    saved.size ? l(`Saved ${saved.size}`, `已保存 ${saved.size} 份`) + " · " + events(savedCount) : "",
    selected.length || !saved.size
      ? (saved.size ? l(`Selected ${selected.length}`, `待导出 ${selected.length} 份`) : selected.length + " / " + samples.length) +
        (single || folder ? " · " : " · ZIP · ") + events(eventCount)
      : "",
  ].filter(Boolean).join(" | ");
  const title = l("Export events", "导出事件");
  return (<>
    <dialog
      ref={dialog}
      className="ff-preferences event-files"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <header>
        <strong>{title}</strong>
        <span>
          {single
            ? samples[0].name
            : (objectName ? objectName + " · " : "") +
              samples.length +
              " " +
              l(samples.length === 1 ? "sample" : "samples", "个样本")}
        </span>
        <button type="button" aria-label={l("Close", "关闭")} onClick={dismiss}>
          <X size={14} />
        </button>
      </header>
      <fieldset disabled={busy}>
        <div className="ef-grid">
          <label>
            {l("Format", "格式")}
            <select
              value={prefs.kind}
              onChange={(e) =>
                setPrefs({
                  ...prefs,
                  kind: e.target.value as ExportPrefs["kind"],
                })
              }
            >
              <option value="fcs31">FCS 3.1</option>
              <option value="fcs30">FCS 3.0</option>
              <option value="csv">CSV</option>
            </select>
          </label>
          <label>
            {l("Population", "群体")}
            <select
              name="gate" title={gates.get(gate)}
              value={gate}
              onChange={(e) => {
                chooseGate(e.target.value);
              }}
            >
              <option value="">{l("All events", "全部事件")}</option>
              {Array.from(gates, ([key, path]) => (
                <option value={key} key={key}>
                  {path}
                </option>
              ))}
            </select>
          </label>
          <label>
            {l("Values", "数据层")}
            <select
              value={raw ? "raw" : "current"}
              onChange={(e) => setRaw(e.target.value === "raw")}
            >
              <option value="current">{l("Current", "当前分析层")}</option>
              <option value="raw">{l("Raw", "原始通道")}</option>
            </select>
          </label>
          <label
            title={l(
              "Display recommendation only. The active plot takes priority.",
              "仅建议显示范围，优先使用活动图。",
            )}
          >
            {l("Display range", "显示范围")}
            <select
              value={prefs.range}
              disabled={csv}
              onChange={(e) =>
                setPrefs({
                  ...prefs,
                  range: e.target.value as ExportPrefs["range"],
                })
              }
            >
              <option value="default">{l("Default", "默认")}</option>
              <option value="auto">{l("Auto", "自动")}</option>
              <option value="plots">{l("Plots", "按图")}</option>
            </select>
          </label>
        </div>
        {!csv && <div className="ef-exchange">
          {fcsExchangeHint(zh)}
          {include && postGains && !raw && !editable && <div>
            {l("Post-gain output uses $PnG = 1 and omits some acquisition metadata.",
              "包含后增益时，最终值文件的 $PnG 为 1，部分采集元数据会省略。")}
          </div>}
        </div>}
        <div className="ef-options">
          <label
            title={l(
              "Use working aliases first, then source labels. Original and final names must each be unique.",
              "优先使用工作别名，其余沿用原标签。原有名称和导出名称均不得重复。",
            )}
          >
            <input type="checkbox" disabled={csv} {...key("aliases")} />
            {l("Alias as channel name", "用别名作通道名")}
          </label>
          <label
            title={raw ? l("Raw values exclude post gain.", "原始通道不含后增益。")
              : postGains ? l("Export with applied gains. Adjusted CSV channels are marked *.", "导出已应用的后增益，CSV 中对应通道标记 *。")
              : l("Apply post gain to the sample first.", "先将后增益应用到样本。")}
          >
            <input
              type="checkbox"
              checked={include && postGains && !raw}
              disabled={raw || !postGains}
              onChange={(e) => post(e.target.checked)}
            />
            {l("Post gain", "后增益")} *
          </label>
          {hasKeywords && (
            <label
              title={
                workingBlocked
                  ? conflictHint(conflicts.working!)
                  : l(
                      "Add nonempty fields. Duplicates get (1), (2)… Reserved names get USER_. Source fields remain even when unchecked.",
                      "仅追加非空值。同名加 (1)、(2)…，保留名加 USER_。不勾选仍保留来源字段。",
                    )
              }
            >
              <input
                type="checkbox"
                disabled={csv || workingBlocked}
                checked={!csv && includeKeywords && !workingBlocked}
                onChange={(e) => setIncludeKeywords(e.target.checked)}
              />
              {l("Working keywords", "工作关键字")}
              {workingBlocked && l(" (reserved)", "（保留名）")}
            </label>
          )}
          {hasStatistics && (
            <label
              title={
                statisticsBlocked
                  ? conflictHint(conflicts.statistic!)
                  : available
                    ? l(
                        "Full precision, selected samples",
                        "保留勾选样本的完整精度",
                      )
                    : l(
                        "Check the linked statistics tables for missing values.",
                        "请检查统计表引用和缺失值。",
                      )
              }
            >
              <input
                type="checkbox"
                disabled={csv || !available || statisticsBlocked}
                checked={
                  !csv && includeStatistics && available && !statisticsBlocked
                }
                onChange={(e) => setIncludeStatistics(e.target.checked)}
              />
              {l("Statistical keywords", "统计关键字")}
              {statisticsBlocked
                ? l(" (reserved)", "（保留名）")
                : !available && !csv && l(" (missing)", "（缺值）")}
            </label>
          )}
          {hasNote && (
            <label
              title={l(
                "Add the working note as FLOWFORGE_SAMPLE_NOTE. Source notes remain even when unchecked.",
                "工作备注写入 FLOWFORGE_SAMPLE_NOTE。不勾选仍保留原始备注。",
              )}
            >
              <input
                type="checkbox"
                disabled={csv}
                checked={!csv && includeNote}
                onChange={(e) => setIncludeNote(e.target.checked)}
              />
              {l("Working notes", "工作备注")}
            </label>
          )}
          {!!gate &&
            (!single ||
              rows[0]?.scope.reason === "empty" ||
              rows[0]?.scope.error === "empty") && (
              <label className={expanded.length ? "ef-warn" : ""}>
                <input type="checkbox" {...key("fallback")} />
                {l(
                  "Missing or empty gate → all events",
                  "缺门或空门时导出全部事件",
                )}
              </label>
            )}
        </div>
        {offerEditable && (
          <div className="ef-editable" title={editableFcsTitle(zh)}>
            <label>
              <input
                type="checkbox"
                checked={editable}
                disabled={!plan.key || !fields}
                aria-describedby="ef-editable-hint"
                onChange={(e) =>
                  allowOriginals(e.target.checked ? plan.key : "")
                }
              />
              {editableLabel}
              {!single && plan.ids.size > 0 && (
                <b>
                  {" "}
                  {plan.ids.size}/{selected.length}
                </b>
              )}
            </label>
            <span id="ef-editable-hint">{editableHint}</span>
          </div>
        )}
        <div className="ef-naming">
          <div className="ef-options">
            <b>{l("File name", "文件名")}</b>
            <label>
              <input
                type="checkbox"
                {...key("experiment")}
                disabled={!workspace.experiment_hierarchy?.name || !!custom.trim()}
              />
              {l("Experiment", "实验")}
            </label>
            <label>
              <input
                type="checkbox"
                {...key("specimen")}
                disabled={
                  !workspace.experiment_hierarchy?.nodes.some(
                    (n) => n.kind === "specimen",
                  ) || !!custom.trim()
                }
              />
              {l("Specimen", "标本")}
            </label>
            <label>
              <input
                type="checkbox"
                {...key("well")}
                disabled={!samples.some((s) => s.location?.well) || !!custom.trim()}
              />
              {l("Well", "孔号")}
            </label>
            <label>
              <input
                type="checkbox"
                {...key("date")}
                disabled={!fields?.some((f) => f.date) || !!custom.trim()}
              />
              {l("Date", "采集日期")}
            </label>
            {!single && (
              <label>
                <input type="checkbox" {...key("folders")} />
                {l("Group folders", "层级目录")}
              </label>
            )}
            {single && (
              <input
                type="text"
                placeholder={l("Custom name", "自定义名称")}
                aria-label={l("Custom name", "自定义名称")}
                maxLength={240}
                value={custom}
                onChange={(e) => rename(e.target.value)}
              />
            )}
            {!!options.length && !custom.trim() && (
              <div className="ef-name-trigger">
                <label>
                  <input type="checkbox" name="fileKeywords"
                    checked={useNames && !!keywords.length}
                    disabled={!fields || (!keywords.length && !availableNames.length)}
                    onChange={e => {
                      if (!keywords.length) editNames(true);
                      else enableNames(e.target.checked);
                    }}
                  />
                  {l("Keywords", "关键字")}
                </label>
                <button type="button" data-choose-keywords="" aria-haspopup="dialog"
                  disabled={!fields || !selected.length || (!keywords.length && !availableNames.length)}
                  onClick={() => editNames(true)}>
                  {l("Select keywords", "选择关键字")}{keywords.length ? " · " + activeNames.length : ""}…
                </button>
                {useNames && activeNames.length < keywords.length && (
                  <span className="ef-paused">{keywords.length - activeNames.length} {l("without values", "项无值")}</span>
                )}
              </div>
            )}
          </div>
        </div>

        {picker.showDirectoryPicker && !single && (
          <div className="ef-destination">
            <button type="button" onClick={chooseFolder}>
              <FolderOpen size={13} />
              {l("Folder…", "文件夹…")}
            </button>
            <span title={folder?.name}>
              {folder?.name ?? l("ZIP download", "下载 ZIP")}
            </span>
            {folder && (
              <>
                <small title={l(
                  "Skip existing files and names reserved for other samples. Check marks show the saved paths.",
                  "跳过已有文件和其他样本的预留文件名。打勾的行显示实际保存路径。",
                )}>
                  {l("Number duplicates automatically", "重名自动加序号")}
                </small>
                <button type="button" onClick={() => setFolder(undefined)}>
                  {l("Use ZIP", "改用 ZIP")}
                </button>
              </>
            )}
          </div>
        )}
        <div className="ef-files">
          <table>
            <thead>
              <tr>
                <th>
                  {!single && (
                    <input
                      type="checkbox"
                      aria-label={l("Select all", "全选")}
                      checked={allSelected}
                      ref={(el) => {
                        if (el)
                          el.indeterminate = !!selected.length && !allSelected;
                      }}
                      disabled={rows.every(
                        (r) => !r.scope.count || saved.has(r.s.id),
                      )}
                      onChange={(e) =>
                        skip(e.target.checked ? [] : samples.map((s) => s.id))
                      }
                    />
                  )}
                </th>
                <th>{l("Sample", "样本")}</th>
                <th>{l("Population", "群体")}</th>
                <th>{l("Events", "事件数")}</th>
                <th>{l("Output", "输出")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ s, path, scope, g }, index) => {
                const tag = repeatedNames.has(s.name)
                  ? "#" + (index + 1) + (s.location?.well ? " · " + s.location.well : "")
                  : "";
                // In a partially written folder the active choice can change.
                // Resolve completed rows by their own gate, not the next export.
                const match = scope.id && s.gates.find(g => g.id === scope.id);
                const pathLabel = match ? gates.get(gateKey(s, match, single)) : undefined;
                const rowLabel = tag ? tag + " · " + s.name : s.name;
                return <tr
                  key={s.id} data-export-sample={s.id}
                  className={
                    saved.has(s.id)
                      ? "ef-done"
                      : scope.error || scope.fallback
                        ? "ef-warn"
                        : ""
                  }
                >
                  <td>
                    {!single && (
                      <input
                        aria-label={rowLabel}
                        type="checkbox"
                        checked={namePlan.paths.has(s.id)}
                        disabled={!scope.count || saved.has(s.id)}
                        onChange={(e) =>
                          skip(
                            e.target.checked
                              ? excluded.filter((id) => id !== s.id)
                              : [...excluded, s.id],
                          )
                        }
                      />
                    )}
                  </td>
                  <td title={rowLabel}>
                    {tag && <span className="ef-tube">{tag}</span>}
                    {plan.reason === "size" && plan.oversized.has(s.id) && (
                      <b className="ef-warn" title={editableHint}>
                        &gt;128 MiB{" "}
                      </b>
                    )}
                    {(saved.get(s.id)?.editable ??
                      (editable && plan.ids.has(s.id))) && (
                      <b className="ef-raw-tag" title={editableLabel}>
                        {l("+raw", "+原始值")}
                      </b>
                    )}
                    {s.name}
                    {(saved.get(s.id)?.post ?? (!raw && include && g))
                      ? " *"
                      : ""}
                  </td>
                  <td title={pathLabel}>
                    {scope.fallback
                      ? warnings[scope.reason] + " → " + l("All", "全部")
                      : scope.error
                        ? warnings[scope.error]
                        : pathLabel ?? l("All events", "全部事件")}
                  </td>
                  <td>{scope.count.toLocaleString("en-US")}</td>
                  <td title={saved.get(s.id)?.path ?? path}>
                    {saved.has(s.id)
                      ? "✓ " + saved.get(s.id)?.path
                      : !namePlan.paths.has(s.id)
                        ? l("Skip", "跳过")
                        : path}
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
        {!!scopeKey && (
          <div className="ef-guard">
            <label className="ef-review">
              <input
                type="checkbox"
                checked={consent === scopeKey}
                onChange={(e) => confirmScope(e.target.checked ? scopeKey : "")}
              />
              {l(
                expanded.length === 1
                  ? "Confirm all events for 1 sample with a missing or empty gate"
                  : `Confirm all events for ${expanded.length} samples with missing or empty gates`,
                `确认缺门或空门的 ${expanded.length} 个样本导出全部事件`,
              )}
              {" · " +
                expanded
                  .reduce((sum, r) => sum + r.scope.count, 0)
                  .toLocaleString("en-US")}
            </label>
            {!single && (
              <button
                type="button"
                onClick={() =>
                  skip([...excluded, ...expanded.map((r) => r.s.id)])
                }
              >
                {l(expanded.length === 1 ? "Skip this sample" : "Skip these samples", "跳过这些样本")}
              </button>
            )}
          </div>
        )}
      </fieldset>
      {(error || failed) && <p role="alert">{error || failed}</p>}
      <footer>
        <span role="status">
          {progress || (!fields ? l("Loading…", "读取中…") : summary)}
        </span>
        <button onClick={dismiss} className="secondary">
          {saved.size && !busy ? l("Close", "关闭") : l("Cancel", "取消")}
        </button>
        {single && picker.showSaveFilePicker && (
          <button
            className="secondary ef-saveas"
            disabled={!canSave}
            onClick={() => void save(true)}
          >
            <Save size={13} />
            {l("Save as…", "另存为…")}
          </button>
        )}
        <button disabled={!canSave} onClick={() => void save()}>
          {folder ? <FolderOpen size={13} /> : <Download size={13} />}
          {l("Export", "导出")}
        </button>
      </footer>
    </dialog>
    {editingNames && <ExportKeywordDialog
      label={l}
      options={availableNames}
      selected={keywords}
      samples={selected.map(row => row.s)}
      first={prefs.first}
      coverage={namePlan.coverage}
      preview={(keys, first) => planNames(keys, first).paths}
      apply={(keys, first) => {
        setPrefs(p => ({ ...p, first }));
        setKeywords(keys);
        enableNames(!!keys.length);
        editNames(false);
      }}
      close={() => editNames(false)}
    />}
  </>);
}
