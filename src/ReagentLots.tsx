import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, FileInput, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  isExpiredLot, isReagentLot, lotDownloadPage, LotError, maxLots, parseLots, putLot, qcParticles,
  readLotFile, readLotStore, saveLots, selectedLots, selectLot, validLotText,
  type LotIssue, type LotRow, type ReagentLot,
} from "./reagent-lots";
import "./styles/ReagentLots.css";

type Edit = { prior?: LotRow; lot: ReagentLot };
type Props = { zh: boolean; close: () => void; onSave?: (lots: ReagentLot[]) => void };

const messages: Record<LotIssue, [string, string]> = {
  name: ["Use the original SS######.lot filename.", "请使用原文件名 SS######.lot。"],
  unknown: ["File not listed. Enter the lot manually.", "文件未收录，请手动登记批号。"],
  mismatch: ["File differs from the published lot. Check the name and download.", "文件与公布的批号不符，请检查文件名和下载内容。"],
  unavailable: ["Cannot verify this file. Enter the lot manually.", "无法核对文件，请手动登记批号。"],
  invalid: ["Check the type, ID and date. Avoid paths and formula prefixes.", "请检查类型、批号和日期，勿填路径或公式前缀。"],
  duplicate: ["Lot ID already exists for this type.", "该类型已有此批号。"],
  capacity: ["Limit of 32 types or 500 lots reached.", "最多 32 种类型、500 个批号。"],
  changed: ["Lots changed in another tab. Close and reopen.", "批号已在其他标签页更新，请关闭后重新打开。"],
  storage: ["Cannot access browser storage.", "无法读写浏览器存储。"],
};

function initial() {
  let raw: string | null;
  try {
    raw = readLotStore();
  } catch {
    return { rows: [], blocked: true };
  }
  try {
    return { rows: parseLots(raw), raw };
  } catch {
    return { rows: [], raw, damaged: true };
  }
}

