import { ownerKey, type Destination } from "./work-list";
import { useSampleLots } from "./SampleLots";
import { planWithLots } from "./sample-lots";
import { useNamePrefixes } from "./name-prefixes";
import { canCopyMatrix } from "./compensation-tree";
import type { NextSettings } from "./plate-plans";
import { publishedGroups } from "./compensation-inheritance";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FilePlus2, Plus, Trash2, X } from "lucide-react";
import { useI18n } from "./i18n";
import { exportTemplate, pasteSampleEvents } from "./bridge";
import { useMatrixImport } from "./MatrixImportReview";
import { afterFilling, maxRows, plannedIssue, suggestedSpecimen } from "./plate-plans";
import { canCopyEvents, type BlankRow, type BlankAction } from "./blank-sample";
import {
  duplicateNames, duplicateRows, fileSample, keywordMap, proposedNames, readDuplicateSources,
  replaceRows, reservedField, type DuplicateSource,
} from "./blank-planning";
import { mergeDestinations } from "./merge-target";
import type { Workspace } from "./types";
import type { PlateRun } from "./PlateWorkList";
import { maxTemplateBytes, parseTemplateFile, type AnalysisTemplate } from "./template-file";
import { maxKeys, maxNote, maxValue } from "./sample-annotations";
import "./styles/BlankDialog.css";

