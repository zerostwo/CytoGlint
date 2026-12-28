import { askConfirmation } from "./ask-confirmation";
import { useNamePrefixes } from "./name-prefixes";
import PlateOverview, { PlateViewButton } from "./PlateOverview";
import { platePosition } from "./plate-edit";
import { experimentOverview } from "./plate-overview";
import { useNameCells, useWorkRows, type WorkRows } from "./WorkListCommands";
import { Fragment, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import WorkParameters from "./WorkParameters";
import { X, Download, Tags, Copy, Files, FileInput, FolderInput, FilePlus2, Pencil, Trash2, Eye, EyeOff } from "lucide-react";
import "./styles/PlateWorkList.css";
import type { Sample, Workspace } from "./types";
import { canDuplicateSample, type BlankTree } from "./blank-sample";
import { wholePendingSpecimens, wholeSpecimens, type SpecimenTree } from "./specimen-template";
import { mergeDestinations } from "./merge-target";
import { formatNumber } from "./display-number";
import { delimited } from "./batch-data";
import { downloadStatistics, organizeSamples, setSampleAnnotations } from "./bridge";
import { hierarchyPath } from "./experiment-hierarchy";
import {
  plateWells,
  displaySample,
  wellNames,
  specimenNumbers,
  type PlateType,
  type PlateLabel,
  type Direction,
} from "./plate-view";
import { pastedNames, planChanges, type WorkPlan } from "./plate-view-work";
import { savedNotes, noteChanges } from "./sample-annotations";
import WorkPlanAssignment from "./WorkPlanAssignment";
import KeywordGrid from "./KeywordGrid";
import PlateGrid, { LayoutPicker } from "./PlateGrid";

export type PlateAction =
  "list" | "assign" | "rename" | "paste" | "move" | "new" | "plate" | "restore" | "preserve";
export interface PlateDraft {
  action: PlateAction;
  ids: string[];
  targets: string[];
}
export type WorkTemplates = { blank: BlankTree; specimens: SpecimenTree };
export type PlateRun = (action: () => Promise<Workspace>) => Promise<boolean>;
type Props = {
  labels: ReadonlyMap<string,string>;
  layouts: ReadonlyMap<string,PlateType>;
  records?: import("./plate-identity").PlateInfo[];
  workspace: Workspace;
  plate: string;
  type: PlateType;
  direction: Direction;
  draft: PlateDraft;
  choices: Map<string, string>;
  busy: boolean;
  run: PlateRun;
  l: PlateLabel;
  onKeywords?: (ids: string[]) => void;
  workTemplates?: WorkTemplates;
  close: () => void;
  done: (plate: string, type: PlateType, direction: Direction, selected: string[]) => void;
};
function mappingHint(text: string, key: string | undefined, labels: Props["labels"], l: PlateLabel) {
  return key && labels.has(key) && key !== labels.get(key)
    ? text + " · " + l("Mapping", "映射") + " " + key : text;
}
export default function PlateWorkList({
  labels, layouts, records,
  workspace,
  plate,
  type,
  direction,
  draft,
  choices,
  busy,
  run,
  l,
  close,
  onKeywords,
  workTemplates,
  done,
}: Props) {
  const { samples, experiment_hierarchy: hierarchy } = workspace;
  const nodes = hierarchy?.nodes ?? [];
  const owners = specimenNumbers(nodes);
  const plates = [...new Set(samples.flatMap((s) => (s.location ? [s.location.plate] : [])))];
  const { action } = draft;
  const renamePlate = action === "plate";
  const [inline, setInline] = useState<string>();
  const [ids, select] = useState(draft.ids);
  const defaults = useNamePrefixes(l);
  const [plan, setPlan] = useState<WorkPlan>({
    type,
    direction,
    plate: action === "preserve" ? "" : plate,
    targets: draft.targets,
    position:
      action === "assign"
        ? "assign"
        : action === "preserve" || renamePlate
          ? "preserve"
          : action === "restore"
            ? "restore"
            : "keep",
    naming: action === "paste" ? "paste" : action === "rename" ? "custom" : "keep",
    names: "",
    edits: new Map(),
    samplePrefix: defaults.sample + " ",
    specimen: action === "move" ? "move" : action === "new" ? "new" : "keep",
    specimenPrefix: defaults.specimen + " ",
    perSpecimen: 2,
    existing: "",
    parent: "",
    start: 1,
  });
  const [error, setError] = useState("");
  const [shared, allow] = useState(false);
  const [overview, showOverview] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const n = dialog.current!;
    n.showModal();
    return () => n.close();
  }, []);
  const reset = () => {
    setError("");
    allow(false);
  };
  const patch = (next: Partial<WorkPlan>) => {
    reset();
    setPlan({ ...plan, ...next });
  };
  const choose = (next: string[]) => {
    reset();
    select(next);
  };
  const byId = new Map(samples.map((s) => [s.id, s]));
  const selected = ids.flatMap((id) => byId.get(id) ?? []);
  const targetPlate = plan.plate.trim();
  const targetLabel = labels.get(targetPlate) ?? targetPlate;
  const targetTitle = mappingHint(targetLabel, targetPlate, labels, l);
  const sourceWells = plateWells(samples, plate, plan.type);
  const targetWells = plateWells(samples, targetPlate, plan.type);
  const sourceOrder = wellNames(plan.type, plan.direction);
  const orderedSamples = [
    ...sourceOrder.flatMap((w) => sourceWells.get(w) ?? []),
    ...samples.filter((s) => s.location?.plate === plate && !sourceWells.has(s.location.well)),
  ];
  const orderMap = new Map(orderedSamples.map((s, i) => [s.id, i]));
  const sorted =
    plan.position === "assign"
      ? selected
      : [...selected].sort((a, b) => (orderMap.get(a.id) ?? Infinity) - (orderMap.get(b.id) ?? Infinity));
  const preview = planChanges(plan, sorted, samples, nodes, l, workTemplates?.blank.rows);
  if (selected.length !== ids.length)
    preview.errors.push(
      l("Sample list changed. Reopen the work list.", "样本列表已变化，请重新打开工作清单。"),
    );
  if (renamePlate && targetPlate !== plate && plates.includes(targetPlate))
    preview.errors.push(
      l("That mapping already exists.", "此板映射已存在。"),
    );
  const { rows, changes, errors } = preview;
  const physicalType=records?.find(r=>r.plate===targetPlate)?.type;
  if (physicalType && plan.position!=="restore" && plan.position!=="keep") {
    const allowed = new Set(wellNames(physicalType));
    if (changes.some(({location:r})=>r?.plate===targetPlate && !allowed.has(r.well)))
      errors.push(l("Target well is outside the saved plate type.", "目标孔位超出已设板型。"));
  }
  const assigned = new Map(
    rows.flatMap(({ location }, i) =>
      location?.plate === targetPlate ? [[location.well, i + 1] as const] : [],
    ),
  );
  const shown = new Map(rows.map((row, i) => [row.sample.id, { ...row, seq: i + 1 }]));
  const displayed = [...sorted, ...samples.filter((s) => !shown.has(s.id))];
  const drag = useRowDrag(displayed.map(s=>s.id), ids, choose);
  const sharedWells = preview.shared.length > 0;
  const [keywordDraft, setKeywordDraft] = useState<{
    base: { sample: Sample }[];
    values: ReturnType<typeof savedNotes>;
  }>();
  const base = keywordDraft?.base ?? samples.map((sample) => ({ sample }));
  const values = keywordDraft?.values ?? savedNotes(base);
  const edits = noteChanges(base, values);
  const dirty = edits.length > 0;
  const keywordRevision = useRef(0);
  useLayoutEffect(() => {
    keywordRevision.current++;
  }, [workspace, keywordDraft, ids, busy]);
  const confirmKeywords = async (discard: boolean) => {
    const revision = keywordRevision.current;
    const ok = await askConfirmation(
      discard ? l("Discard keyword edits?", "放弃关键字修改？") : l("Apply keyword edits first?", "先应用关键字修改？"),
      {
        title: l("Keyword edits", "关键字修改"), zh: l("en", "zh") === "zh",
        action: discard ? l("Discard", "放弃修改") : l("Apply", "应用"),
        danger: discard, owner: dialog.current,
      },
    );
    return ok && revision === keywordRevision.current && dialog.current?.open;
  };
  const discard = async () => {
    if (!busy && (!dirty || await confirmKeywords(true))) close();
  };
  const saveKeywords = async () => {
    if (!dirty || busy) return false;
    const ok = await run(() => setSampleAnnotations(edits));
    if (ok) {
      setKeywordDraft(undefined);
      setError("");
    } else setError(l("Keywords were not applied. Review your draft.", "关键字未应用，请检查草稿。"));
    return ok;
  };
  const openKeywords = async (scope: string[]) => {
    if (busy || !onKeywords) return;
    if (dirty && (!(await confirmKeywords(false)) || !(await saveKeywords()))) return;
    if (dialog.current?.open) onKeywords(scope);
  };
  const blocked = dirty || busy || !!errors.length || !changes.length || (sharedWells && !shared);
  const current = workspace.active_id;
  const orderSamples = (wells: string[]) =>
    wells.flatMap((w) => displaySample(sourceWells.get(w) ?? [], choices.get(w), current) ?? []);
  const pickWells = (next: string[]) => {
    patch({ targets: next });
    if (plan.position !== "assign" && !renamePlate)
      choose(orderSamples(sourceOrder.filter((w) => next.includes(w))).map((s) => s.id));
  };
  const apply = async () => {
    if (blocked) return;
    setError("");
    let result: Workspace | undefined;
    const ok = await run(async () => {
      try {
        result = await organizeSamples({
          rows: changes,
          ...(plan.specimen === "new" ? { parent_id: plan.parent || null } : {}),
          ...(sharedWells && shared ? { allow_shared: true } : {}),
        });
        return result;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        throw e;
      }
    });
    if (ok && result) {
      const updated = result.samples;
      const target =
        plan.position === "restore"
          ? (updated.find((s) => ids.includes(s.id) && s.location)?.location?.plate ?? plate)
          : targetPlate;
      const selected = updated.flatMap((s) =>
        s.location?.plate === target && ids.includes(s.id) ? [s.location.well] : [],
      );
      done(target, plan.type, plan.direction, [...new Set(selected)]);
    }
  };
  const nextPosition = (p: (typeof rows)[number]) =>
    p.location === null && p.row.location === null
      ? l("From file", "文件映射")
      : platePosition(p.location, labels) || "—";
  const nextOwner = (p: (typeof rows)[number]) =>
    p.row.new_specimen ??
    nodes.find((n) => n.id === p.row.specimen_id)?.name ??
    owners.get(p.sample.id)?.node.name ??
    "—";
  const exportPlan = () =>
    downloadStatistics(
      delimited(
        [
          [
            l("List #", "清单序号"),
            l("Sample ID", "样本 ID"),
            l("Sample", "样本"),
            l("Current location", "当前孔位"),
            l("Events", "事件"),
            l("Proposed location", "目标孔位"),
            l("Proposed name", "目标样本名"),
            l("Proposed specimen", "目标标本"),
          ],
          ...rows.map((p, i) => [
            i + 1,
            p.sample.id,
            p.sample.name,
            platePosition(p.sample.location, labels) || "—",
            p.sample.events,
            nextPosition(p),
            p.row.name ?? p.sample.name,
            nextOwner(p),
          ]),
        ],
        ",",
      ),
      "plate",
      "work-list",
    );
  const items = [
    ["list", l("Work list", "工作清单")],
    ["assign", l("Assign wells", "批量分配")],
    ["move", l("Move to specimen", "移入已有标本")],
    ["new", l("Create specimens", "批量创建标本")],
    ["rename", l("Rename samples", "重命名样本")],
    ["paste", l("Paste sample names", "粘贴样本名")],
    ["plate", l("Change plate mapping", "更改整板映射")],
    ["restore", l("Restore file locations", "恢复文件映射")],
    ["preserve", l("Move to plate", "移至其他板")],
  ];
  const templateTools = action === "list" && workTemplates;
  const [pending, showPending] = useState(!!templateTools && !samples.length && !!templateTools.blank.rows.length);
  const [parameters, showParameters] = useState(false);
  const [hideKeys, hideKeywords] = useState(false);
  const [jump, focusPlan]=useState<string[]>();
  const ops=useWorkRows(workspace,templateTools || undefined,busy||dirty||!!changes.length,l,run,
    added=>{focusPlan(added);showPending(true);}, onKeywords && !pending && !parameters ? openKeywords : undefined);
  const selectedOrder=sorted.map(s=>s.id);
  const [cellMode, setCellMode] = useState(false);
  const direct = plan.naming === "keep" || (plan.naming === "custom" && cellMode);
  const names = useNameCells(
    displayed.map(s => ({ id: s.id, name: shown.get(s.id)?.row.name ?? s.name })),
    action === "list" && direct && !busy && !pending && !parameters && !dirty &&
      plan.position === "keep" && plan.specimen === "keep",
    l,
    changes => {
      const edits = new Map(plan.naming === "custom" ? plan.edits : []);
      for (const [id, value] of changes) edits.set(id, value);
      choose([...new Set([...ids, ...changes.keys()])]);
      setCellMode(true);
      patch({naming:"custom", edits});
    },
  );
  const title = items.find((item) => item[0] === action)![1];
  const inactive = plan.position !== "assign" && plan.position !== "preserve";
  // Restore-file positions become known only once the engine reads the source.
  const proposed = !errors.length && changes.length && plan.position !== "restore" ? changes : undefined;
  return (
    <dialog
      ref={dialog}
      className="pm-work" data-pasting={plan.naming === "paste"}
      aria-label={title}
      onCancel={(e) => {
        if(e.target !== e.currentTarget) return;
        e.preventDefault();
        if (!busy) discard();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <strong>
          {l("Plate Manager", "孔板管理")} · {title}
        </strong>
        {templateTools ? (
          <div className="pm-work-pages" role="group" aria-label={l("Samples", "样本")}>
            <button type="button" aria-pressed={!pending && !parameters} data-work-page="loaded" onClick={()=>{showParameters(false);showPending(false);}}>
              {l("Loaded", "已载入")} · {samples.length}
            </button>
            <button type="button" aria-pressed={pending && !parameters} data-work-page="pending" onClick={()=>{showParameters(false);showPending(true);}}>
              {l("Planned", "预排")} · {templateTools.blank.rows.length}
            </button>
            <button type="button" aria-pressed={parameters} data-work-page="parameters"
              disabled={busy || !samples.length} onClick={()=>showParameters(true)}>
              {l("Parameters","采集参数")}
            </button>
          </div>
        ) : <span>{l("Loaded samples only", "仅操作已载入样本")}</span>}
        <PlateViewButton disabled={busy} open={()=>showOverview(true)}/>
        <button aria-label={l("Close", "关闭")} disabled={busy} onClick={discard}>
          <X size={14} />
        </button>
      </header>
      {overview && <PlateOverview labels={labels}
        preferred={proposed ? targetPlate : plate}
        layouts={new Map([...layouts,[targetPlate,plan.type],[plate,plate===targetPlate?plan.type:type]])}
        data={experimentOverview(workspace,workTemplates?.blank.rows??[],proposed)}
        draft={!!proposed} close={()=>showOverview(false)}/>}
      {ops.controls}
      {names.controls}
      {parameters && templateTools && <WorkParameters labels={labels} workspace={workspace} l={l} busy={busy} close={discard}
        order={displayed.map(s=>s.id)} selected={ids}/>}
      {pending && !parameters && templateTools && <WorkPlans labels={labels} ops={ops} jump={jump} clearJump={()=>focusPlan(undefined)} tools={templateTools} workspace={workspace} plate={plate} type={plan.type} direction={plan.direction}
        busy={busy} dirty={dirty || !!changes.length} l={l} done={()=>showPending(false)} />}
      <fieldset disabled={busy || pending || parameters} hidden={!!templateTools && (pending || parameters)}>
        <div className="pm-settings">
          {templateTools && <WorkTemplateActions workspace={workspace} ops={ops}
            sorted={sorted} complete={sorted.length === ids.length} tools={templateTools}
            dirty={dirty || !!changes.length} l={l} />}
          {!renamePlate && (
            <label>
              {l("Locations", "孔位")}
              <select
                aria-label={l("Location action", "孔位操作")}
                value={plan.position}
                onChange={(e) => patch({ position: e.target.value as WorkPlan["position"], plate })}
              >
                <option value="keep">{l("Keep wells", "保留孔位")}</option>
                <option value="assign">{l("Assign in order", "按序分配")}</option>
                <option value="preserve">{l("Move · keep well IDs", "移板 · 保留孔号")}</option>
                <option value="restore">{l("Use file metadata", "恢复文件映射")}</option>
              </select>
            </label>
          )}
          {!inactive && (
            <label>
              {l("Plate key", "板映射")}
              <input
                aria-label={l("Target plate", "目标板映射")}
                list="pm-plates" title={targetTitle}
                value={plan.plate}
                maxLength={160}
                onChange={(e) => patch({ plate: e.target.value })}
              />
              <datalist id="pm-plates">
                {[...new Set([...plates, ...labels.keys()])].map((p) => (
                  <option key={p} value={p} label={labels.get(p)??p} />
                ))}
              </datalist>
            </label>
          )}
          {!renamePlate && (
            <>
              <label>
                {l("Names", "样本名")}
                <select
                  aria-label={l("Name action", "命名方式")}
                  value={plan.naming}
                  onChange={(e) => {setCellMode(false); patch({ naming: e.target.value as WorkPlan["naming"] });}}
                >
                  <option value="keep">{l("Keep names", "保留名称")}</option>
                  <option value="prefix">{l("Numbered prefix", "前缀加序号")}</option>
                  <option value="paste">{l("Paste names", "粘贴名称")}</option>
                  <option value="custom">{l("Edit in list", "逐行编辑")}</option>
                </select>
              </label>
              {plan.naming === "prefix" && (
                <label>
                  {l("Sample prefix", "样本前缀")}
                  <input
                    value={plan.samplePrefix}
                    maxLength={116}
                    onChange={(e) => patch({ samplePrefix: e.target.value })}
                  />
                </label>
              )}
              <label>
                {l("Specimen", "标本")}
                <select
                  aria-label={l("Specimen action", "标本操作")}
                  value={plan.specimen}
                  onChange={(e) => patch({ specimen: e.target.value as WorkPlan["specimen"] })}
                >
                  <option value="keep">{l("Keep specimen", "保留归属")}</option>
                  <option value="new">{l("New specimens", "新建标本")}</option>
                  <option value="move">{l("Move to existing", "移入已有标本")}</option>
                </select>
              </label>
              {plan.specimen === "move" && (
                <select
                  aria-label={l("Destination specimen", "目标标本")}
                  value={plan.existing}
                  onChange={(e) => patch({ existing: e.target.value })}
                >
                  <option value="">{l("Choose specimen…", "选择标本…")}</option>
                  {nodes
                    .filter((n) => n.kind === "specimen" && !n.control)
                    .map((n) => (
                      <option value={n.id} key={n.id}>
                        {hierarchyPath(hierarchy!, n)} · {n.id}
                      </option>
                    ))}
                </select>
              )}
              {plan.specimen === "new" && (
                <>
                  <label>
                    {l("Group", "分组")}
                    <select value={plan.parent} onChange={(e) => patch({ parent: e.target.value })}>
                      <option value="">{hierarchy?.name ?? l("Experiment", "实验")}</option>
                      {nodes
                        .filter((n) => n.kind === "group")
                        .map((n) => (
                          <option key={n.id} value={n.id}>
                            {hierarchyPath(hierarchy!, n)}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    {l("Specimen prefix", "标本前缀")}
                    <input
                      maxLength={31}
                      value={plan.specimenPrefix}
                      onChange={(e) => patch({ specimenPrefix: e.target.value })}
                    />
                  </label>
                  <label>
                    {l("Samples per specimen", "每标本样本数")}
                    <input
                      type="number"
                      min="1"
                      value={plan.perSpecimen || ""}
                      onChange={(e) => patch({ perSpecimen: Number(e.target.value) })}
                    />
                  </label>
                </>
              )}
              {(plan.naming === "prefix" || plan.specimen === "new") && (
                <label>
                  {l("Start at", "起始序号")}
                  <input
                    type="number"
                    min="1"
                    value={plan.start || ""}
                    onChange={(e) => patch({ start: Number(e.target.value) })}
                  />
                </label>
              )}
            </>
          )}
        </div>
        {plan.naming === "paste" && (
          <textarea
            autoFocus spellCheck={false}
            aria-label={l("Paste sample names", "粘贴样本名")}
            value={plan.names}
            onChange={(e) => patch({ names: e.target.value })}
            maxLength={1000000}
            placeholder={l(
              "List or plate block. With headers, leave the top left blank. Name only selected wells.",
              "粘贴列表或孔板区域。含标题时左上角留空，只填选中孔。",
            )}
          />
        )}
        <div className="pm-work-content" data-large={plan.type === 384}>
          <div>
            <div className="pm-subhead">
              <b title={targetTitle}>{targetLabel || "—"}</b>
              <LayoutPicker
                type={plan.type}
                direction={plan.direction}
                l={l}
                busy={busy}
                setType={(type) =>
                  patch({ type, targets: plan.targets.filter((w) => wellNames(type).includes(w)) })
                }
                setDirection={(direction) => patch({ direction })}
              />
            </div>
            <PlateGrid
              key={plan.type}
              type={plan.type}
              direction={plan.direction}
              l={l}
              busy={busy || plan.position === "preserve"}
              wells={targetWells}
              plate={targetLabel}
              activeId={current ?? ""}
              choices={targetPlate === plate ? choices : new Map()}
              specimens={owners}
              numbers={ops.numbers}
              reservations={workTemplates && new Map(workTemplates.blank.rows.flatMap(r=>
                r.location?.plate===targetPlate ? [[r.location.well,r] as const] : []))}
              order={false}
              selected={plan.position === "preserve" ? [...assigned.keys()] : plan.targets}
              pick={pickWells}
              planned={plan.position === "assign" ? assigned : undefined}
            />
            <small>
              {plan.position === "assign"
                ? l(
                    "Choose the first well or a range. Italics show the proposed list order.",
                    "选起始孔或多个目标孔，斜体为清单拟定顺序。",
                  )
                : renamePlate
                  ? l("Changes the plate mapping for all loaded samples on this plate.", "更改本板所有已载入样本的板映射。")
                  : plan.position === "preserve"
                    ? l(
                        "Moves checked samples to the target plate without changing well IDs.",
                        "勾选的样本移至目标板，保留孔号。",
                      )
                    : l(
                        "Choose wells to check their displayed samples. Underline = events present.",
                        "选孔可勾选孔内显示的样本。下划线表示已有事件。",
                      )}
            </small>
          </div>
          <div className="pm-list">
            <div className="pm-filter">
              <b>
                {l("Samples", "样本")} {drag.range?.size ?? ids.length}/{samples.length}
              </b>
              {!renamePlate && (
                <>
                  <button onClick={() => choose(samples.map((s) => s.id))}>{l("All", "全部")}</button>
                  <button onClick={() => choose(orderedSamples.map((s) => s.id))}>
                    {l("Source plate", "来源板")}
                  </button>
                  <button onClick={() => choose(samples.filter((s) => !s.location).map((s) => s.id))}>
                    {l("Unmapped", "未映射")}
                  </button>
                  <button onClick={() => choose([])}>{l("None", "清空")}</button>
                </>
              )}
              {onKeywords && (
                <button
                  className="pm-keywords"
                  disabled={!samples.length}
                  onClick={() => void openKeywords(samples.map((s) => s.id))}
                >
                  <Tags size={13} />
                  {l("Keywords", "关键字")}
                </button>
              )}
              {templateTools && <button type="button" data-work-keywords="" aria-pressed={!hideKeys}
                aria-label={l("Keyword columns","关键字列")}
                title={hideKeys ? l("Show keywords","显示关键字") : l("Hide keywords","隐藏关键字")}
                onClick={()=>hideKeywords(!hideKeys)}>
                {hideKeys ? <EyeOff size={13}/> : <Eye size={13}/>}
              </button>}
              <button disabled={!rows.length || !!errors.length} onClick={exportPlan}>
                <Download size={13} />
                CSV
              </button>
            </div>
            <KeywordGrid
              columns={hideKeys ? [] : undefined}
              samples={displayed}
              draft={values}
              update={(next) =>
                setKeywordDraft(noteChanges(base, next).length ? { base, values: next } : undefined)
              }
              zh={l("en", "zh") === "zh"}
              disabled={busy}
              onKeywords={onKeywords ? openKeywords : undefined}
              leading={{
                checked: (s) => drag.range?.has(s.id) ?? shown.has(s.id),
                headers: (
                  <>
                    <th title={l("Drag to select rows. Ctrl/⌘ adds rows.","拖动选择多行，Ctrl/⌘ 追加。")}>#</th>
                    <th>{l("Sample · ID", "样本 · ID")}</th>
                    <th>{l("Events", "事件")}</th>
                    <th>{l("Current", "原孔位")}</th>
                    <th>{l("Target", "目标孔位")}</th>
                    <th className="pm-name-column">{l("Name", "样本名")}</th>
                    <th>{l("Specimen", "标本")}</th>
                    {templateTools&&<th>{l("Specimen No.","标本编号")}</th>}
                  </>
                ),
                render: (s) => {
                  const p = shown.get(s.id),
                    checked = !!p;
                  const owner = owners.get(s.id);
                  const current = platePosition(s.location, labels) || "—";
                  return (
                    <>
                      <td {...ops.handle(s.id,selectedOrder)} data-work-select={s.id}
                        title={l("Drag to select rows. Ctrl/⌘ adds rows.","拖动选择多行，Ctrl/⌘ 追加。")}
                        onPointerDown={e=>{ if(!renamePlate && !busy)drag.start(e,s.id);}}
                        onClickCapture={drag.ignoreDraggedClick}>
                        <label>
                          <input
                            type="checkbox"
                            disabled={renamePlate}
                            checked={drag.range?.has(s.id) ?? checked}
                            aria-label={s.name + " · " + s.id}
                            onChange={(e) =>
                              choose(e.target.checked ? [...ids, s.id] : ids.filter((id) => id !== s.id))
                            }
                          />
                          {p?.seq}
                        </label>
                      </td>
                      <td title={s.name + " · " + s.id}>
                        {s.name} · {s.id}
                      </td>
                      <td className="pm-events">{formatNumber(s.events, 0)}</td>
                      <td title={mappingHint(current, s.location?.plate, labels, l)}>{current}</td>
                      <td title={p && mappingHint(nextPosition(p), p.location?.plate, labels, l)} data-changed={p?.row.location !== undefined}>
                        {p ? nextPosition(p) : ""}
                      </td>
                      <td {...names.cell(s.id)} data-work-name={s.id} data-changed={p?.row.name !== undefined}
                        title={p?.row.name ?? s.name}
                        onKeyDown={e=>{
                          if (e.target===e.currentTarget && direct && !busy && !renamePlate && (e.key==="Enter" || e.key==="F2")) {
                            e.preventDefault(); setInline(s.id);
                          }
                        }}
                        onDoubleClick={()=>{
                          if (busy || renamePlate) return;
                          if (plan.naming === "custom" && !direct) {
                            if (!checked) choose([...ids,s.id]);
                            requestAnimationFrame(()=>dialog.current?.querySelector<HTMLInputElement>(
                              'input[data-work-rename="'+CSS.escape(s.id)+'"]')?.select());
                            return;
                          }
                          if (!direct) return;
                          setInline(s.id);
                        }}>
                        {inline === s.id ? (
                          <input data-work-rename={s.id} autoFocus maxLength={120} defaultValue={p?.row.name ?? s.name}
                            aria-label={l("Name","样本名")+" · "+s.id}
                            onFocus={e=>e.currentTarget.select()}
                            onBlur={()=>setInline(undefined)}
                            onKeyDown={e=>{
                              if(e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
                              e.stopPropagation(); e.preventDefault();
                              const value = e.currentTarget.value.trim();
                              if(e.key === "Enter" && value !== (p?.row.name ?? s.name)){
                                if(!checked) choose([...ids,s.id]);
                                patch({naming:"custom",edits:new Map(plan.naming === "custom" ? plan.edits : []).set(s.id,value)});
                              }
                              setInline(undefined);
                            }}
                          />
                        ) : !p ? (
                          s.name
                        ) : plan.naming === "custom" && !direct ? (
                          <input
                            aria-label={l("Name", "样本名") + " · " + s.id}
                            data-work-rename={s.id}
                            value={plan.edits.get(s.id) ?? s.name}
                            onFocus={e=>{e.currentTarget.dataset.start=e.currentTarget.value;}}
                            onKeyDown={e=>{
                              if(e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
                              e.stopPropagation(); e.preventDefault();
                              if(e.key === "Escape") patch({edits:new Map(plan.edits).set(s.id,e.currentTarget.dataset.start ?? s.name)});
                              e.currentTarget.blur();
                            }}
                            maxLength={120}
                            onPaste={(e) => {
                              const text = e.clipboardData.getData("text/plain");
                              if (!/[\r\n\t]/.test(text)) return;
                              e.preventDefault();
                              const names = pastedNames(
                                text,
                                sorted.map((row) => row.location),
                              );
                              if (!names)
                                return setError(
                                  l("Paste one name per checked sample.", "请为每个勾选的样本粘贴一个名称。"),
                                );
                              const edits = new Map(plan.edits);
                              sorted.forEach((row, i) => edits.set(row.id, names[i]));
                              patch({ edits });
                            }}
                            onChange={(e) => patch({ edits: new Map(plan.edits).set(s.id, e.target.value) })}
                          />
                        ) : (
                          (p.row.name ?? s.name)
                        )}
                      </td>
                      {templateTools&&owner&&!p?.row.new_specimen&&!p?.row.specimen_id?
                        ops.cell(s.id,"specimen",owner.node.name):<td
                        title={p && nextOwner(p)}
                        data-changed={!!(p?.row.new_specimen || p?.row.specimen_id)}
                      >
                        {p ? nextOwner(p) : (owner?.node.name ?? "—")}
                      </td>}
                      {templateTools&&(owner?ops.cell(s.id,"number",ops.number({specimen_id:owner.node.id})):<td>—</td>)}
                    </>
                  );
                },
              }}
            />
          </div>
        </div>
        {sharedWells && (
          <label className="pm-collision">
            <input type="checkbox" checked={shared} onChange={(e) => allow(e.target.checked)} />
            {l("Allow multiple samples in", "确认以下孔位共享多个样本")} {preview.shared.join(", ")}
          </label>
        )}
        <footer>
          <span role="status" data-error={!!error || !!errors.length}>
            {error ||
              (dirty && l("Apply or reset keyword edits first.", "请先应用或重置关键字修改。")) ||
              errors[0] ||
              (changes.length ? l("Changes", "变更") + " · " + changes.length : l("No changes", "未更改"))}
          </span>
          {dirty && (
            <>
              <button
                disabled={busy}
                onClick={() => {
                  setKeywordDraft(undefined);
                  setError("");
                }}
              >
                {l("Reset keywords", "重置关键字")}
              </button>
              <button
                className="pm-confirm pm-apply-keywords"
                disabled={busy}
                onClick={() => void saveKeywords()}
              >
                {l("Apply keywords", "应用关键字")} · {edits.length}
              </button>
            </>
          )}
          <button disabled={busy} onClick={discard}>
            {templateTools && !dirty && !changes.length ? l("Close", "关闭") : l("Cancel", "取消")}
          </button>
          <button className="pm-confirm" disabled={blocked} onClick={() => void apply()}>
            {l("Apply", "应用")}
          </button>
        </footer>
      </fieldset>
    </dialog>
  );
}

// Only saved sample definitions are transferable. The work list stays open
// under the preview so cancelling preserves row selection and draft settings.
function WorkTemplateActions({workspace, ops, sorted, complete, tools, dirty, l}: {
  workspace: Workspace;
  sorted: Sample[];
  ops: WorkRows;
  complete: boolean;
  tools: WorkTemplates;
  dirty: boolean;
  l: PlateLabel;
}) {
  const { blank, specimens } = tools;
  const ids = sorted.map(s => s.id);
  const sampleOK = complete && sorted.length > 0 && sorted.every(s => canDuplicateSample(s, workspace));
  const sources = complete ? wholeSpecimens(workspace, ids) : [];
  const specimenOK = sampleOK && sources.length > 0;
  const last = mergeDestinations(workspace).specimens.at(-1)?.node.id;
  const pending = l("Apply work list edits first.", "请先应用工作清单中的修改。");
  const sampleTitle = l("Duplicate as sample", "创建样本副本");
  const specimenTitle = l("Duplicate as specimen", "创建标本副本");
  return <div className="pm-work-templates" role="group" aria-label={l("Templates", "模板")}>
    <button type="button" data-work-template="new" disabled={dirty}
      title={dirty ? pending : l("New sample", "新建样本")} aria-label={l("New sample", "新建样本")}
      onClick={()=>blank.open({kind:"new",node:last})}>
      <FilePlus2 size={13}/>{l("New", "新建")}
    </button>
    <button type="button" data-work-template="duplicate-sample"
      title={dirty ? pending : sampleOK ? sampleTitle : l("Select ordinary samples.", "请选择普通样本。")}
      aria-label={sampleTitle} disabled={dirty || !sampleOK}
      onClick={() => blank.open({kind:"duplicate",sources:ids,node:last})}>
      <Copy size={13}/>{l("Duplicate sample", "样本副本")}
    </button>
    <button type="button" data-work-template="duplicate-specimen"
      title={dirty ? pending : specimenOK ? specimenTitle : l("Check all rows of each specimen.", "请勾选标本内的全部样本。")}
      aria-label={specimenTitle} disabled={dirty || !specimenOK}
      onClick={() => specimens.open({kind:"duplicate",sources})}>
      <Files size={13}/>{l("Duplicate specimen", "标本副本")}
    </button>
    <button type="button" data-work-template="import-sample" disabled={ops.disabled || !complete}
      aria-label={l("Import sample from template", "从模板新建样本")}
      title={dirty ? pending : l("Import sample from template", "从模板新建样本")}
      onClick={() => ops.openTemplate("sample",ids,undefined,last)}>
      <FileInput size={13}/>{l("Sample template…", "样本模板…")}
    </button>
    <button type="button" data-work-template="import-specimen" disabled={ops.disabled}
      aria-label={l("Import specimen from template", "从模板新建标本")}
      title={dirty ? pending : l("Import specimen from template", "从模板新建标本")}
      onClick={() => ops.openTemplate("specimen")}>
      <FolderInput size={13}/>{l("Specimen template…", "标本模板…")}
    </button>
  </div>;
}

function WorkPlans({labels,ops,jump,clearJump,tools, workspace, plate, type, direction, busy, dirty, l, done}: {
  labels:ReadonlyMap<string,string>;
  ops:WorkRows;
  jump?:string[];
  clearJump:()=>void;
  plate: string;
  type: PlateType;
  direction: Direction;
  tools: WorkTemplates;
  workspace: Workspace;
  busy: boolean;
  dirty: boolean;
  l: PlateLabel;
  done: () => void;
}) {
  const { blank } = tools;
  const [query, search] = useState("");
  const [selected, select] = useState<string[]>([]);
  const [offset, setOffset] = useState(0);
  const table=useRef<HTMLTableElement>(null);
  useLayoutEffect(()=>{
    if(!jump)return;
    const index=blank.rows.findIndex(r=>r.id===jump[0]);
    if(index<0)return;
    const page=Math.floor(index/64)*64;
    if(query||offset!==page){search("");setOffset(page);return;}
    const cell=Array.from(table.current?.querySelectorAll<HTMLElement>("[data-work-select]")??[])
      .find(el=>el.dataset.workSelect===jump[0]);
    if(cell){
      select(jump);cell.focus({preventScroll:true});cell.scrollIntoView({block:"nearest"});
    }
    clearJump();
  },[jump,query,offset,blank.rows]);
  const term = query.trim().toLocaleLowerCase();
  const loaded=new Map(workspace.samples.map(s=>[s.id,s]));
  const names = new Map(workspace.experiment_hierarchy?.nodes.map(node => [node.id, node.name]));
  const rows = blank.rows.map((r, i) => ({
    row: r,
    no: i+1,
    specimen: r.specimen_id ? names.get(r.specimen_id) ?? "—" : r.specimen_name ?? "—",
    well: platePosition(r.location, labels) || "—",
  })).filter(({row,specimen,well}) => !term ||
    [row.name,specimen,well,platePosition(row.location),ops.number(row)].some(value=>value.toLocaleLowerCase().includes(term)));
  const marks = new Set(selected);
  const marked = rows.filter(r=>marks.has(r.row.id)).map(r=>r.row.id);
  const last = blank.rows.at(-1);
  const destination = last?.specimen_name ?? names.get(last?.specimen_id ?? "");
  const canDuplicate = wholePendingSpecimens(workspace,blank.rows,marked).length > 0;
  const all = !!rows.length && marked.length === rows.length;
  const drag = useRowDrag(rows.map(r=>r.row.id), marked, select);
  const size = 64;
  const start = Math.min(offset, Math.max(0,Math.floor((rows.length-1)/size)*size));
  const end = Math.min(start+size,rows.length);

  const locked = dirty || busy;
  const nameCells = useNameCells(rows.slice(start,end).map(r=>r.row), !locked && !ops.disabled, l, ops.renameCells, blank.rows);
  return <fieldset className="pm-work-plans" disabled={busy}>
    <div className="pm-filter">
      <button data-plan-new="" disabled={locked} onClick={()=>blank.open({kind:"new"})}>
        <FilePlus2 size={13}/>{l("New sample", "新建样本")}
      </button>
      {blank.setPositions&&ops.actions(marked)}
      {blank.setPositions && <button type="button" data-work-template="duplicate-pending-sample"
        disabled={ops.disabled || !marked.length}
        title={marked.length
          ? l("Append unassigned copies to the last specimen", "追加到最后一个标本，不分配孔位")+" · "+destination
          : l("Check planned samples.", "请勾选预排样本。")}
        aria-label={l("Duplicate as sample","创建样本副本")}
        onClick={()=>void ops.duplicateSamples(marked)}>
        <Copy size={13}/>{l("Duplicate sample","样本副本")}
      </button>}
      <button type="button" data-work-template="duplicate-pending" disabled={locked || !canDuplicate}
        title={canDuplicate ? l("Duplicate as specimen","创建标本副本") :
          l("Select every row of a pending specimen.","请选齐未载入数据的标本内所有预排管。")}
        aria-label={l("Duplicate as specimen","创建标本副本")}
        onClick={() => tools.specimens.open({kind:"duplicate",pendingIds:marked})}>
        <Files size={13}/>{l("Duplicate specimen","标本副本")}
      </button>
      <button type="button" data-work-template="import-planned-sample" disabled={ops.disabled}
        aria-label={l("Import sample from template","从模板新建样本")}
        onClick={()=>ops.openTemplate("sample",marked)}>
        <FileInput size={13}/>{l("Sample template…","样本模板…")}
      </button>
      <button type="button" data-work-template="import-planned-specimen" disabled={ops.disabled}
        aria-label={l("Import specimen from template","从模板新建标本")}
        onClick={()=>ops.openTemplate("specimen")}>
        <FolderInput size={13}/>{l("Specimen template…","标本模板…")}
      </button>
      {blank.setPositions && <WorkPlanAssignment labels={labels} rows={blank.rows} workspace={workspace}
        selected={marked} disabled={locked} type={type} direction={direction} plate={plate}
        apply={next=>{blank.setPositions!(next);select([]);}}/>}
      <span>{drag.range?.size ?? marked.length} / {rows.length}</span>
      <input type="search" aria-label={l("Find planned samples", "查找预排样本")}
        placeholder={l("Sample, specimen, plate, well", "样本、标本、板、孔位")} value={query}
        onChange={e=>{search(e.target.value);setOffset(0);select([]);}} />
      {rows.length > size && <>
        <button disabled={!start} onClick={()=>setOffset(start-size)}>{l("Previous","上一页")}</button>
        {start+1}–{end} / {rows.length}
        <button disabled={end>=rows.length} onClick={()=>setOffset(start+size)}>{l("Next","下一页")}</button>
      </>}
    </div>
    {nameCells.controls}
    <div className="pm-list"><div className="pm-list-scroll">
      <table ref={table}>
        <thead><tr><th><label><input type="checkbox" data-plan-all=""
          aria-label={l("Select all matches","选择全部匹配项")} checked={all} disabled={!rows.length}
          ref={el=>{if(el)el.indeterminate=!!marked.length&&!all;}}
          onChange={()=>select(all ? [] : rows.map(r=>r.row.id))}/> #</label></th><th>{l("Specimen","标本")}</th><th>{l("Sample","样本")}</th>
          <th>{l("Plate · Well","板 · 孔")}</th><th>{l("Plots","图")}</th><th>{l("Gates","门")}</th>
          <th>{l("Keywords","关键字")}</th><th>{l("Specimen No.","标本编号")}</th>
          <th>{l("Template","模板")}</th><th>{l("Actions","操作")}</th></tr></thead>
        <tbody>{rows.slice(start,end).map(({row:r,no,specimen,well},i)=>{
          const before=ops.layout.before.get(r.id);
          const anchor=before && (start+i+1===end || before!==ops.layout.before.get(rows[start+i+1]?.row.id)) ? loaded.get(before) : undefined;
          return <Fragment key={r.id}>
          <tr data-work-plan={r.id} aria-selected={drag.range?.has(r.id) ?? marks.has(r.id)}>
            <td {...ops.handle(r.id,marked)} data-work-select={r.id} onPointerDown={e=>drag.start(e,r.id)} onClickCapture={drag.ignoreDraggedClick}>
              <label><input type="checkbox" aria-label={no+" · "+r.name} checked={drag.range?.has(r.id) ?? marks.has(r.id)}
                onChange={e=>select(e.target.checked ? [...marked,r.id] : marked.filter(id=>id!==r.id))}/>
                {no}</label>
            </td>{ops.cell(r.id,"specimen",specimen)}
            {ops.cell(r.id,"name",r.name,nameCells.cell(r.id))}
            <td title={mappingHint(well, r.location?.plate, labels, l)}>{well}</td><td>{r.template?.plots.length ?? 0}</td>
            <td>{r.template?.gates.length ?? 0}</td><td>{Object.keys(r.keywords ?? {}).length}</td>
            {ops.cell(r.id,"number",ops.number(r))}
            <td>{ops.template(r.id)}</td>
            <td>{([
              ["import",l("Import FCS","导入 FCS"),<FileInput size={13}/>],
              ["edit",l("Edit","编辑"),<Pencil size={13}/>],
              ["new",l("Duplicate","创建副本"),<Copy size={13}/>],
              ["remove",l("Remove plan","取消预排"),<Trash2 size={13}/>],
            ] as const).map(([kind,label,icon])=>
              <button key={kind} type="button" data-plan-action={kind} disabled={locked}
                aria-label={label+" · "+r.name} title={label} onClick={()=>blank.open({kind,id:r.id})}>
                {icon}{kind==="import" && " FCS"}
              </button>
            )}</td>
          </tr>
          {anchor&&<tr data-work-anchor={anchor.id}>
            <td {...ops.handle(anchor.id,[])}>↳</td><td colSpan={9}>{l("Before","插入位置在此样本之前")} · {anchor.name} · {platePosition(anchor.location, labels) || "—"}</td>
          </tr>}
          </Fragment>;
        })}
        {!term&&end===rows.length&&<tr data-work-empty="">
          <td {...ops.handle(undefined,[])}><button disabled={ops.disabled} title={l("Insert","插入")} onClick={e=>ops.emptyMenu(e.currentTarget)}>＋</button></td>
          {ops.cell(undefined,"specimen","")}{ops.cell(undefined,"name","")}<td colSpan={4}/>
          {ops.cell(undefined,"number","")}<td data-work-cell="template" onDoubleClick={e=>{
            if(e.target===e.currentTarget)ops.openTemplate("specimen");
          }}>{ops.template()}</td><td/>
        </tr>}
        </tbody>
      </table>
      {!rows.length && <p>{term ? l("No matches","没有匹配项") : l("No planned samples","暂无预排样本")}</p>}
    </div></div>
    <footer>
      <span role="status">{dirty ? l("Apply loaded sample edits first.", "请先应用已载入样本的修改。")
        : l("Planned samples contain no events.", "预排样本不含事件。")}</span>
      <button onClick={done}>{l("Back to loaded samples", "返回已载入样本")}</button>
    </footer>
  </fieldset>;
}

// Freeze the visible order for the whole gesture. The work list moves selected
// rows to the front on commit, so updating the selection mid-drag skips rows.
function useRowDrag(order: string[], selected: string[], commit: (ids: string[])=>void) {
  const [range, preview] = useState<Set<string>>();
  const cancel = useRef<()=>void>(()=>{});
  const dragged = useRef(false);
  useLayoutEffect(()=>()=>cancel.current(),[]);
  function start(e: PointerEvent<HTMLTableCellElement>, id: string) {
    if (e.button !== 0 || !e.isPrimary) return;
    cancel.current();
    dragged.current=false;
    const pointer=e.pointerId, origin=order.indexOf(id), add=e.ctrlKey||e.metaKey;
    const table=e.currentTarget.closest("table");
    let last=origin, next:string[]=[];
    function move(ev:globalThis.PointerEvent){
      if(ev.pointerId!==pointer) return;
      const row=document.elementFromPoint(ev.clientX,ev.clientY)?.closest("tr");
      if(!row || row.closest("table")!==table) return;
      const target=row.querySelector<HTMLElement>("[data-work-select]")?.dataset.workSelect;
      const end=target?order.indexOf(target):-1;
      if(end<0||end===last) return;
      dragged.current=true;
      last=end;
      const part=order.slice(Math.min(origin,end),Math.max(origin,end)+1);
      const ids=new Set(add?[...selected,...part]:part);
      next=[...ids];
      preview(ids);
    }
    function stop(){
      window.removeEventListener("pointermove",move);
      window.removeEventListener("pointerup",finish);
      window.removeEventListener("pointercancel",finish);
      window.removeEventListener("blur",stop);
      cancel.current=()=>{};
      preview(undefined);
    }
    function finish(ev:globalThis.PointerEvent){
      if(ev.pointerId!==pointer) return;
      stop();
      if(ev.type==="pointerup" && dragged.current)commit(next);
    }
    cancel.current=stop;
    window.addEventListener("pointermove",move);
    window.addEventListener("pointerup",finish);
    window.addEventListener("pointercancel",finish);
    window.addEventListener("blur",stop);
  }
  return {range,start,ignoreDraggedClick:(e:React.MouseEvent)=>{
    if(e.detail && dragged.current){e.preventDefault();e.stopPropagation();}
  }};
}
