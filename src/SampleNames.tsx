import {
  useState,
  type RefObject,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { organizeSamples, renameSample } from "./bridge";
import { checkSampleLocation, platePosition, type RenameLayout } from "./plate-edit";
import type { PlateCommands } from "./view-scale";
import { useI18n } from "./i18n";
import { api } from "./library";
import { TreeDialog } from "./TreeCommands";
import type { Acquisition, Snapshot } from "./ncf-data";
import type { Sample, Workspace } from "./types";

// Activate a navigator row immediately. Keep rename on the same explicit
// F2 and context-menu commands used by the experiment tree.
export function sampleRowActions<T>(
  busy:boolean,open:(sample:T)=>void,rename:(sample:T)=>void,
) {
  return (sample:T)=>{
    const edit = (event: MouseEvent | KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) rename(sample);
    };
    return {
      onClick(event: MouseEvent) {
        if (!busy && event.detail < 2) open(sample);
      },
      onContextMenu: edit,
      onKeyDown(event: KeyboardEvent) {
        if (
          event.key === "F2" ||
          event.key === "ContextMenu" ||
          (event.shiftKey && event.key === "F10")
        )
          edit(event);
      },
    };
  };
}

type Target = {
  original: string;
  value: string;
  detail: string;
  scope: "project" | "library" | "offline";
  placement?: { layout: RenameLayout; sample: Sample };
  save: (name: string | null, location?: NonNullable<Sample["location"]>, share?: boolean) => Promise<void>;
};

// Apply names after matching source metadata. Never rename a dataset, a
// source link, or an acquisition passed to the loader or well cache.
export function displaySampleNames(view: Workspace | null, wellName?: string) {
  if (!view || (!wellName && !view.samples.some((s) => s.display_name)))
    return view;
  return {
    ...view,
    samples: view.samples.map((s) => {
      const name = (s.id === view.active_id && wellName) || s.display_name;
      return name ? { ...s, name, sourceName: s.name } : s;
    }),
  };
}

export function useSampleNames(
  snapshot: Snapshot | undefined,
  locked: RefObject<boolean>,
  publish: (view: Workspace) => void,
  plateCommands: RefObject<PlateCommands | null>,
) {
  const [target, edit] = useState<Target>();
  // A read-only NCF can have many unopened wells, each with its own engine.
  // Keep the authoritative metadata revision for the currently loaded file.
  const [changes, change] = useState(
    () => new Map<string, { name: string | null; rev: number }>(),
  );
  const key = (s: Acquisition) => snapshot!.sha + "/" + s.id;
  const nameFor = (s: Acquisition) => {
    const edited = changes.get(key(s));
    return (edited ? edited.name : s.displayName) ?? s.name;
  };
  function editTube(s: Acquisition) {
    if (!snapshot || locked.current) return;
    const { library, sha } = snapshot;
    const id = key(s);
    const rev = changes.get(id)?.rev ?? s.nameRevision ?? 0;
    edit({
      original: s.name,
      value: nameFor(s),
      detail: [s.group, s.well, "SD " + s.id].filter(Boolean).join(" · "),
      scope: library ? "library" : "offline",
      save: async (name) => {
        let next = rev;
        if (library) {
          const path =
            "metadata/" +
            library.key +
            "/" +
            encodeURIComponent(s.id) +
            "?sha=" +
            sha;
          const result = await (
            await api(path, { sample_name: name, rev })
          ).json();
          if (result.ok !== true || result.rev !== rev + 1)
            throw Error("Unexpected metadata revision");
          next = result.rev;
        }
        change((prev) => new Map(prev).set(id, { name, rev: next }));
      },
    });
  }
  function editSample(s: Sample) {
    if (locked.current) return;
    const layout = !snapshot && plateCommands.current?.renameLayout?.();
    const placement = layout && !layout.workspace.ncf_ordinary_restoration && !layout.workspace.ncf_spectral_restoration &&
      layout.workspace.samples.includes(s) ? { layout, sample: s } : undefined;
    edit({
      original: s.sourceName ?? s.name,
      value: s.name,
      detail: [platePosition(s.location, placement?.layout.labels), s.id]
        .filter(Boolean)
        .join(" · "),
      scope: "project",
      placement,
      save: async (name, location, share) => {
        if (locked.current) throw Error("Busy");
        if (placement) {
          const current = plateCommands.current?.renameLayout?.();
          if (current?.workspace !== placement.layout.workspace ||
              current.reservations !== placement.layout.reservations || current.layouts !== placement.layout.layouts)
            throw Error("Workspace changed. Select the sample again.");
        }
        if (!location) return publish(await renameSample(s.id, name));
        if (!placement) throw Error("Source plate is read-only");
        // One organization edit gives the name and well a single undo step.
        const original = s.sourceName ?? s.name;
        const changed = (name ?? original) !== s.name;
        publish(await organizeSamples({
          rows: [{ sample_id: s.id, location, ...(changed ? { name: name ?? original } : {}) }],
          ...(share ? { allow_shared: true } : {}),
        }));
      },
    });
  }
  return {
    editTube,
    editSample,
    nameFor,
    dialog: target && (
      <SampleNameDialog target={target} close={() => edit(undefined)} />
    ),
  };
}