type Props = {
  plateLabels?: ReadonlyMap<string,string>;
  action: BlankAction;
  controlChannels?:string[];
  afterNext?: (target:string, options:NextSettings)=>void;
  workspace: Workspace;
  rows: BlankRow[];
  run: PlateRun;
  busy: boolean;
  close: () => void;
  validate: (rows: BlankRow[]) => void;
  replace: (rows: BlankRow[], filled?: BlankRow[], next?: Workspace) => void;
};
export default function BlankDialog(props: Props) {
  const { locale, diagnostic } = useI18n();
  const l = (en: string, zh: string) => (locale === "zh-CN" ? zh : en);
  const { action: a, workspace: w, rows } = useRef(props).current;
  const { busy, close, replace, run } = props;
  const { specimens, groups } = mergeDestinations(w);
  const duplicating = a.kind === "duplicate";
  const sourceIds = a.sources ?? (a.source ? [a.source] : []);
  const node = w.experiment_hierarchy?.nodes.find((n) =>
    a.node ? n.id === a.node : duplicating && n.kind === "specimen" && n.sample_ids.includes(sourceIds[0]),
  );
  const src = duplicating ? undefined : w.samples.find((s) => s.id === a.source);
  const initial = rows.find((r) => r.id === a.id);
  const creating = duplicating || a.kind === "new" || a.kind === "load",
    loading = a.kind === "load";
  const editing = creating || a.kind === "edit",
    removing = a.kind === "remove";
  const addingFile = a.kind === "import",
    pasteEvents = a.kind === "pasteEvents",
    filling = addingFile || pasteEvents;
  const original = creating ? undefined : initial;
  const workImport = loading ? a.workImport : undefined;
  const target = workImport?.destination;
  // Offer planned-only owners too. The group key disambiguates identical
  // specimen names, and selecting one never carries metadata from a row.
  const plannedOwners = useMemo(() => {
    const choices = new Map<string, Destination>();
    if (workImport) for (const row of rows) {
      if (!row.specimen_name) continue;
      choices.set("p:" + ownerKey(row), {
        specimen_name: row.specimen_name,
        ...(row.parent_id ? { parent_id: row.parent_id } : {}),
      });
    }
    return choices;
  }, [workImport, rows]);
  const previous = original?.id;
  const other = rows.filter((r) => r.id !== previous);
  const [placement, move] = useState(() => {
    if (target === null) return "";
    if (target?.specimen_id) return "s:" + target.specimen_id;
    if (target?.specimen_name) return "p:" + ownerKey(target);
    if (initial?.specimen_id) return "s:" + initial.specimen_id;
    if (initial?.specimen_name) return "g:" + (initial.parent_id ?? "");
    return node?.kind === "specimen" ? "s:" + node.id : "g:" + (node?.id ?? "");
  });
  const plannedOwner = plannedOwners.get(placement);
  const owner = plannedOwner ? plannedOwner.parent_id ?? "" : placement.slice(2);
  const newSpecimen = placement.startsWith("g:");
  const defaults = useNamePrefixes(l);
  const [specimen, renameSpecimen] = useState(
    () => initial?.specimen_name ?? suggestedSpecimen(w, rows, defaults.specimen, owner || undefined),
  );
  const dest = plannedOwner ?? (newSpecimen
    ? { specimen_name: specimen.trim(), ...(owner ? { parent_id: owner } : {}) }
    : { specimen_id: owner });
  const follow=a.follow ?? original?.follow;
  const from=follow && w.samples.find(s=>s.id===follow.source);
  const [matrix, selectMatrix]=useState(!!follow?.matrix);
  const [report, selectReport]=useState(!!follow?.report);
  const [inherit, setInherit] = useState(!follow?.skipGroup);
  const authority = filling && !props.controlChannels ? publishedGroups(w).forPlacement(dest) : undefined;
  const [baseName, setName] = useState(
    () => original?.name ?? proposedNames(w, rows, dest, initial?.name ?? defaults.sample, 1)[0],
  );
  const [prefix, setPrefix] = useState(defaults.sample);
  const [pairs, keys] = useState<string[][]>(() => Object.entries(initial?.keywords ?? {}));
  const [note, setNote] = useState(original?.note ?? "");
  const [copyNotes, setCopyNotes] = useState(false);
  const sourceNotes = useMemo(() => {
    if (!duplicating) return [];
    const notes = new Map(w.samples.map(s => [s.id, s.annotations?.note ?? ""]));
    return sourceIds.map(id => notes.get(id) ?? "");
  }, [duplicating, w, a]);
  const invalidNote = note.length > maxNote || note.includes("\0");
  const [file, choose] = useState<File>();
  const [entries, accept] = useState<AnalysisTemplate[]>([]);
  const [choice, selectSource] = useState(-1);
  const templates = useMemo(() => choice < 0 ? entries : entries.slice(choice, choice + 1), [entries, choice]);
  const [useKeywords, withKeywords] = useState(duplicating);
  const [copies, setCopies] = useState("1");
  const [sources, setSources] = useState<DuplicateSource[]>([]);
  const [edited, setEdited] = useState<Record<number, string>>({});
  const [page, setPage] = useState(0);
  const [template, setTemplate] = useState<AnalysisTemplate | undefined>(
    a.kind === "pasteAnalysis" ? undefined : initial?.template,
  );
  const [applyTemplate, apply] = useState(true);
  const [pending, wait] = useState(false),
    [failure, fail] = useState("");
  const [reading, read] = useState(duplicating || (!!a.source && !pasteEvents));
  const dialog = useRef<HTMLDialogElement>(null),
    inFlight = useRef(false);
  const focusKey = useRef(false);
  useLayoutEffect(() => {
    if (focusKey.current) {
      focusKey.current = false;
      dialog.current?.querySelectorAll<HTMLInputElement>(".bs-key")[pairs.length - 1]?.focus();
    }
  }, [pairs.length]);
  const stale = w !== props.workspace || rows !== props.rows;
  const locked = pending || busy || stale;
  const lotPlan = a.kind === "new";
  const lotInput=useSampleLots(locale==="zh-CN",lotPlan,locked||reading);
  const matrices = useMatrixImport(stale);
  const [id] = useState(() => crypto.randomUUID());
  useLayoutEffect(() => {
    if (duplicating && !reading) {
      const field = dialog.current?.querySelector<HTMLInputElement>(".bs-count");
      field?.focus();
      field?.select();
    }
  }, [duplicating, reading]);
  const title = {
    duplicate: l("Duplicate samples", "创建样本副本"),
    new: l("New sample", "新建样本"),
    load: l("New from template", "从模板新建样本"),
    import: l("Import FCS file", "导入 FCS 文件"),
    edit: l("Edit blank sample", "编辑空样本"),
    remove: l("Delete blank sample", "删除空样本"),
    pasteEvents: l("Paste events", "粘贴事件"),
    pasteAnalysis: l("Paste analysis", "粘贴分析模板"),
  }[a.kind];
  const actionLabel = removing
    ? l("Delete", "删除")
    : creating
      ? l("Create", "新建")
      : addingFile
        ? l("Import", "导入")
        : filling || a.kind === "pasteAnalysis"
          ? l("Paste", "粘贴")
          : l("Save", "保存");
  const err = (e: unknown) => diagnostic(e instanceof Error ? e.message : String(e));
  const templateError = l(
    "Check the CytoGlint template file and channel labels.",
    "请核对 CytoGlint 模板文件和通道标记。",
  );
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    const field = d.querySelector<HTMLInputElement>(".bs-name, .bs-file");
    field?.focus();
    if (field?.type === "text") field.select();
    let active = true;
    if (duplicating) {
      void readDuplicateSources(w, sourceIds, exportTemplate, () => !active, props.plateLabels)
        .then((items) => {
          if (active) setSources(items);
        })
        .catch((e) => {
          if (active) {
            const message = err(e);
            fail(locale === "zh-CN" && !/[\u4e00-\u9fff]/.test(message)
              ? "无法读取副本，请核对来源样本、对照关联和图。"
              : message);
          }
        })
        .finally(() => {
          if (active) read(false);
        });
    } else if (a.source && !pasteEvents) {
      void exportTemplate(a.source, a.plot)
        .then((t) => {
          if (!active) return;
          setTemplate(fileSample(t, false).template);
        })
        .catch((e) => {
          if (active) fail(err(e));
        })
        .finally(() => {
          if (active) read(false);
        });
    }
    return () => {
      active = false;
      d.close();
    };
  }, []);
  const selected = specimens.find((s) => s.node.id === owner);
  const group = groups.find((g) => g.node.id === owner);
  const groupNames = new Map(groups.map(g => [g.node.id, g.path]));
  const plannedPath = (d: Destination) => [groupNames.get(d.parent_id ?? ""), d.specimen_name].filter(Boolean).join(" / ");
  const titlePath = plannedOwner ? plannedPath(plannedOwner)
    : newSpecimen ? [group?.path, specimen].filter(Boolean).join(" / ") : selected?.path;
  const keywords = keywordMap(pairs);
  const controls = !duplicating && !!a.source && (!src || (pasteEvents && !canCopyEvents(src, w)));
  const malformed =
    (a.id && !initial) ||
    (!creating && !original) ||
    (a.node && !node) ||
    controls ||
    (pasteEvents && !src);
  const missingOwner = newSpecimen || plannedOwner ? owner && !group : !selected;
  const multiplicity = Number(copies);
  const width = duplicating ? sourceIds.length : templates.length;
  const maxCopies = Math.floor((maxRows - other.length) / Math.max(1, width));
  const badCount = (duplicating || loading) && width > 0 &&
    (!/^\d+$/.test(copies) || multiplicity < 1 || multiplicity > maxCopies);
  const total = badCount ? 0 : width * multiplicity;
  const many = loading && total > 1;
  const availableKeywords = sources.reduce((n, source) => n + Object.keys(source.keywords).length, 0);
  const excluded = sources.reduce((n, source) => n + source.excluded, 0);
  const attachments = useMemo(() => templates.map(t => fileSample(t, useKeywords)), [templates, useKeywords]);
  // The 1 MiB project settings limit includes every replica's editable values.
  // Check their size before materializing thousands of rows and serializing.
  const keywordBytes = useMemo(() => {
    if (!useKeywords) return 0;
    const encoder = new TextEncoder();
    return (duplicating ? sources : attachments).reduce((sum, s) =>
      sum + (s.keywords ? encoder.encode(JSON.stringify(s.keywords)).length : 0), 0);
  }, [useKeywords, duplicating, sources, attachments]);
  const noteBytes = useMemo(() => copyNotes
    ? new TextEncoder().encode(JSON.stringify(sourceNotes)).length : 0, [copyNotes, sourceNotes]);
  const oversized = (keywordBytes + noteBytes) * multiplicity > 1024 * 1024;
  const names = badCount || oversized ? [] : duplicating
    ? duplicateNames(w, other, dest, sources.map(s => s.name), multiplicity)
    : many ? proposedNames(w, other, dest, prefix, total) : [baseName.trim()];
  const planned: BlankRow[] = duplicating
    ? names.length ? duplicateRows(sources, dest, names.map((name, i) => edited[i] ?? name), id, useKeywords, copyNotes ? sourceNotes : undefined) : []
    : names.map((name, i) => {
        const copy = attachments.length ? attachments[i % attachments.length] : undefined;
        const analysis = loading ? copy?.template : template;
        const values = loading ? copy?.keywords : keywords;
        return {
          id: previous ?? (i ? id + "-" + i : id),
          name,
          ...dest,
          ...(original?.location ? { location: original.location } : { unplaced: true as const }),
          ...(note ? { note } : {}),
          ...(analysis && applyTemplate ? { template: analysis } : {}),
          ...(follow ? { follow:{...follow,matrix,report} } : {}),
          ...(original?.plannedMatrix ? {plannedMatrix:original.plannedMatrix} : {}),
          ...(values && Object.keys(values).length ? { keywords: { ...values } } : {}),
        };
      });
  const size = 30;
  const start = page * size;
  const readIssue = duplicating && !sources.length;
  const countIssue = badCount
    ? maxCopies < 1 ? l("Maximum of 4,096 pending samples.", "最多可预排 4,096 个样本。")
      : l("Copies per sample", "每管副本数") + " · 1–" + maxCopies
    : oversized && copyNotes ? l("Notes and keywords exceed 1 MiB. Reduce copies or omit fields.", "备注和关键字超过 1 MiB，请减少副本或取消勾选。")
    : oversized ? l("Keywords exceed 1 MiB. Reduce copies or omit keywords.", "关键字超过 1 MiB，请减少副本或取消勾选。")
    : "";
  const reservedKey = planned.flatMap((r) => Object.keys(r.keywords ?? {})).find(reservedField);
  function planIssue() {
    if (stale) return l("Reopen after the project changes.", "项目已更改，请重新打开。");
    if (malformed) return l("Source or destination unavailable.", "来源或目标不可用。");
    if (removing || readIssue) return "";
    if (countIssue) return countIssue;
    if (invalidNote) return l("Use up to 4,096 characters without nulls.", "备注限 4,096 个字符，不能包含空字符。");
    if (missingOwner) return l("Choose a specimen or group.", "请选择标本或组。");
    if (!duplicating && !(many ? prefix : baseName).trim()) return l("Enter a name.", "请输入样本名。");
    if (!keywords) return l("Check keyword names and values.", "请检查关键字名称和值。");
    if (reservedKey) return reservedKey + " · " + l("Reserved field. Choose a different name.", "保留字段，请更换名称。");
    return plannedIssue(w, planned, l, other, true);
  }
  const issue = planIssue();
  const fileMissing = loading ? !templates.length : addingFile ? !file : false;
  const missingTemplate = duplicating ? readIssue : !!a.source && !pasteEvents && !template;
  const disabled = locked || reading || fileMissing || !!issue || missingTemplate;
  const warning = issue || failure || (readIssue && !reading ? l("Source unavailable.", "来源不可用。") : "");
  function dismiss() {
    if (!busy && !inFlight.current) close();
  }
  async function pick(f?: File) {
    if (locked || reading) return;
    choose(undefined);
    fail("");
    accept([]);
    setCopies("1");
    setPage(0);
    if (!f) return;
    if (addingFile) {
      if (!f.size || !f.name.toLowerCase().endsWith(".fcs"))
        return fail(l("Choose a nonempty FCS file.", "请选择有内容的 FCS 文件。"));
      choose(f);
      return;
    }
    read(true);
    try {
      if (f.size > maxTemplateBytes) throw Error("1.9 MB");
      const list = parseTemplateFile(await f.text());
      if (list.length > maxRows || list.some((t) => !t.labels)) throw Error(templateError);
      accept(list);
      if (workImport) {
        selectSource(0);
        withKeywords(true);
      }
      choose(f);
      setPrefix(defaults.sample);
    } catch (e) {
      fail(
        e instanceof Error && e.message === "1.9 MB"
          ? l("Template limit is 1.9 MB.", "模板最大为 1.9 MB。")
          : templateError,
      );
    } finally {
      read(false);
    }
  }
  async function save() {
    if (disabled || inFlight.current) return;
    inFlight.current = true;
    wait(true);
    fail("");
    try {
      if (filling) {
        // Follow-up reviews are UI metadata and never part of a data import.
        const {follow:review,plannedMatrix,...empty} = planned[0];
        const slot=props.controlChannels?{...empty,control_parameters:props.controlChannels}:empty;
        const commit = pasteEvents ? () => pasteSampleEvents(src!.id,slot,!!props.controlChannels || (!!authority&&!inherit))
          : await matrices.check({
            files:[file!], parent_id:null, paths:[[]],
            planned:[plannedMatrix ? {...slot,plannedMatrix} : slot],
            ...(props.controlChannels || (authority&&!inherit) ? {skip_inheritance:true} : {}),
          });
        if (!commit) return;
        let target:string|undefined;
        let reason = "";
        const ok = await run(async () => {
          try {
            const next = await commit();
            const added=next.samples.filter(s=>!w.samples.some(old=>old.id===s.id));
            if(added.length===1)target=added[0].id;
            replace(afterFilling(rows, [slot], next), [slot], next);
            return next;
          } catch (e) {
            reason = err(e);
            throw e;
          }
        });
        if (!ok) {
          fail(reason || l("Unable to fill the sample.", "无法填入样本。"));
          return;
        }
        if(target&&review&&from&&(review.matrix||review.report)){
          props.afterNext?.(target,review);
        }
      } else {
        const rowsToSave = lotPlan && lotInput.available ? planned.map(row=>planWithLots(row,lotInput.lots,locale==="zh-CN")) : planned;
        if (workImport) workImport.insert(rowsToSave);
        else {
          const next = replaceRows(rows, previous, removing ? [] : rowsToSave);
          if (!removing) props.validate(next);
          replace(next);
        }
      }
      close();
    } catch (e) {
      fail(err(e));
    } finally {
      matrices.discard();
      inFlight.current = false;
      wait(false);
    }
  }
  function updatePair(index: number, column: number, value: string) {
    keys((existing) =>
      existing.map((pair, i) => (i === index ? pair.map((v, j) => (j === column ? value : v)) : pair)),
    );
    fail("");
  }
  const summary = (entry: AnalysisTemplate) =>
    entry.plots.length +
    l(" plots", " 图") +
    " · " +
    entry.gates.length +
    l(" gates", " 门") +
    (entry.post_gain ? l(" · post-gain", " · 含后增益") : "");
  return createPortal(
    <dialog
      ref={dialog}
      className={"ff-preferences blank-dialog" + (duplicating ? " bs-duplicate" : "")}
      aria-labelledby="blank-title"
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.repeat && !e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void save();
        }
      }}
    >
      <header>
        <strong id="blank-title">
          <FilePlus2 size={14} />
          {title}
        </strong>
        <span>{original?.location && (props.plateLabels?.get(original.location.plate) ?? original.location.plate) + " · " + original.location.well}</span>
        <button disabled={busy || pending} aria-label={l("Close", "关闭")} onClick={dismiss}>
          <X size={14} />
        </button>
      </header>
      {lotPlan && lotInput.available && lotInput.selector}
      <fieldset disabled={locked || reading} className="bs-settings">
        {editing ? (
          <>
            <label>
              {l("Destination", "目标")}
              <select
                className="bs-dest"
                value={placement}
                onChange={(e) => {
                  const v = e.target.value;
                  move(v);
                  fail("");
                  if (v.startsWith("g:"))
                    renameSpecimen(suggestedSpecimen(w, other, defaults.specimen, v.slice(2) || undefined));
                }}
              >
                {missingOwner && (
                  <option value={placement} disabled>
                    {placement ? l("Unavailable", "不可用") : l("Choose specimen…","选择标本…")}
                  </option>
                )}
                {[...plannedOwners].map(([key, d])=>(
                  <option key={key} value={key}>{plannedPath(d)} · {l("Planned","预排")}</option>
                ))}
                {specimens.map((s) => (
                  <option key={s.node.id} value={"s:" + s.node.id}>
                    {s.path}
                  </option>
                ))}
                <option value="g:">{l("+ New specimen", "+ 新建标本")}</option>
                {groups.map((g) => (
                  <option key={g.node.id} value={"g:" + g.node.id}>
                    {g.path} / {l("+ New specimen", "+ 新建标本")}
                  </option>
                ))}
              </select>
            </label>
            {newSpecimen && (
              <label>
                {l("Specimen", "标本")}
                <input
                  className="bs-specimen"
                  maxLength={32}
                  value={specimen}
                  onChange={(e) => {
                    renameSpecimen(e.target.value);
                    fail("");
                  }}
                />
              </label>
            )}
            {!duplicating && <label>
              {many ? l("Prefix", "前缀") : l("Sample name", "样本名")}
              <input
                type="text"
                className="bs-name"
                maxLength={many ? 110 : 120}
                value={many ? prefix : baseName}
                onChange={(e) => {
                  if (many) setPrefix(e.target.value);
                  else {
                    setName(e.target.value);
                    if (loading) setPrefix(e.target.value);
                  }
                  fail("");
                }}
              />
            </label>}
          </>
        ) : (
          <div className="bs-overview">
            <b>{original?.name}</b>
            <span>{titlePath}</span>
          </div>
        )}
        {src && (
          <div className="bs-source">
            <span>{l("From", "来自")}</span>
            <strong>{src.display_name ?? src.name}</strong>
            {pasteEvents && (
              <span>
                {src.events.toLocaleString()} {l("events", "事件")}
              </span>
            )}
          </div>
        )}
        {(loading || addingFile) && (
          <label>
            {loading ? l("Template", "模板") : l("FCS file", "FCS 文件")}
            <span className="bs-picker" title={file?.name}>
              <span>{l("Choose file…", "选择文件…")}</span>
              <span>{file?.name ?? l("None selected", "未选择")}</span>
              <input
                aria-label={loading ? l("Template file", "模板文件") : l("FCS file", "FCS 文件")}
                className="bs-file"
                type="file"
                accept={addingFile ? ".fcs" : ".json"}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  void pick(f);
                }}
              />
            </span>
          </label>
        )}
        {workImport && entries.length > 1 && (
          <label>
            {l("Source","来源")}
            <select className="bs-template-source" value={choice} onChange={e=>{
              selectSource(Number(e.target.value));
              setPage(0);
              fail("");
            }}>
              {entries.map((entry,i)=>
                <option key={i} value={i}>{i+1} · {entry.plots[0]?.name} · {summary(entry)}</option>)}
              <option value={-1}>{l("All samples","全部样本")} · {entries.length}</option>
            </select>
          </label>
        )}
        {(duplicating || (loading && templates.length > 0)) && !readIssue && (
          <label>
            {workImport && choice >= 0 ? l("Replicates","重复份数") : l("Copies each", "每管副本数")}
            <input className="bs-count" type="number" min="1" max={Math.max(1, maxCopies)} step="1"
              value={copies} onChange={e => {
                setCopies(e.target.value);
                setPage(0);
                fail("");
              }} />
          </label>
        )}
        {((loading && templates.some(t => t.version === 3)) || (duplicating && availableKeywords > 0)) && (
          <label className="bs-check">
            <input className="bs-keywords" type="checkbox" checked={useKeywords}
              onChange={e => {withKeywords(e.target.checked); fail("");}} />
            {l("Include user keywords", "带入自定义关键字")}
            {duplicating && " · " + availableKeywords}
          </label>
        )}
        {duplicating && sourceNotes.some(Boolean) && (
          <label className="bs-check">
            <input className="bs-copy-notes" type="checkbox" checked={copyNotes}
              onChange={e => {setCopyNotes(e.target.checked); fail("");}} />
            {l("Copy notes", "复制备注")}
          </label>
        )}
        {duplicating && excluded > 0 && (
          <small>{l("Fields skipped", "已略过字段")} · {excluded}</small>
        )}
        {((duplicating && sources.length) || (loading && templates.length)) && planned.length > 0 ? (
          <>
            {duplicating && <div className="bs-copy-row bs-copy-head">
              <span>{l("Source", "来源")}</span>
              <span>{l("New sample", "新样本名")}</span>
              <span>{l("Plots / Gates", "图 / 门")}</span>
            </div>}
            <div className="bs-scroll" key={page}>
              {planned.slice(start, start + size).map((row, offset) => {
                const i = start + offset;
                if (!duplicating) return (
                  <div className="bs-member" key={row.id}>
                    <b>{row.name}</b>
                    <span>{summary(row.template!)}</span>
                  </div>
                );
                const source = sources[i % sources.length];
                return (
                  <div className="bs-copy-row" key={row.id}>
                    <span title={source.name + " · " + source.origin}>
                      <strong>{source.name}</strong><small>{source.origin}</small>
                    </span>
                    <input className="bs-duplicate-name" maxLength={120}
                      aria-label={l("New sample", "新样本名") + " " + (i + 1)}
                      value={edited[i] ?? names[i]} onChange={e => {
                        setEdited({...edited, [i]: e.target.value});
                        fail("");
                      }} />
                    <span title={row.template ? summary(row.template) : undefined}>
                      {row.template?.plots.length ?? 0} / {row.template?.gates.length ?? 0}
                      {row.template?.post_gain && <small>{l("post-gain", "后增益")}</small>}
                    </span>
                  </div>
                );
              })}
            </div>
            {planned.length > size && (
              <div className="bs-member">
                <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>{l("Previous", "上一页")}</button>
                <span>{start + 1}–{Math.min(start + size, planned.length)} / {planned.length}</span>
                <button type="button" disabled={start + size >= planned.length} onClick={() => setPage(page + 1)}>{l("Next", "下一页")}</button>
              </div>
            )}
          </>
        ) : null}
        {!loading && template && !removing && (
          <div className="bs-member">
            {a.kind === "pasteAnalysis" ? (
              <b>{l("Replace analysis", "替换分析")}</b>
            ) : (
              <label className="bs-check">
                <input
                  type="checkbox"
                  checked={applyTemplate}
                  onChange={(e) => {
                    apply(e.target.checked);
                    fail("");
                  }}
                />
                {filling ? l("Apply template", "套用模板") : l("Keep template", "保留模板")}
              </label>
            )}
            <span>{summary(template)}</span>
          </div>
        )}
        {(filling || (editing && !loading && !duplicating)) && (
          <div className="bs-note">
            <span>
              <label htmlFor="bs-sample-note">{l("Sample notes", "样本备注")}</label>
              {note.length >= maxNote * .9 && <small>{note.length} / {maxNote}</small>}
              {creating && initial?.note && !note && (
                <button type="button" className="bs-copy-note"
                  onClick={() => {setNote(initial.note!); fail("");}}>
                  {l("Copy notes", "复制备注")}
                </button>
              )}
            </span>
            <textarea id="bs-sample-note" rows={2} value={note} aria-invalid={invalidNote}
              onChange={e => {setNote(e.target.value); fail("");}} />
          </div>
        )}
        {editing && !loading && !duplicating && (
          <div className="bs-keys">
            <div className="bs-member">
              <b>
                {l("Keywords", "关键字")} · {pairs.length}
              </b>
              <button
                type="button"
                className="bs-key-add"
                disabled={pairs.length >= maxKeys}
                onClick={() => {
                  focusKey.current = true;
                  keys([...pairs, ["", ""]]);
                }}
              >
                <Plus size={12} />
                {l("Add", "添加")}
              </button>
            </div>
            {pairs.length > 0 && (
              <div className="bs-scroll">
                {pairs.map(([key, v], i) => (
                  <div className="bs-pair" key={i}>
                    <input
                      aria-label={l("Keyword", "关键字") + " " + (i + 1)}
                      placeholder={l("Name", "名称")}
                      maxLength={80}
                      className="bs-key"
                      value={key}
                      onChange={(e) => updatePair(i, 0, e.target.value)}
                    />
                    <input
                      aria-label={l("Value", "值") + " " + (i + 1)}
                      placeholder={l("Value", "值")}
                      maxLength={maxValue}
                      className="bs-value"
                      value={v}
                      onChange={(e) => updatePair(i, 1, e.target.value)}
                    />
                    <button
                      aria-label={l("Remove keyword", "移除关键字") + " " + (i + 1)}
                      onClick={() => keys(pairs.filter((_, j) => j !== i))}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {original?.plannedMatrix && !removing && <span className="bs-member">
          {pasteEvents?l("Paste raw events without the template matrix.","粘贴原始事件，不使用模板矩阵。"):
            l("Review matrix on FCS import","导入 FCS 时核对矩阵")} · {original.plannedMatrix.parameters.length} × {original.plannedMatrix.parameters.length}
        </span>}
        {follow && !removing && (follow.matrix || follow.report) &&
          <div className="bs-next">
            <span>{from
              ? l("Review after import","导入后核对") + " · " + (from.display_name??from.name)
              : l("Source missing. Matrix and report unavailable.","来源已缺失，补偿和报告不可用。")}</span>
            {follow.matrix && <label className="bs-check">
              <input type="checkbox" data-next-matrix="" disabled={!canCopyMatrix(from)}
                checked={matrix&&canCopyMatrix(from)} onChange={e=>selectMatrix(e.target.checked)} />
              {l("Compensation","补偿")}{from&&!canCopyMatrix(from)&&l(" unavailable","不可用")}
            </label>}
            {follow.report && <label className="bs-check">
              <input type="checkbox" data-next-report="" disabled={!from}
                checked={report&&!!from} onChange={e=>selectReport(e.target.checked)} />
              {l("Report","报告")}
            </label>}
          </div>}
        {authority && <label className="bs-inherit">
          <input type="checkbox" data-import-inherit="" checked={inherit}
            onChange={e=>setInherit(e.target.checked)} />
          {l("Link if compatible", "兼容时自动链接")} · {authority.name}
        </label>}
        {filling && pairs.length > 0 && (
          <div className="bs-scroll">
            {pairs.map(([k, v]) => (
              <div className="bs-member" key={k}>
                <b>{k}</b>
                <span>{v}</span>
              </div>
            ))}
          </div>
        )}
      </fieldset>
      <footer>
        <span role={warning ? "alert" : "status"}>
          {warning ||
            (reading || pending
              ? l("Working…", "处理中…")
              : removing
                ? l("Remove this reservation? This cannot be undone.", "确认移除此预排？此操作无法撤销。")
                : pasteEvents
                  ? l("Raw events, without source gates.", "复制原始事件，不带来源门。")
                  : addingFile
                    ? l("One FCS for this sample.", "选择一份 FCS 填入此样本。")
                    : duplicating
                      ? planned.length + l(planned.length === 1 ? " blank sample · no events" : " blank samples · no events", " 个空样本 · 不复制事件")
                    : many
                      ? planned.length + l(" blank samples", " 个空样本")
                      : a.kind === "pasteAnalysis"
                        ? l("No events copied.", "仅复制分析。")
                        : l("Fill later from the tree.", "可稍后在树中导入。"))}
        </span>
        <button className="bs-cancel" disabled={pending || busy} onClick={dismiss}>
          {l("Cancel", "取消")}
        </button>
        <button
          className="bs-confirm bs-save"
          data-remove={removing || undefined}
          disabled={disabled}
          onClick={() => void save()}
        >
          {actionLabel}
        </button>
      </footer>
      {matrices.dialog}
    </dialog>,
    document.body,
  );
}
