import { askConfirmation } from "./ask-confirmation";
import { useSampleLots } from "./SampleLots";
import { planWithLots } from "./sample-lots";
import { useNamePrefixes } from "./name-prefixes";
import { publishedGroups } from "./compensation-inheritance";
import { useState, useEffect, useLayoutEffect, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { ClipboardList, ClipboardPaste, Check, FolderOpen, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { useI18n } from "./i18n";
import { verifyPlateSources, type PlateMapping } from "./plate-template";
import { copyPlateTemplates } from "./plate-template-api";
import { formatFieldValue } from "./display-number";
import { exportTemplate } from "./bridge";
import { useMatrixImport } from "./MatrixImportReview";
import { wellNames, typeLabel, type PlateType, type Direction } from "./plate-view";
import { plateCaption, type PlateInfo } from "./plate-identity";
import { newPlateDraft, newPlateRecords } from "./plate-replication";
import { maxTemplateBytes } from "./template-file";
import { specimenNames } from "./specimen-template";
import { ownerKey } from "./work-list";
import { plateTemplateOwner } from "./plate-template-owner";
import { orderedPlanWells, planNames, planTemplateRows, readPlanTemplates, type PlanFile, type PlanTemplate } from "./plate-plan-template";
import { pastedNames } from "./plate-view-work";
import { mergeDestinations } from "./merge-target";
import type { PlateRun } from "./PlateWorkList";
import {
  afterFilling,
  plannedIssue,
  reassignFile,
  suggestedSpecimen,
  archivePlatePlans,
  type PlatePlans,
  type PlannedWell,
  type PlanAction,
} from "./plate-plans";
import type { Workspace } from "./types";
import { serializePresentation, presentationFor } from "./project-presentation";
import "./styles/PlatePlanDialog.css";

type Props = {
  portal?: Element | null;
  copiedWells?: PlateMapping[];
  workspace: Workspace;
  plans: PlatePlans;
  action: PlanAction;
  onCreated: (rows: PlannedWell[], records?: PlateInfo[]) => void;
  numbers: ReadonlyMap<string,string>;
  plateInfo?: ReadonlyMap<string, PlateInfo>;
  format?: PlateType;
  busy: boolean;
  run: PlateRun;
  close: () => void;
};
const hint = (s: PlannedWell) =>
  s.template ? s.template.plots.length + " / " + s.template.gates.length : "—";
export default function PlatePlanDialog(props: Props) {
  const { locale, diagnostic } = useI18n(),
    zh = locale === "zh-CN";
  const l = (en: string, cn: string) => (zh ? cn : en);
  const { workspace, action, plans: initialPlans, copiedWells } = useRef(props).current;
  const { plans, busy, run, close } = props;
  const { kind, sources, copies } = action;
  const [offset, setOffset] = useState(0);
  const [direction, setDirection] = useState(action.direction);
  const wells = useMemo(() => {
    if (copies) return copies.free.slice(offset, offset + copies.sources.length);
    return kind === "new" ? orderedPlanWells(action.wells, direction) : action.wells;
  }, [action, kind, copies, offset, direction]);
  const [fileKind, setFileKind] = useState<PlanFile | "">("");
  const [upload, setUpload] = useState<{ name: string; choices: PlanTemplate[] }>();
  const [choice, setChoice] = useState(0);
  const [includeFields, setIncludeFields] = useState(false);
  const clip = upload?.choices[choice];
  const specimenFile = fileKind === "specimen";
  const imported = useMemo(() => clip && planTemplateRows(clip, wells.length, includeFields),
    [clip, wells.length, includeFields]);
  const [copyKeywords, withKeywords] = useState(true);
  const hasFields = copies?.sources.some(row => Object.keys(row.keywords ?? {}).length > 0);
  const [creating, mode] = useState(!["list", "import"].includes(kind));
  const [draft] = useState(() => {
    const source = props.plateInfo?.get(action.plate);
    if (kind === "duplicate" && source && props.format && props.plateInfo && plans.identities?.create)
      return newPlateDraft(source, props.format, [...props.plateInfo.keys()], plans.identities.records);
  });
  const [plateId, changeId] = useState(String(draft?.id ?? ""));
  const [plateName, changePlateName] = useState(draft?.name ?? "");
  const [plate, place] = useState(() => {
    if (draft) return draft.plate;
    if (kind !== "duplicate") return action.plate;
    const taken = new Set([
      ...workspace.samples.map((s) => s.location?.plate),
      ...plans.rows.map((r) => r.location.plate),
    ]);
    let index = 2;
    while (taken.has(action.plate + " " + index)) index++;
    return action.plate + " " + index;
  });
  const defaults = useNamePrefixes(l);
  const [prefix, rename] = useState(kind === "new" ? "" : defaults.sample);
  const [sampleNames, setNames] = useState<string[] | undefined>(() => copies?.sources.map(s => s.name));
  const [grid, editGrid] = useState("");
  const [manual, setManual] = useState(() => new Map<string, string>());
  const [sheet, setSheet] = useState<string>();
  const reviewing = sheet !== undefined;
  const pasteOrigin = useRef<HTMLElement | null>(null);
  const previewNames = useMemo(() => sheet === undefined ? undefined :
    pastedNames(sheet, wells.map(well => ({ plate, well }))), [sheet, plate, wells]);
  const [ids] = useState(() => wells.map(() => crypto.randomUUID()));
  const destinations = useMemo(() => mergeDestinations(workspace), [workspace]);
  const { specimens } = destinations;
  const [ownerLabel] = useState(() => sources?.length ? plateTemplateOwner(destinations, props.numbers) : undefined);
  const [selectedSpecimen, chooseSpecimen] = useState(() =>
    copies ? (copies.destination.specimen_id ?? "") : kind === "duplicate"
      ? ""
      : (specimens.find((x) => x.node.sample_ids.includes(workspace.active_id ?? ""))?.node.id ?? ""),
  );
  const newOnly = action.batch || specimenFile || !!draft;
  const specimen = newOnly ? "" : selectedSpecimen;
  const [manualName, changeName] = useState<string>();
  const [defaultName] = useState(() => copies?.destination.specimen_name ??
    suggestedSpecimen(workspace, [...plans.rows, ...(plans.other ?? [])], defaults.specimen));
  const newName = manualName ?? (clip?.name
    ? specimenNames(workspace, [...plans.rows, ...(plans.other ?? [])], undefined, [clip])[0]
    : defaultName);
  const [tubeCount, count] = useState(wells.length);
  const per = specimenFile && clip ? clip.samples.length : tubeCount;
  const [useActive, preferTemplate] = useState(kind === "new" && !!action.withActive);
  const withTemplate = !fileKind && useActive;
  const [inherit, setInherit] = useState(true);
  const [include, includeAnalysis] = useState(true);
  const [selection, select] = useState(
    () =>
      new Set(
        plans.rows
          .filter((r) => r.location.plate === plate && (kind === "list" || wells.includes(r.location.well)))
          .map((r) => r.id),
      ),
  );
  const [files, read] = useState<File[]>([]);
  const [bindings, assign] = useState(new Map<string, number>());
  const [failure, fail] = useState("");
  const [waiting, wait] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null),
    all = useRef<HTMLInputElement>(null);
  const newPlate = draft && creating && newPlateRecords(draft, initialPlans.identities!.records, plateId, plateName, wells, l);
  const stale = workspace !== props.workspace ||
    (draft && creating && (initialPlans.identities?.records !== plans.identities?.records || !plans.identities?.create)) || ((!!copies || !!sources || kind === "new" || kind === "names") && creating &&
    (initialPlans.rows !== plans.rows || initialPlans.other !== plans.other));
  const [sourceCheck, setSourceCheck] = useState<"checking" | "ok" | "changed">(kind === "paste" ? "checking" : "ok");
  useEffect(() => {
    if (kind !== "paste" || !creating || stale) return;
    let live = true;
    void verifyPlateSources(copiedWells ?? [], sources ?? [], copyPlateTemplates).then(
      () => { if (live) setSourceCheck("ok"); },
      () => { if (live) setSourceCheck("changed"); },
    );
    return () => { live = false; };
  }, [kind, creating, stale, sources, copiedWells]);
  const locked = busy || waiting || stale || sourceCheck !== "ok";
  const matrices = useMatrixImport(stale);
  const lotInput=useSampleLots(zh,true,locked);
  const defaultNames = useMemo(() => {
    if (sampleNames) return sampleNames;
    if (kind === "names") return wells.map(() => "");
    if (clip?.name && !prefix.trim()) return wells.map((_, i) => clip.samples[i % clip.samples.length].name!);
    const base = prefix.trim() || defaults.sample;
    const known = new Set<string>();
    if (specimen) {
      const current = new Set(specimens.find((s) => s.node.id === specimen)?.node.sample_ids);
      for (const s of workspace.samples)
        if (current.has(s.id)) known.add((s.display_name ?? s.name).toUpperCase());
      for (const r of [...plans.rows, ...(plans.other ?? [])])
        if (r.specimen_id === specimen) known.add(r.name.toUpperCase());
    }
    let index = 1;
    return wells.map(() => {
      while (known.has((base + " " + index).toUpperCase())) index++;
      return base + " " + index++;
    });
  }, [sampleNames, kind, prefix, clip, defaults.sample, specimen, specimens, workspace, plans.rows, plans.other, wells]);
  const nextNames = useMemo(() => previewNames ?? planNames(wells, defaultNames, manual),
    [previewNames, wells, defaultNames, manual]);
  const sourceRows = useMemo(() => new Map(
    [...workspace.samples, ...initialPlans.rows].map(s => [s.id, s])
  ), [workspace, initialPlans.rows]);
  const proposed = useMemo(
    () =>
      wells.map((well, i): PlannedWell => {
        const label = newName.trim();
        const row: PlannedWell = {
          id: ids[i],
          name: nextNames[i]?.trim() ?? "",
          location: { plate: plate.trim(), well },
          ...imported?.[i],
          ...(specimen
            ? { specimen_id: specimen }
            : { specimen_name: label + (per < wells.length ? " " + (Math.floor(i / per) + 1) : "") }),
        };
        if (copies) {
          const source = copies.sources[i];
          if (copies.destination.parent_id) row.parent_id = copies.destination.parent_id;
          if (source.template) row.template = source.template;
          if (copyKeywords && Object.keys(source.keywords ?? {}).length) row.keywords = { ...source.keywords };
        } else if (sources?.length) row.template = sources[i % sources.length].template;
        return row;
      }),
    [wells, nextNames, plate, newName, specimen, ids, per, sources, copies, copyKeywords, imported],
  );
  const entries = useMemo(() => {
    const order = new Map(wellNames(384, direction).map((name, i) => [name, i]));
    return plans.rows
      .filter((r) => r.location.plate === plate.trim())
      .sort((a, b) => order.get(a.location.well)! - order.get(b.location.well)!);
  }, [direction, plans.rows, plate]);
  const chosen = entries.filter((r) => selection.has(r.id));
  const active = workspace.samples.find((s) => s.id === workspace.active_id);
  const specimenTitle = (r: PlannedWell) =>
    r.specimen_name ??
    specimens.find((s) => s.node.id === r.specimen_id)?.path ??
    l("Unavailable", "不可用");
  const destination = creating ? proposed : chosen;
  const duplicatePlate =
    kind === "duplicate" &&
    (plans.rows.some((r) => r.location.plate === plate.trim()) ||
      workspace.samples.some((s) => s.location?.plate === plate.trim()));
  const plateRecord = props.plateInfo?.get(plate.trim());
  const assignedType = plateRecord?.type ?? plans.identities?.records.find(r => r.plate === plate.trim())?.type;
  const allowed = assignedType && new Set(wellNames(assignedType));
  const outside = creating && allowed && wells.find(w => !allowed.has(w));
  const templateIssue = !stale && creating && fileKind && !imported
    ? clip
      ? l("Select wells in multiples of " + per + ".", "所选孔数须为 " + per + " 的倍数。")
      : failure || l("Choose a CytoGlint JSON template.", "请选择 CytoGlint JSON 模板。")
    : "";
  const problem = (sourceCheck === "changed" && l("Source changed or unavailable. Copy again.", "来源有变化或不可用，请重新复制。")) ||
    templateIssue || (newPlate && newPlate.reason) ||
    (outside && outside + " · " + l("Target well is outside the saved plate type.", "目标孔位超出已设板型。")) || (stale
    ? l("Project changed. Reopen the list.", "项目已变化，请重新打开清单。")
    : creating && duplicatePlate
      ? l("Choose a new plate name.", "请输入新板名。")
      : creating &&
          !specimen &&
          (!newName.trim() || !Number.isInteger(per) || per <= 0 || per > wells.length)
        ? l("Check specimen name and size.", "请核对标本名与每标本管数。")
        : creating && kind === "names" && !sampleNames && !previewNames
          ? l("Enter a name for every selected well. Leave other wells blank.", "请填写每个选中孔，其余孔留空。")
          : creating && ["duplicate", "paste"].includes(kind) && !sources?.length
            ? l("Copy the templates again.", "请重新复制模板。")
            : plannedIssue(
                workspace,
                destination,
                l,
                creating ? [...plans.rows, ...(plans.other ?? [])] : [],
                !!copies && !copies.separate,
              ));
  const groups = useMemo(() => publishedGroups(workspace), [workspace]);
  const controlBatch = chosen.some(r=>plans.controlChannels?.has(r.id));
  const canInherit = !controlBatch && chosen.some(r => groups.forPlacement(r));
  const chosenOrder = chosen.map((r) => bindings.get(r.id));
  const fileIssue =
    files.length &&
    (files.length !== chosen.length ||
      new Set(chosenOrder).size !== files.length ||
      chosenOrder.some((i) => i == null || !files[i]))
      ? l("Choose one FCS per checked well.", "请为每个勾选孔选择一份 FCS。")
      : files.some((f) => !f.size || !f.name.toLowerCase().endsWith(".fcs"))
        ? l("Check the selected FCS files.", "请核对所选 FCS 文件。")
        : "";
  const error = reviewing && !previewNames && !locked
    ? sheet ? l("Enter a name for every selected well. Leave other wells blank.", "请填写每个选中孔，其余孔留空。") : ""
    : problem || failure || fileIssue;
  const creatingTitle = action.batch ? l("Batch create specimens", "批量创建标本") :
    copies ? l("Duplicate samples", "创建样本副本") :
    kind === "duplicate"
      ? l("Duplicate to new plate", "复制到新板")
      : sources?.length
        ? l("Paste templates to empty wells", "粘贴模板到空孔")
        : l("New samples on selected wells", "在选中孔新建样本");
  const title = creating ? creatingTitle : l("Planned samples", "预排清单");
  useLayoutEffect(() => {
    const element = dialog.current!;
    mounted.current = true;
    element.showModal();
    return () => {
      mounted.current = false;
      element.close();
    };
  }, []);
  useLayoutEffect(() => {
    if (all.current) all.current.indeterminate = chosen.length > 0 && chosen.length < entries.length;
  }, [entries.length, chosen.length, creating]);
  function dismiss() {
    if (reviewing) finishSheet(false);
    else if (!busy && !pending.current) close();
  }
  function matches(list: File[], selected: Set<string>) {
    read(list);
    fail("");
    const picked = entries.filter((r) => selected.has(r.id));
    assign(new Map(picked.slice(0, list.length).map((r, i) => [r.id, i])));
  }
  function tick(next: Set<string>) {
    select(next);
    matches([], next);
  }
  function scheduleName(text: string) {
    editGrid(text);
    setNames(
      pastedNames(
        text,
        proposed.map((s) => s.location),
      ),
    );
    fail("");
  }
  function startSheet(origin: HTMLElement, text = "") {
    if (locked || reviewing) return;
    pasteOrigin.current = origin;
    setSheet(text);
  }
  function finishSheet(accept: boolean) {
    if (accept) {
      if (locked || !previewNames) return;
      // Only update this dialog. The normal plan action still validates and commits all fields.
      if (kind === "new") setManual(new Map(wells.map((well, i) => [well, previewNames[i]])));
      else {
        if (kind === "names") editGrid(sheet ?? "");
        setNames(previewNames);
      }
      fail("");
    }
    setSheet(undefined);
  }
  useLayoutEffect(() => {
    if (!reviewing && pasteOrigin.current) {
      pasteOrigin.current.focus();
      pasteOrigin.current = null;
    }
  }, [reviewing]);
  function pickChoice(index: number) {
    setChoice(index);
    setNames(undefined);
    setIncludeFields(false);
    fail("");
  }
  async function readTemplate(file?: File) {
    if (!file || !fileKind || locked || pending.current) return;
    pending.current = true;
    wait(true);
    setUpload(undefined);
    pickChoice(0);
    try {
      if (file.size > maxTemplateBytes) {
        fail(l("Template exceeds 1.9 MB.", "模板超过 1.9 MB。"));
        return;
      }
      const choices = readPlanTemplates(fileKind, await file.text());
      if (mounted.current) setUpload({ name: file.name, choices });
    } catch {
      if (mounted.current) fail(specimenFile
        ? l("Invalid CytoGlint specimen JSON.", "无效的 CytoGlint 标本模板 JSON。")
        : l("Invalid CytoGlint sample JSON or missing channel labels.", "CytoGlint 样本模板 JSON 无效或缺少通道标签。"));
    } finally {
      pending.current = false;
      if (mounted.current) wait(false);
    }
  }
  async function schedule() {
    if (reviewing || locked || pending.current || problem) return;
    pending.current = true;
    wait(true);
    fail("");
    try {
      let add = proposed;
      if (withTemplate && !sources?.length && active) {
        const template = await exportTemplate(active.id);
        add = proposed.map((row) => ({ ...row, template }));
      }
      if (!mounted.current) return;
      if (kind==="new" && lotInput.available) add=add.map(row=>planWithLots(row,lotInput.lots,zh));
      const rows = [...plans.rows, ...add];
      serializePresentation(presentationFor(workspace, { platePlans: archivePlatePlans(rows) })!);
      if (newPlate) {
        if (!newPlate.records || !plans.identities?.create) throw Error(l("Check plate information.", "请检查孔板信息。"));
        plans.identities.create(newPlate.records, rows);
      } else {
        plans.validate?.(rows);
        plans.replace(rows);
      }
      props.onCreated(rows, newPlate ? newPlate.records : undefined);
      select(new Set(ids));
      place(plate.trim());
      mode(false);
    } catch (e) {
      fail(diagnostic(e instanceof Error ? e.message : String(e)));
    } finally {
      pending.current = false;
      if (mounted.current) wait(false);
    }
  }
  async function fill() {
    if (locked || pending.current || problem || fileIssue || !files.length) return;
    pending.current = true;
    wait(true);
    fail("");
    let cause = "";
    try {
      const planned = chosen.map(({ template, ...row }) =>
        include && template ? { ...row, template } : row,
      );
      const batch = chosenOrder.map((i) => files[i!]);
      const commit = await matrices.check({
        files: batch,
        parent_id: null,
        paths: batch.map(() => []),
        planned:planned.map(row=>plans.controlChannels?.has(row.id)
          ? {...row,control_parameters:plans.controlChannels.get(row.id)}:row),
        ...(controlBatch || (canInherit && !inherit) ? { skip_inheritance:true } : {}),
      });
      if (!commit) return;
      const ok = await run(async () => {
        try {
          const next = await commit();
          plans.replace(afterFilling(plans.rows, chosen, next), chosen, next);
          return next;
        } catch (e) {
          cause = e instanceof Error ? e.message : String(e);
          throw e;
        }
      });
      if (ok) close();
      else fail(cause ? diagnostic(cause) : l("Could not import the files.", "文件导入失败。"));
    } catch (e) {
      fail(diagnostic(e instanceof Error?e.message:String(e)));
    } finally {
      matrices.discard();
      pending.current = false;
      if (mounted.current) wait(false);
    }
  }
  const loaded = useMemo(() => new Set(workspace.samples.flatMap(s =>
    s.location?.plate === plate ? [s.location.well] : [])), [workspace, plate]);
  const removeIssue = controlBatch ? l("Deselect reserved compensation controls.", "请取消选择补偿对照预排孔。")
    : chosen.some(r => loaded.has(r.location.well))
      ? l("A planned well already contains a sample.", "预排孔已被样本占用。") : "";
  const planRevision = useRef(0);
  useLayoutEffect(() => {
    planRevision.current++;
  }, [locked, plans.rows, plans.other, selection, plate, removeIssue, !!plans.removeSelection]);
  async function remove() {
    if (locked || pending.current || !chosen.length || removeIssue) return;
    // The project controller owns its own confirmation, undo history and stale-selection checks.
    if (plans.removeSelection) {
      plans.removeSelection({
        plate, cells: chosen.map(r => ({ well: r.location.well, planned: r.id })),
      });
      close();
      return;
    }
    const revision = planRevision.current;
    if (!(await askConfirmation(
      l("Remove the selected pending samples?", "移除勾选的预排样本？"),
      { title, action: l("Remove", "移除"), zh, danger: true, owner: dialog.current },
    )) || !mounted.current || !dialog.current?.open || pending.current || revision !== planRevision.current) return;
    const removed = new Set(chosen.map(r => r.id));
    const left = plans.rows.filter((r) => !removed.has(r.id));
    plans.replace(left);
    if (!left.some((r) => r.location.plate === plate)) close();
    else tick(new Set());
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="ff-preferences plate-plan-dialog"
      aria-labelledby="plan-title"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && !e.repeat) {
          e.preventDefault();
          if (reviewing) finishSheet(true);
          else void (creating ? schedule() : fill());
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <header>
        <strong id="plan-title">
          <ClipboardList size={14} />
          {title}
        </strong>
        <span>
          {creating ? wells.length : chosen.length + " / " + entries.length} {l(creating && wells.length === 1 ? "well" : "wells", "孔")}
        </span>
        <button onClick={dismiss} disabled={busy || waiting} aria-label={l("Close", "关闭")}>
          <X size={14} />
        </button>
      </header>
      {!reviewing && creating && kind==="new" && lotInput.available && lotInput.selector}
      {reviewing && (
        <div className="pp-settings pp-name-sheet">
          <label htmlFor="pp-name-sheet">{l("Paste sample names", "粘贴样本名")}</label>
          <textarea
            id="pp-name-sheet" rows={3} autoFocus spellCheck={false}
            placeholder={l("List or plate block. With headers, leave the top left blank. Name only selected wells.", "粘贴列表或孔板区域。含标题时左上角留空，只填选中孔。")}
            value={sheet}
            disabled={locked}
            onChange={e => setSheet(e.target.value)}
          />
        </div>
      )}
      {creating ? (
        <fieldset className="pp-settings" hidden={reviewing} disabled={locked || reviewing}>
          {draft ? <>
            <label>{l("Plate ID", "板号")}
              <input className="pp-plate-id" inputMode="numeric" value={plateId}
                onChange={e=>{changeId(e.target.value);fail("")}}/>
            </label>
            <label>{l("Plate type", "板型")}
              <input className="pp-plate-type" readOnly value={typeLabel(draft.type,l)}/>
            </label>
            <label>{l("Plate name", "板名")}
              <input className="pp-plate-name pp-plate" value={plateName} maxLength={160}
                onChange={e=>{changePlateName(e.target.value);fail("")}}/>
            </label>
          </> : <label>
            {l("Plate", "孔板")}
            <input
              className="pp-plate"
              readOnly={!!copies}
              value={copies && plateRecord ? plateCaption(plateRecord) : plate}
              title={copies && plateRecord ? plateCaption(plateRecord) + " · " + l("Mapping", "映射") + " " + plate : undefined}
              onChange={(e) => {
                place(e.target.value);
                fail("");
              }}
            />
          </label>}
          {!newOnly && <label>
            {l("Specimen", "标本")}
            <select
              className="pp-specimen"
              disabled={!!copies}
              value={specimen}
              onChange={(e) => {
                chooseSpecimen(e.target.value);
                fail("");
              }}
            >
              <option value="">{copies && !copies.separate ? l("Planned specimen", "预排标本") : l("New specimen…", "新建标本…")}</option>
              {specimens.map((r) => {
                const number = props.numbers.get(ownerKey({specimen_id:r.node.id}));
                return <option key={r.node.id} value={r.node.id}>
                  {number && "#"+number+" · "}{r.path}
                </option>;
              })}
            </select>
          </label>}
          {!specimen && (
            <>
              <label>
                {per < wells.length ? l("Specimen prefix", "标本前缀") : l("Specimen name", "标本名")}
                <input
                  className="pp-specimen-name"
                  readOnly={!!copies && !copies.separate}
                  value={newName}
                  maxLength={32}
                  onChange={(e) => {
                    changeName(e.target.value);
                    fail("");
                  }}
                />
              </label>
              {!copies && !draft && <label>
                {l("Tubes per specimen", "每标本管数")}
                <input
                  className="pp-per"
                  readOnly={specimenFile}
                  type="number"
                  min={1}
                  max={specimenFile ? undefined : wells.length}
                  value={per || ""}
                  onChange={(e) => {
                    count(Number(e.target.value));
                    fail("");
                  }}
                />
              </label>}
            </>
          )}
          {copies && (
            <>
              <label>
                {l("First well", "起始孔")}
                <select className="pp-first-well" value={wells[0]} onChange={e => {
                  setOffset(copies.free.indexOf(e.target.value));
                  fail("");
                }}>
                  {copies.free.slice(0, copies.free.length - copies.sources.length + 1)
                    .map(well => <option key={well}>{well}</option>)}
                </select>
              </label>
              {hasFields && <label>
                <input type="checkbox" checked={copyKeywords} onChange={e => {
                  withKeywords(e.target.checked);
                  fail("");
                }} />
                {l("Copy custom keywords", "复制自定义关键字")}
              </label>}
              {!!copies.excluded && <span>{l("Fields omitted · " + copies.excluded, "已略过 " + copies.excluded + " 个字段")}</span>}
            </>
          )}
          {!copies && kind !== "names" && (
            <label>
              {l("Sample prefix", "样本前缀")}
              <input
                className="pp-prefix"
                placeholder={clip?.name ? l("Template names", "沿用模板名") : defaults.sample}
                value={prefix}
                onChange={(e) => {
                  rename(e.target.value);
                  setManual(new Map());
                  setNames(undefined);
                  fail("");
                }}
              />
            </label>
          )}
          {kind === "new" && (
            <>
              <label>
                {l("Order", "填充顺序")}
                <select className="pp-order" value={direction} onChange={e => {
                  setDirection(e.target.value as Direction);
                  fail("");
                }}>
                  <option value="horizontal">{l("Horizontal", "横向")}</option>
                  <option value="vertical">{l("Vertical", "纵向")}</option>
                </select>
              </label>
              <label>
                {l("Template", "模板")}
                <select className="pp-template-mode" value={fileKind} onChange={e => {
                  setFileKind(e.target.value as PlanFile | "");
                  setUpload(undefined);
                  pickChoice(0);
                }}>
                  <option value="">{l("No file", "不导入文件")}</option>
                  <option value="sample">{l("Sample template", "样本模板")}</option>
                  <option value="specimen">{l("Specimen template", "标本模板")}</option>
                </select>
              </label>
              {fileKind && (
                <label className="pp-picker" title={upload?.name}>
                  <FolderOpen size={13} />
                  <span>{upload?.name ?? l("Open JSON…", "打开 JSON…")}</span>
                  <input
                    type="file"
                    className="pp-template-file"
                    accept=".json,application/json"
                    aria-label={l("CytoGlint JSON template", "CytoGlint JSON 模板")}
                    onChange={e => {
                      void readTemplate(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
              )}
              {upload && upload.choices.length > 1 && (
                <label>
                  {l("Entry", "条目")}
                  <select className="pp-template-choice" value={choice} onChange={e => pickChoice(Number(e.target.value))}>
                    {upload.choices.map((entry, i) => (
                      <option key={i} value={i}>{i + 1} · {entry.name ?? entry.samples[0].template.plots[0].name}</option>
                    ))}
                  </select>
                </label>
              )}
              {clip?.samples.some(s => s.template.version === 3) && (
                <label>
                  <input type="checkbox" className="pp-template-fields" checked={includeFields}
                    onChange={e => { setIncludeFields(e.target.checked); fail(""); }} />
                  {l("Import custom keywords", "导入自定义关键字")}
                </label>
              )}
            </>
          )}
          {!copies && !sources?.length && !fileKind && (
            <label>
              <input
                type="checkbox"
                checked={withTemplate}
                onChange={(e) => {
                  preferTemplate(e.target.checked);
                  fail("");
                }}
              />
              {l("Use active analysis", "套用当前分析")}
            </label>
          )}
          {kind !== "names" && wells.length > 1 && (
            <button className="pp-paste-names" onClick={e => startSheet(e.currentTarget)}>
              <ClipboardPaste size={13} />{l("Paste sample names…", "粘贴样本名…")}
            </button>
          )}
          {kind === "new" && !!manual.size && (
            <button className="pp-reset-names" onClick={() => { setManual(new Map()); fail(""); }}>
              <RotateCcw size={12} />{l("Reset names", "重置名称")}
            </button>
          )}
          {kind === "names" && (
            <textarea
              autoFocus spellCheck={false}
              aria-label={l("Sample names", "样本名")}
              rows={3}
              value={grid}
              placeholder={l("List or plate block. With headers, leave the top left blank. Name only selected wells.", "粘贴列表或孔板区域。含标题时左上角留空，只填选中孔。")}
              onChange={(e) => scheduleName(e.target.value)}
            />
          )}
        </fieldset>
      ) : (
        <div className="pp-settings">
          <b>{props.plateInfo?.has(plate) ? plateCaption(props.plateInfo.get(plate)!) : plate}</b>
          <label className="pp-picker">
            <FolderOpen size={13} />
            {l("Select FCS files…", "选择 FCS 文件…")}
            <input
              disabled={locked || !chosen.length}
              type="file"
              className="pp-files"
              accept=".fcs"
              multiple
              onChange={(e) => {
                matches(Array.from(e.target.files ?? []), selection);
                e.target.value = "";
              }}
            />
          </label>
          {controlBatch&&<span>{l("Includes controls · no group links for this import", "本批含对照管，导入时跳过组链接")}</span>}
          {canInherit && <label>
            <input type="checkbox" data-import-inherit="" checked={inherit} disabled={locked}
              onChange={e=>setInherit(e.target.checked)} />
            {l("Link compatible samples to group controls", "兼容样本自动链接组内对照")}
          </label>}
          {chosen.some((r) => r.template) && (
            <label>
              <input
                type="checkbox"
                disabled={locked}
                checked={include}
                onChange={(e) => {
                  includeAnalysis(e.target.checked);
                  fail("");
                }}
              />
              {l("Apply templates", "套用模板")}
              {include && chosen.some((r) => r.template?.post_gain) && (
                <b>{l("Includes post-gain", "含分析增益")}</b>
              )}
            </label>
          )}
          {chosen.some(r=>r.plannedMatrix)&&<span>{l("Review matrices on import","导入时核对矩阵")} · {chosen.filter(r=>r.plannedMatrix).length}</span>}
          <button className="pp-remove" title={removeIssue || undefined} disabled={!chosen.length || locked || !!removeIssue} onClick={remove}>
            <Trash2 size={12} />
            {l("Remove planned", "移除预排")}
          </button>
        </div>
      )}
      <div className="pp-scroll">
        <table>
          <thead>
            <tr>
              {!creating && (
                <th>
                  <input
                    ref={all}
                    type="checkbox"
                    aria-label={l("Select all", "全选")}
                    checked={!!entries.length && chosen.length === entries.length}
                    disabled={locked}
                    onChange={(e) => tick(new Set(e.target.checked ? entries.map((r) => r.id) : []))}
                  />
                </th>
              )}
              <th>{l("Well", "孔位")}</th>
              <th>{l("Sample", "样本")}</th>
              <th>{l("Specimen", "标本")}</th>
              {creating && !!sources?.length && <th>{l("Source", "来源")}</th>}
              {creating && clip?.name && <th>{l("Template tube", "模板管")}</th>}
              <th>{l("Plots / gates", "图 / 门")}</th>
              {!creating && <th>{l("FCS file", "FCS 文件")}</th>}
            </tr>
          </thead>
          <tbody className="pp-rows">
            {(creating ? proposed : entries).map((r, i) => {
              const name = specimenTitle(r), number = props.numbers.get(ownerKey(r));
              const source = creating && sources?.length ? sources[i % sources.length] : undefined;
              const origin = source && sourceRows.get(source.sample_id);
              const originId = origin && "events" in origin ? origin.id : l("Planned", "预排");
              const sourceOwner = origin && ownerLabel?.(origin.id, "events" in origin ? undefined : origin);
              const sourceName = origin && "events" in origin ? origin.display_name || origin.name : origin?.name;
              const gains = source?.template.post_gain?.flatMap((value, index) =>
                value === 1 ? [] : [source.template.channels[index] + " ×" + formatFieldValue(String(value), "1", 4)]);
              return (
                <tr
                  key={r.id}
                  data-well={r.location.well}
                  data-source-id={creating ? (copies?.sources[i].id ?? source?.sample_id) : undefined}
                  data-source-well={creating ? (copies?.sources[i].well ?? origin?.location?.well) : undefined}
                >
                  {!creating && (
                    <td>
                      <input
                        type="checkbox"
                        disabled={locked}
                        aria-label={r.location.well}
                        checked={selection.has(r.id)}
                        onChange={(e) => {
                          const next = new Set(selection);
                          if (e.target.checked) next.add(r.id);
                          else next.delete(r.id);
                          tick(next);
                        }}
                      />
                    </td>
                  )}
                  <td>
                    <b>{r.location.well}</b>
                  </td>
                  <td>
                    {creating ? (
                      <input
                        className="pp-name"
                        aria-label={r.location.well}
                        maxLength={120}
                        disabled={locked}
                        readOnly={reviewing}
                        value={nextNames[i] ?? ""}
                        onPaste={e => {
                          const text = e.clipboardData.getData("text/plain");
                          if (!/[\t\r\n]/.test(text.replace(/(?:\r\n?|\n)$/, ""))) return;
                          e.preventDefault();
                          e.stopPropagation();
                          startSheet(e.currentTarget, text);
                        }}
                        onChange={e => {
                          const value = e.currentTarget.value;
                          if (kind === "new") setManual(old => new Map(old).set(r.location.well, value));
                          else {
                            const next = nextNames.slice();
                            next[i] = value;
                            setNames(next);
                          }
                          fail("");
                        }}
                      />
                    ) : (
                      <span title={r.name}>{r.name}</span>
                    )}
                  </td>
                  <td title={number ? "#"+number+" · "+name : name}>{number && <span className="pp-specimen-number">#{number} · </span>}{name}</td>
                  {creating && !!sources?.length && (
                    <td className="pp-origin" title={[origin?.location?.plate, origin?.location?.well, sourceName, originId, sourceOwner].filter(Boolean).join(" · ")}>
                      <b>{origin?.location?.well}</b> · {originId} · {sourceName}
                      {sourceOwner && <small className="pp-owner">{sourceOwner}</small>}
                    </td>
                  )}
                  {creating && clip?.name && <td>{clip.samples[i % clip.samples.length].name}</td>}
                  <td>
                    {creating && copies && <>{copies.sources[i].well} · </>}
                    {creating && !source && withTemplate && active
                      ? active.plots.length + " / " + active.gates.length
                      : hint(r)}
                    {!!gains?.length && <span className="pp-gain" title={gains.join(" · ")}>
                      {" · "}{l("Gain", "增益")} {gains.length === 1 ? gains[0] : gains.length}
                    </span>}
                  </td>
                  {!creating && (
                    <td>
                      {!selection.has(r.id) || !files.length ? (
                        "—"
                      ) : (
                        <select
                          aria-label={r.location.well + " FCS"}
                          value={bindings.get(r.id) ?? -1}
                          disabled={locked}
                          onChange={(e) => {
                            assign(reassignFile(bindings, r.id, Number(e.target.value)));
                            fail("");
                          }}
                        >
                          <option value={-1}>—</option>
                          {files.map((f, j) => (
                            <option value={j} key={j}>
                              {j + 1} · {f.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <footer>
        <span role={error ? "alert" : "status"}>
          {error ||
            (reviewing ? l("Preview only · All selected wells", "仅预览 · 全部所选孔") : sourceCheck === "checking" ? l("Checking templates…", "核对模板…") : creating
              ? l("No events until FCS import.", "导入 FCS 后才会有事件。")
              : files.length
                ? l(
                    "Check the file order. Planned wells override file positions.",
                    "请核对文件顺序。使用预排孔位，保留原文件字段。",
                  )
                : l("Select files in well order.", "按孔位顺序选择文件。"))}
        </span>
        <button className="pp-close" disabled={waiting || busy} onClick={dismiss}>
          {creating ? l("Cancel", "取消") : l("Close", "关闭")}
        </button>
        {reviewing ? (
          <button className="pp-use-names" disabled={locked || !previewNames} onClick={() => finishSheet(true)}>
            <Check size={13} />{l("Use names", "填入名称")}
          </button>
        ) : creating ? (
          <button disabled={locked || !!problem} className="pp-create" onClick={() => void schedule()}>
            <Plus size={13} />
            {l("Plan samples", "创建预排")}
          </button>
        ) : (
          <button
            className="pp-import"
            disabled={locked || !!problem || !!fileIssue || !files.length}
            onClick={() => void fill()}
          >
            {l("Import FCS", "导入 FCS")}
          </button>
        )}
      </footer>
      {matrices.dialog}
    </dialog>,
    props.portal ?? document.body,
  );
}