function SampleNameDialog({
  target,
  close,
}: {
  target: Target;
  close: () => void;
}) {
  const { locale, diagnostic } = useI18n();
  const zh = locale === "zh-CN";
  const [draft, setDraft] = useState(target.value);
  const placement = target.placement;
  const [plate, setPlate] = useState(placement?.sample.location?.plate ?? "");
  const [well, setWell] = useState(placement?.sample.location?.well ?? "");
  const [share, setShare] = useState(false);
  const location = placement && checkSampleLocation(placement.layout, placement.sample, plate, well);
  const labels = placement?.layout.labels;
  const plates = placement && new Set([
    ...(labels?.keys() ?? []),
    ...placement.layout.workspace.samples.flatMap(s => s.location ? [s.location.plate] : []),
    ...placement.layout.reservations.map(r => r.location.plate),
  ]);
  const [pending, setPending] = useState(false);
  const [error, fail] = useState("");
  const name = draft.trim();
  const restore = draft === target.original || name === target.original;
  const invalid =
    !restore &&
    (!name ||
      Array.from(name).length > 120 ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(draft));
  const disabled = pending || invalid || !!location?.issue || (!!location?.shared && !share) ||
    (name === target.value.trim() && !location?.location);
  async function save() {
    if (disabled) return;
    setPending(true);
    fail("");
    try {
      await target.save(restore ? null : name, location?.location, !!location?.shared && share);
      close();
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
      setPending(false);
    }
  }
  return (
    <TreeDialog
      title={zh ? "重命名样本" : "Rename sample"}
      zh={zh}
      disabled={disabled}
      pending={pending}
      onSubmit={save}
      onClose={close}
    >
      <div className="sample-name-editor">
        <strong>{target.detail}</strong>
        <div>
          {zh ? "原始名称" : "Original name"}　{target.original}
        </div>
        <label>
          {zh ? "样本名称" : "Sample name"}
          <input
            value={draft}
            autoComplete="off"
            disabled={pending}
            aria-invalid={invalid}
            onChange={(e) => {
              setDraft(e.target.value);
              fail("");
            }}
          />
        </label>
        {target.value !== target.original && (
          <button
            type="button"
            disabled={pending}
            onClick={() => setDraft(target.original)}
          >
            {zh ? "恢复原名" : "Restore original name"}
          </button>
        )}
        {invalid && (
          <span role="alert">
            {zh
              ? "请输入 1 至 120 个可见字符。"
              : "Enter 1 to 120 visible characters."}
          </span>
        )}
      </div>
      {placement && (
        <div className="sample-location-editor">
          <label>
            {labels ? (zh ? "板映射" : "Plate key") : (zh ? "板号" : "Plate")}
            <input value={plate} list="rename-plates" disabled={pending} maxLength={160} title={labels?.get(plate.trim())}
              aria-invalid={location?.issue === "plate"} placeholder={zh ? "未映射" : "Unmapped"}
              onChange={e => { setPlate(e.target.value); setShare(false); fail(""); }} />
            <datalist id="rename-plates">
              {Array.from(plates ?? []).map(p => <option key={p} value={p} label={labels?.get(p)} />)}
            </datalist>
          </label>
          <label>
            {zh ? "孔位" : "Well ID"}
            <input value={well} autoComplete="off" disabled={pending}
              aria-invalid={location?.issue === "well" || location?.issue === "reserved"} placeholder="A1"
              onChange={e => { setWell(e.target.value); setShare(false); fail(""); }} />
          </label>
          {location?.issue && <span role="alert">
            {location.issue === "reserved" ? (zh ? "此孔已预排样本。" : "Reserved for a pending sample.")
              : location.issue === "plate" ? (labels ? (zh ? "请输入有效的板标识。" : "Enter a valid plate key.")
                : (zh ? "请输入有效板号。" : "Enter a valid plate."))
              : (zh ? "请输入当前板型范围内的孔位。" : "Choose a well within the plate layout.")}
          </span>}
          {!!location?.shared && <label className="sample-location-shared">
            <input type="checkbox" checked={share} disabled={pending} onChange={e => setShare(e.target.checked)} />
            {zh ? "确认同孔多样本" : "Allow shared well"} · {location.shared}
          </label>}
        </div>
      )}
      <div className="sample-name-feedback">
        {error && <span role="alert">{diagnostic(error)}</span>}
        <small>
          {target.scope === "library"
            ? zh
              ? "确认后将名称保存到实验库。原始 NCF 文件保持不变。"
              : "Saves the name in the library. The original NCF stays unchanged."
            : target.scope === "offline"
              ? zh
                ? "此离线预览的名称仅在本次会话有效。"
                : "This offline preview keeps the name for this session."
              : zh
                ? "仅修改项目，原始采集数据保持不变。"
                : "Saved with the project. Original acquisition data stays unchanged."}
        </small>
      </div>
    </TreeDialog>
  );
}