export function ReagentLots({ zh, close, onSave }: Props) {
  const l = (en: string, cn: string) => zh ? cn : en;
  const [opened] = useState(initial);
  const [rows, set] = useState<LotRow[]>(opened.rows);
  const [type, choose] = useState(qcParticles);
  const [edit, editing] = useState<Edit>();
  const [reset, clear] = useState(false);
  const [busy, wait] = useState(false);
  const [issue, report] = useState<LotIssue>();
  const [badDate, invalidDate] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const idField = useRef<HTMLInputElement>(null);
  const title = l("Reagent lots", "试剂批号");
  const locked = opened.blocked || (opened.damaged && !reset);
  const types = [...new Set([qcParticles, ...rows.map(row => row.type)])];
  const lots = rows.filter(row => row.type === type);
  const current = lots.find(row => row.active);
  const shown = edit?.lot ?? current;
  const muted = busy || !!locked;
  const invalid = badDate || (!!edit && !isReagentLot(edit.lot));
  const active = selectedLots(rows);
  const otherExpired = active.filter(lot => lot.type !== type && isExpiredLot(lot));
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const inEditor = !!edit;
  useLayoutEffect(() => {
    if (inEditor) idField.current?.select();
  }, [inEditor]);

  const change = (next: LotRow[], type: string) => {
    set(next);
    choose(type);
    editing(undefined);
    report(undefined);
    invalidDate(false);
  };
  const fail = (e: unknown) => report(e instanceof LotError ? e.issue : "unavailable");
  const commit = (finish: boolean) => {
    if (muted || invalid) return;
    try {
      const next = edit ? putLot(rows, edit.lot, edit.prior) : rows;
      if (!finish) {
        change(next, next[next.length - 1].type);
        return;
      }
      saveLots(next, opened.raw!);
      onSave?.(selectedLots(next));
      close();
    } catch (e) {
      fail(e);
    }
  };
  const updateDate = (expires: string, bad: boolean) => {
    invalidDate(bad);
    report(undefined);
    if (edit) editing({ ...edit, lot: { ...edit.lot, expires: expires || undefined } });
    else set(rows.map(row => row === current ? { ...row, expires: expires || undefined } : row));
  };
  const addFiles = async (files: File[]) => {
    if (muted || !files.length) return;
    if (files.length > maxLots) { report('capacity'); return; }
    report(undefined);
    wait(true);
    try {
      let next = rows;
      for (const file of files) {
        next = putLot(next, await readLotFile(file));
        if (!dialog.current?.open) return;
      }
      change(next, qcParticles);
    } catch (e) {
      fail(e);
    } finally {
      wait(false);
    }
  };
  const start = (prior?: LotRow) => {
    report(undefined);
    invalidDate(false);
    editing({ prior, lot: { type, id: prior?.id ?? "", expires: prior?.expires } });
  };
  const cancel = () => {
    if (edit) change(rows, type);
    else close();
  };
  const typeLabel = l("Reagent type", "试剂类型");
  const idLabel = l("Lot ID", "批号");
  const dateLabel = l("Expiration date", "有效期至");
  const qcName = l(qcParticles, "质控微球");
  return createPortal(
    <dialog ref={dialog} className="ff-preferences reagent-lots" aria-label={title}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Enter" && edit && e.target instanceof HTMLInputElement && !e.nativeEvent.isComposing) {
          e.preventDefault();
          commit(false);
        }
      }}
      onCancel={e => { e.preventDefault(); e.stopPropagation(); cancel(); }}
      onClose={e => e.stopPropagation()}>
      <header>
        <strong>{title}</strong>
        <button type="button" aria-label={l("Close", "关闭")} onClick={close}><X size={15} /></button>
      </header>
      <section className="rl-body">
        {opened.blocked && <span role="alert">{l(...messages.storage)}</span>}
        {opened.damaged && !reset && (
          <div className="rl-actions">
            <span role="alert">{l("Saved lot list is invalid.", "保存的批号列表无效。")}</span>
            <button type="button" onClick={() => clear(true)}>{l("Start over", "重建列表")}</button>
          </div>
        )}
        <fieldset disabled={muted}>
          <legend>{edit
            ? edit.prior ? l("Edit lot", "编辑批号") : l("New lot", "新建批号")
            : l("Active lot for new samples", "新样本使用的批号")}</legend>
          <div className="rl-line">
            <label htmlFor="rl-type">{typeLabel}</label>
            {edit ? (
              <>
                <input id="rl-type" list="rl-types" value={edit.lot.type} maxLength={64} autoComplete="off"
                  aria-invalid={!validLotText(edit.lot.type)}
                  onChange={e => { report(undefined); editing({ ...edit, lot: { ...edit.lot, type: e.target.value } }); }} />
                <datalist id="rl-types">{types.map(t => <option key={t} value={t} />)}</datalist>
              </>
            ) : (
              <select id="rl-type" value={type} disabled={badDate} onChange={e => change(rows, e.target.value)}>
                {types.map(t => {
                  const item = active.find(lot => lot.type === t);
                  return <option key={t} value={t}>{t === qcParticles ? qcName : t}
                    {item && t !== type && " · " + item.id + (isExpiredLot(item) ? " ⚠" : "")}</option>;
                })}
              </select>
            )}
          </div>
          <div className="rl-line">
            <label htmlFor="rl-id">{idLabel}</label>
            {edit ? (
              <input ref={idField} id="rl-id" value={edit.lot.id} maxLength={64} autoComplete="off"
                aria-invalid={!!edit.lot.id && !validLotText(edit.lot.id)}
                onChange={e => { report(undefined); editing({ ...edit, lot: { ...edit.lot, id: e.target.value } }); }} />
            ) : (
              <select id="rl-id" value={current?.id ?? ""} disabled={badDate}
                onChange={e => change(selectLot(rows, type, e.target.value), type)}>
                <option value="">{l("None", "无")}</option>
                {lots.map(row => <option key={row.id} value={row.id}>{row.id}
                  {!row.active && isExpiredLot(row) ? l(" · Expired", " · 已过期") : ""}</option>)}
              </select>
            )}
            {type === qcParticles && !edit && (
              <>
                <input ref={picker} hidden type="file" multiple accept=".lot" onChange={e => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = "";
                  void addFiles(files);
                }} />
                <button type="button" className="rl-import" disabled={badDate}
                  onClick={() => picker.current?.click()}>
                  <FileInput size={13} />{busy ? "…" : l("Import", "导入")}
                </button>
              </>
            )}
          </div>
          <div className="rl-line">
            <label htmlFor="rl-date">{dateLabel}</label>
            <input id="rl-date" type="date" lang={zh ? "zh-CN" : "en-US"} key={JSON.stringify([type,current?.id,inEditor])}
              value={shown?.expires ?? ""} max="9999-12-31" min="0001-01-01"
              disabled={!shown} aria-invalid={badDate}
              onChange={e => updateDate(e.target.value, !e.target.validity.valid)} />
            {shown && isExpiredLot(shown) && <span className="rl-warning" role="status">{l("Expired", "已过期")}</span>}
          </div>
          {!edit && (
            <div className="rl-line">
              <label htmlFor="rl-file">{l("Lot file", "批号文件")}</label>
              <output id="rl-file" title={current?.sha256 ? "SHA-256 " + current.sha256 : undefined}>
                {current?.file ?? (current ? l("Manual entry", "手动登记") : "—")}
              </output>
            </div>
          )}
          {!edit && (
            <div className="rl-actions">
              <button type="button" disabled={badDate} onClick={() => start()}>
                <Plus size={13} />{l("New", "新建")}
              </button>
              <button type="button" disabled={!current || !!current.file || badDate}
                title={current?.file ? l("Imported ID is fixed", "导入的批号不可改名") : undefined}
                onClick={() => start(current)}>
                <Pencil size={12} />{l("Edit", "编辑")}
              </button>
              <button type="button" disabled={!current} onClick={() =>
                change(rows.filter(row => row !== current), lots.length === 1 ? qcParticles : type)}>
                <Trash2 size={13} />{l("Remove", "移除")}
              </button>
              {type === qcParticles && (
                <a href={lotDownloadPage} target="_blank" rel="noopener noreferrer">
                  {l("Lot files", "批号文件下载")}<ExternalLink size={12} />
                </a>
              )}
            </div>
          )}
        </fieldset>
        {current?.file && !edit && <small>
          {l("ID from file name. Contents matched. Check the vial label.", "按文件名读取批号，内容已匹配。请核对瓶签和有效期。")}
        </small>}
        {(issue || badDate || (edit && !!edit.lot.id && invalid)) &&
          <span role="alert">{l(...messages[issue ?? "invalid"])}</span>}
      </section>
      <footer>
        <span>
          {l("This browser", "本机浏览器")}
          {active.length > 0 && !edit && l(" · " + active.length + " active", " · 已选 " + active.length)}
          {!!otherExpired.length && !edit && <span className="rl-warning">
            {l(" · " + otherExpired.length + " more expired", " · 其他过期 " + otherExpired.length)}
          </span>}
        </span>
        <button type="button" className="secondary" onClick={cancel}>{l("Cancel", "取消")}</button>
        {edit && <button type="button" className="secondary" disabled={invalid} onClick={() => commit(false)}>
          {edit.prior ? l("Update", "更新") : l("Add", "添加")}
        </button>}
        <button type="button" className="rl-ok" disabled={invalid || muted} onClick={() => commit(true)}>
          {l("OK", "确定")}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
