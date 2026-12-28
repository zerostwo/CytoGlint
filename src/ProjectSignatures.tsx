import {preferences as spacePreferences} from "./space-context.ts";
import { createContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileSignature, KeyRound, X } from "lucide-react";
import { writeProject } from "./bridge";
import {
  attachProofs,
  projectDigest,
  signProject,
  registerKey,
  validPurpose,
  roles,
  maxEntries,
  type CheckedProof,
  type Role,
  type SigningKey,
} from "./project-signatures";
import type { Presentation } from "./project-presentation";
import "./styles/ProjectSignatures.css";

type History = WeakMap<object, CheckedProof[]>;
type Info = { signatureInfo?: string; signatureStamp?: string };
export const ProjectSignatureFields = createContext<Info>({});
const deviceId = "flowforge.project-signing.v1";
const empty: CheckedProof[] = [];
const titles = { author: ["Authorship", "作者"], review: ["Review", "复核"], approve: ["Approval", "批准"] };
function keyForBrowser(): SigningKey | undefined {
  try {
    const k = JSON.parse(spacePreferences.getItem(deviceId) ?? "null");
    if (typeof k?.id === "string" && typeof k?.key === "string" && k.key.length <= 180 && k.id.length <= 4096)
      return { id: k.id, key: k.key };
  } catch {
    /* Non-persistent sessions can still register a key. */
  }
}
function status(row: CheckedProof, digest: string, zh: boolean) {
  if (!row.valid) return zh ? "签名无效" : "Invalid signature";
  if (row.sourceMatches === false && row.record.digest === digest)
    return zh ? "载入文件不同" : "Loaded file differs";
  if (!digest) return zh ? "待核对" : "Not compared";
  if (row.record.digest !== digest) return zh ? "内容已变更" : "Content changed";
  return zh ? "快照一致" : "Snapshot matches";
}
function reportFields(rows: CheckedProof[], digest: string, zh: boolean): Info {
  const latest = rows.at(-1);
  if (!latest) return {};
  const { record: r, fingerprint, valid } = latest;
  const prefix = (zh ? "项目 · " : "Project · ") + status(latest, digest, zh);
  if (!valid || !digest) return { signatureInfo: prefix, signatureStamp: prefix };
  const role = titles[r.role][Number(zh)];
  // Reference the last signed snapshot explicitly, never certify a PDF or
  // imply that the saved layout itself contains an identity assertion.
  return {
    signatureInfo: [
      prefix,
      r.digest.slice(0, 12),
      role,
      (zh ? "自报姓名 " : "Name as entered ") + r.signer,
      r.time.slice(0, 19).replace("T", " ") + " UTC",
      (zh ? "密钥 " : "Key ") + fingerprint.slice(0, 16),
    ].join(" · "),
    signatureStamp: [
      prefix,
      r.digest.slice(0, 8),
      role,
      r.signer.slice(0, 18) + (r.signer.length > 18 ? "…" : ""),
    ].join(" · "),
  };
}
type Options = {
  owner: object | null;
  session: object;
  history: History;
  disabled: boolean;
  report: boolean;
  zh: boolean;
  presentation: () => Presentation | undefined;
};
export function useProjectSignatures({
  owner,
  session,
  history,
  disabled,
  report,
  zh,
  presentation,
}: Options) {
  const [open, show] = useState<object>();
  const [, refresh] = useState(0);
  const rows = history.get(session) ?? empty;
  const visible = !!owner && open === session;
  const needed = !!owner && (visible || (report && rows.length > 0));
  const config = needed ? presentation() : undefined;
  const stamp = needed ? JSON.stringify(config ?? null) : "";
  // Re-read only on an explicit review / signed report. Normal plots never
  // serialize all events or request any remote event data for this feature.
  const request = useMemo(
    () => (needed ? { owner, session, stamp, visible, config } : undefined),
    [owner, session, stamp, visible, needed],
  );
  const [snapshot, update] = useState<{ request: typeof request; digest: string; file?: string }>();
  useEffect(() => {
    if (!request) {
      update(undefined);
      return;
    }
    let active = true;
    (async () => {
      const file = await writeProject(request.config);
      if (typeof file !== "string") throw Error();
      const digest = await projectDigest(file);
      if (active) update({ request, digest, file: request.visible ? file : undefined });
    })().catch(() => {
      if (active) update({ request, digest: "" });
    });
    return () => {
      active = false;
    };
  }, [request]);
  const ready = snapshot?.request === request ? snapshot : undefined;
  const label = zh ? "项目签名与签名日志" : "Sign project and view signature log";
  return {
    openReview: owner && !disabled && !visible ? () => show(session) : undefined,
    pending: needed && !ready,
    fields: reportFields(rows, ready?.digest ?? "", zh),
    records: rows.map((row) => row.record),
    button: owner && (
      <>
        <button
          className="button ff-signature"
          title={label+" · Ctrl/⌘ G"}
          aria-keyshortcuts="Control+G Meta+G"
          aria-label={label}
          data-signed={rows.length > 0}
          aria-haspopup="dialog"
          disabled={disabled}
          onClick={() => show(session)}
        >
          <FileSignature size={15} />
        </button>
        {visible && (
          <SignatureDialog
            zh={zh}
            rows={rows}
            snapshot={ready}
            disabled={disabled}
            close={() => show(undefined)}
            append={(next) => {
              history.set(session, next);
              refresh((n) => n + 1);
            }}
          />
        )}
      </>
    ),
  };
}
function SignatureDialog({
  zh,
  rows,
  snapshot,
  disabled,
  close,
  append,
}: {
  zh: boolean;
  rows: CheckedProof[];
  snapshot?: { file?: string; digest: string };
  disabled: boolean;
  close: () => void;
  append: (next: CheckedProof[]) => void;
}) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const [device, useDevice] = useState<SigningKey | undefined>(keyForBrowser);
  const [signer, enter] = useState("");
  const [role, choose] = useState<Role>("author");
  const [comment, note] = useState("");
  const [filter, byRole] = useState("");
  const [name, byName] = useState("");
  const [error, fail] = useState("");
  const [waiting, wait] = useState(false);
  const [done, complete] = useState(false);
  const op = useRef<AbortController | undefined>(undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const digest = snapshot?.digest ?? "";
  const supported = !!(
    window.isSecureContext &&
    window.PublicKeyCredential &&
    navigator.credentials &&
    window.AuthenticatorAttestationResponse?.prototype.getPublicKey
  );
  const invalid = rows.some((row) => !row.valid);
  const person = { role, signer: signer.trim(), comment: comment.trim() };
  const selected = rows.filter(
    ({ record: r }) => (!name || r.signer === name) && (!filter || filter === r.role),
  );
  const names = [...new Set(rows.map((row) => row.record.signer))].sort();
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      op.current?.abort();
      el.close();
    };
  }, []);
  useLayoutEffect(() => {
    op.current?.abort();
    wait(false);
    op.current = undefined;
    complete(false);
  }, [snapshot, disabled]);
  const execute = async (create: boolean) => {
    const file = snapshot?.file;
    if (disabled || !file || !digest || waiting || op.current || invalid || rows.length >= maxEntries) return;
    const ctrl = new AbortController();
    op.current = ctrl;
    wait(true);
    fail("");
    complete(false);
    try {
      if (create) {
        const result = await registerKey(ctrl.signal);
        if (ctrl.signal.aborted) return;
        useDevice(result);
        try {
          spacePreferences.setItem(deviceId, JSON.stringify(result));
        } catch {
          /* tab only */
        }
        return;
      }
      if (!device) return;
      const next = await signProject(person, device, digest, rows, ctrl.signal);
      if (ctrl.signal.aborted) return;
      const signed = attachProofs(
        file,
        next.map((row) => row.record),
      );
      const url = URL.createObjectURL(new Blob([signed], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.download = "Analysis.signed.flowforge.json";
      anchor.href = url;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      append(next);
      byRole("");
      byName("");
      note("");
      complete(true);
    } catch {
      if (!ctrl.signal.aborted)
        fail(
          l(
            "Passkey cancelled or unavailable. No signature added.",
            "已取消或无法使用该通行密钥，未添加签名。",
          ),
        );
    } finally {
      if (op.current === ctrl) {
        op.current = undefined;
        wait(false);
      }
    }
  };
  const title = l("Project signatures", "项目签名");
  const log = l("Signature log", "签名日志");
  const key = l("Create a passkey", "创建通行密钥");
  const action = l("Sign and download JSON", "签名并下载 JSON");
  const roleLabel = l("Signature name", "签名类型");
  const signedBy = l("Signed by", "签署人");
  const comments = l("Comments", "备注");
  const dismiss = l("Close", "关闭");
  const choices = roles.map((id) => (
    <option key={id} value={id}>
      {titles[id][Number(zh)]}
    </option>
  ));
  const blocked =
    disabled || waiting || !snapshot?.file || invalid || rows.length >= maxEntries || !supported;
  return createPortal(
    <dialog
      ref={dialog}
      className="project-signatures"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
      aria-label={title}
    >
      <header>
        <FileSignature size={15} />
        <strong>{title}</strong>
        <code title={digest}>{digest ? digest.slice(0, 16) : "…"}</code>
        <button aria-label={dismiss} onClick={close}>
          <X size={15} />
        </button>
      </header>
      <fieldset disabled={blocked}>
        <label>
          {signedBy}
          <input maxLength={48} value={signer} autoComplete="off" onChange={(e) => enter(e.target.value)} />
        </label>
        <label>
          {roleLabel}
          <select value={role} onChange={(e) => choose(e.target.value as Role)}>
            {choices}
          </select>
        </label>
        <label className="ps-note">
          {comments}
          <input maxLength={256} value={comment} onChange={(e) => note(e.target.value)} />
        </label>
      </fieldset>
      <div className="ps-action">
        {device ? (
          <button
            className="button compact"
            disabled={blocked}
            title={l("Register another passkey on this device", "在此设备注册新的通行密钥")}
            onClick={() => void execute(true)}
          >
            <KeyRound size={13} />
            {l("New passkey", "新通行密钥")}
          </button>
        ) : (
          <button className="button compact" disabled={blocked} onClick={() => void execute(true)}>
            <KeyRound size={13} />
            {key}
          </button>
        )}
        <button
          className="button primary compact"
          disabled={blocked || !device || !validPurpose(person)}
          onClick={() => void execute(false)}
        >
          {action}
        </button>
      </div>
      <p>
        {l(
          "Covers this project snapshot. Name is self-declared. Check the key fingerprint with the signer.",
          "签名只对应当前项目快照。姓名由签署人填写，请与本人核对密钥指纹。",
        )}
      </p>
      {!supported || invalid || error || (snapshot && !digest) || rows.length >= maxEntries ? (
        <p role="alert">
          {!supported
            ? l("Signing requires passkey support.", "签署需要浏览器支持通行密钥。")
            : invalid
              ? l(
                  "Invalid signature history. Reopen the original copy.",
                  "签名日志未通过核对，请打开原始副本。",
                )
              : rows.length >= maxEntries
                ? l("Signature log is full.", "签名已达上限。")
                : error || l("Failed to read the project.", "项目读取失败。")}
        </p>
      ) : (
        <p role="status">
          {!snapshot
            ? l("Checking project…", "正在核对项目…")
            : waiting
              ? l("Waiting for passkey…", "等待通行密钥…")
              : done
                ? l("Signed copy prepared. Keep the downloaded JSON.", "已生成签名副本，请保留下载的 JSON。")
                : device
                  ? l("Passkey selected on this browser.", "此浏览器已选择通行密钥。")
                  : l(
                      "Create a passkey to sign. Only its public reference stays in this browser.",
                      "签署前请创建通行密钥。此网页只在浏览器内保留公钥和标识。",
                    )}
        </p>
      )}
      <div className="ps-filters">
        <strong>
          {log} · {selected.length}
        </strong>
        <select
          aria-label={l("Filter by signature name", "按签名类型筛选")}
          value={filter}
          onChange={(e) => byRole(e.target.value)}
        >
          <option value="">{l("All roles", "全部类型")}</option>
          {choices}
        </select>
        <select
          aria-label={l("Filter by signer", "按签署人筛选")}
          value={name}
          onChange={(e) => byName(e.target.value)}
        >
          <option value="">{l("All signers", "全部签署人")}</option>
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>
      <div className="ps-list">
        <table aria-label={log}>
          <thead>
            <tr>
              {[l("Time · UTC", "时间 · UTC"), roleLabel, signedBy, comments, l("Status", "状态")].map(
                (h) => (
                  <th key={h}>{h}</th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {[...selected].reverse().map(({ record: r, valid, fingerprint }, i) => (
              <tr
                key={i}
                data-match={
                  valid && digest === r.digest && selected[selected.length - 1 - i].sourceMatches !== false
                }
              >
                <td>{r.time.slice(0, 19).replace("T", " ")}</td>
                <td>{titles[r.role][Number(zh)]}</td>
                <td>{r.signer}</td>
                <td>{r.comment || "—"}</td>
                <td>
                  <details>
                    <summary>{status(selected[selected.length - 1 - i], digest, zh)}</summary>
                    {l("Snapshot", "快照")}
                    <code>{r.digest}</code>
                    {fingerprint && (
                      <>
                        {l("Key", "密钥")}
                        <code>{fingerprint}</code>
                      </>
                    )}
                    {r.origin}
                    <div>{r.comment}</div>
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!selected.length && <p>{l("No signatures", "暂无签名")}</p>}
      </div>
      <footer>
        <button className="button compact" onClick={close}>
          {dismiss}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
