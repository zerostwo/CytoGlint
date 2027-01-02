import { useEffect, useRef, useState } from "react";
import { Database, Pencil, RefreshCw, CircleUserRound } from "lucide-react";
import { api, type Drive } from "./library";
import { askConfirmation } from "./ask-confirmation";
import { fileSize } from "./import-progress";
import { useSinglePreference, saveSinglePreference } from "./ncf-opening";
import { setLocale } from "./locale-store";
import "./styles/PersonalSettings.css";

type Profile = { displayName: string; organization: string; revision: number };
type Account = {
  username: string;
  role: "owner" | "member";
  profile: Profile;
  storage: { used: number; quota: number; inputs: number; projects: number; pending: number };
  activity: { logins: number; sessions: number; seconds: number; last_login: number | null };
  linked: Drive[];
};

const driveNames = { google: "Google Drive", onedrive: "OneDrive", nextcloud: "Nextcloud" };

function duration(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

function ProfileEditor({
  initial,
  zh,
  close,
  saved,
}: {
  initial: Profile;
  zh: boolean;
  close: () => void;
  saved: (profile: Profile) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [draft, edit] = useState(initial);
  const [error, fail] = useState("");
  const [writing, save] = useState(false);
  const [conflict, setConflict] = useState(false);
  const dirty =
    draft.displayName !== initial.displayName || draft.organization !== initial.organization;
  const label = (cn: string, en: string) => (zh ? cn : en);
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const discard = async () => {
    if (writing) return;
    if (
      dirty &&
      !(await askConfirmation(
        label(
          "尚未保存的显示名和单位将丢失。",
          "Your unsaved display name and organization will be lost.",
        ),
        {
          title: label("放弃更改？", "Discard profile edits?"),
          action: label("放弃", "Discard"),
          owner: modal.current,
          zh,
        },
      ))
    )
      return;
    close();
  };
  const submit = async () => {
    if (!dirty || writing || conflict) return;
    save(true);
    fail("");
    try {
      const next = (await (await api("account", draft)).json()) as Profile;
      saved(next);
      window.dispatchEvent(new Event("cytoglint-profile"));
    } catch (e) {
      if (e instanceof Error && e.message === "profile_changed") {
        setConflict(true);
        fail(
          label(
            "其他标签页已修改资料。请先复制需要保留的内容，再取消并刷新资料。",
            "Profile changed in another tab. Copy any edits you want to keep, then cancel and refresh.",
          ),
        );
      } else
        fail(
          e instanceof Error
            ? e.message
            : label("保存失败，请重试。", "Could not save. Please retry."),
        );
    } finally {
      save(false);
    }
  };
  return (
    <dialog
      ref={modal}
      className="personal-editor"
      aria-labelledby="edit-profile-title"
      onCancel={(e) => {
        e.preventDefault();
        void discard();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id="edit-profile-title">{label("编辑个人资料", "Edit profile")}</h2>
        <p>
          {label(
            "资料仅自己可见。登录名和已有分析的署名保持不变。",
            "Only you can see this profile. Your login and analysis records stay unchanged.",
          )}
        </p>
        <label>
          {label("显示名", "Display name")}
          <input
            name="displayName"
            autoFocus
            autoComplete="off"
            maxLength={64}
            value={draft.displayName}
            readOnly={writing}
            placeholder={label("留空使用登录名", "Leave blank to use your login")}
            onChange={(e) => edit({ ...draft, displayName: e.currentTarget.value })}
          />
        </label>
        <label>
          {label("单位或实验室", "Organization or lab")}
          <input
            name="organization"
            autoComplete="off"
            maxLength={100}
            value={draft.organization}
            readOnly={writing}
            placeholder={label("选填", "Optional")}
            onChange={(e) => edit({ ...draft, organization: e.currentTarget.value })}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="personal-actions">
          <button type="button" disabled={writing} onClick={() => void discard()}>
            {label("取消", "Cancel")}
          </button>
          <button type="submit" disabled={writing || !dirty || conflict}>
            {writing ? label("正在保存…", "Saving…") : label("保存更改", "Save changes")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function PersonalStorage({ storage, zh }: { storage: Account["storage"]; zh: boolean }) {
  const { used, quota } = storage;
  const parts = [
    ["inputs", zh ? "源文件" : "Source files"],
    ["projects", zh ? "项目与自动保存" : "Projects & autosaves"],
    ["pending", zh ? "临时文件" : "Temporary files"],
  ] as const;
  return (
    <div className="personal-capacity">
      <div className="personal-title">
        <h3>
          <Database size={15} />
          {zh ? "个人空间" : "Personal storage"}
        </h3>
        <span>
          <b>{fileSize(used)}</b> / {fileSize(quota)}
        </span>
      </div>
      <div
        className="personal-bar"
        role="meter"
        aria-label={zh ? "已用空间" : "Storage used"}
        aria-valuemin={0}
        aria-valuemax={quota}
        aria-valuenow={Math.min(used, quota)}
        aria-valuetext={fileSize(used) + " / " + fileSize(quota)}
      >
        {parts.map(([key]) => (
          <i key={key} data-part={key} style={{ width: (100 * storage[key]) / quota + "%" }} />
        ))}
      </div>
      <dl>
        {parts.map(([key, title]) => (
          <div key={key}>
            <dt>
              <i data-part={key} />
              {title}
            </dt>
            <dd>{fileSize(storage[key])}</dd>
          </div>
        ))}
      </dl>
      <p className={used >= quota * 0.8 ? "near-limit" : ""}>
        {zh
          ? "可用额度 " + fileSize(Math.max(0, quota - used)) + "，共享文件和缓存不计入个人额度。"
          : fileSize(Math.max(0, quota - used)) +
            " available. Shared files and cache are excluded."}
      </p>
    </div>
  );
}

export default function PersonalSettings({ zh }: { zh: boolean }) {
  const label = (cn: string, en: string) => (zh ? cn : en);
  const [account, setAccount] = useState<Account>();
  const [fetchId, reload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [edit, setEdit] = useState(false);
  const [error, fail] = useState("");
  const single = useSinglePreference();
  const [prefError, warn] = useState(false);
  const [saved, setSaved] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    fail("");
    setLoading(true);
    void api("account", undefined, controller.signal)
      .then((r) => r.json())
      .then((data: Account) => {
        if (!controller.signal.aborted) setAccount(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [fetchId]);
  const refresh = (
    <button
      className="personal-refresh"
      aria-label={label("刷新资料", "Refresh account")}
      title={label("刷新资料", "Refresh account")}
      type="button"
      disabled={loading}
      onClick={() => {
        setSaved(false);
        reload((i) => i + 1);
      }}
    >
      <RefreshCw size={14} />
    </button>
  );
  const name = account?.profile.displayName || account?.username || "";
  const close = () => {
    setEdit(false);
    requestAnimationFrame(() => editButton.current?.focus());
  };
  return (
    <section className="personal-settings" aria-busy={loading}>
      {error && (
        <div role="alert">
          {error} {!account && refresh}
        </div>
      )}
      {!account && loading && <p role="status">{label("正在读取账号…", "Loading account…")}</p>}
      {account && (
        <>
          <div className="personal-identity">
            <span className="personal-avatar" aria-hidden="true">
              {Array.from(name)[0]?.toUpperCase()}
            </span>
            <div className="personal-name">
              <div>
                <bdi title={name}>{name}</bdi>
                <span>
                  {account.role === "owner" ? label("所有者", "Owner") : label("成员", "Member")}
                </span>
              </div>
              <p>
                <bdi>@{account.username}</bdi>
                {account.profile.organization && (
                  <>
                    {" "}
                    · <bdi>{account.profile.organization}</bdi>
                  </>
                )}
              </p>
            </div>
            <button
              ref={editButton}
              type="button"
              disabled={loading}
              onClick={() => {
                setSaved(false);
                setEdit(true);
              }}
            >
              <Pencil size={13} />
              {label("编辑资料", "Edit profile")}
            </button>
            {refresh}
          </div>
          {saved && <p role="status">{label("个人资料已保存。", "Profile saved.")}</p>}
          <PersonalStorage storage={account.storage} zh={zh} />
          <div className="personal-summary">
            <h3>
              <CircleUserRound size={15} />
              {label("账号概况", "Account activity")}
            </h3>
            <dl>
              <div>
                <dt>{label("上次登录", "Last sign-in")}</dt>
                <dd>
                  {account.activity.last_login
                    ? new Date(account.activity.last_login * 1000).toLocaleString(
                        zh ? "zh-CN" : "en-US",
                        { dateStyle: "medium", timeStyle: "short" },
                      )
                    : "—"}
                </dd>
              </div>
              <div>
                <dt>{label("累计活跃时长", "Total active time")}</dt>
                <dd>{duration(account.activity.seconds)}</dd>
              </div>
              <div>
                <dt>{label("已连接云盘", "Linked drives")}</dt>
                <dd>
                  {account.linked.map((d) => driveNames[d]).join(", ") || label("未连接", "None")}
                </dd>
              </div>
            </dl>
          </div>
        </>
      )}
      <div className="personal-preferences">
        <h3>{label("此浏览器的个人偏好", "Preferences on this browser")}</h3>
        <label>
          <span>{label("界面语言", "Language")}</span>
          <select
            name="accountLanguage"
            value={zh ? "zh-CN" : "en-US"}
            onChange={(e) => setLocale(e.target.value === "zh-CN" ? "zh-CN" : "en-US")}
          >
            <option value="en-US">English</option>
            <option value="zh-CN">简体中文</option>
          </select>
        </label>
        <label>
          <span>{label("NCF 载入方式", "Open multi-acquisition NCF files")}</span>
          <select
            name="ncfOpening"
            value={single ? "single" : "auto"}
            onChange={(e) => {
              const one = e.target.value === "single";
              try {
                saveSinglePreference(one);
                warn(false);
              } catch {
                warn(true);
              }
            }}
          >
            <option value="auto">{label("自动", "Automatic")}</option>
            <option value="single">
              {label("优先打开所选采集", "Selected acquisition first")}
            </option>
          </select>
        </label>
        {prefError && (
          <p role="alert">
            {label("浏览器未能保存偏好。", "Browser preferences could not be saved.")}
          </p>
        )}
        <p>
          {single
            ? label(
                "下次优先载入所选采集，其他孔按需读取。已保存版本不受影响。",
                "Load the selected acquisition first and read other wells on demand. Saved versions stay unchanged.",
              )
            : label(
                "大文件按孔读取，较小的实验可整体载入。已保存版本不受影响。",
                "Large experiments open by well. Smaller ones open together. Saved versions stay unchanged.",
              )}
        </p>
      </div>
      {edit && account && (
        <ProfileEditor
          initial={account.profile}
          zh={zh}
          close={close}
          saved={(profile) => {
            setAccount({ ...account, profile });
            setSaved(true);
            close();
          }}
        />
      )}
    </section>
  );
}
