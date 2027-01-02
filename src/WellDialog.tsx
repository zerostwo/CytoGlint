import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import "./styles/WellDialog.css";

export function WellDialog({
  title,
  children,
  zh,
  cancel,
  apply,
  label,
  busy = false,
  disabled = false,
}: {
  title: string;
  children: ReactNode;
  zh: boolean;
  cancel: () => void;
  apply: () => void;
  label: string;
  busy?: boolean;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      className="ff-preferences well-dialog"
      ref={ref}
      aria-labelledby="well-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) cancel();
      }}
    >
      <header>
        <b id="well-title">{title}</b>
        <button disabled={busy} aria-label={zh ? "关闭" : "Close"} onClick={cancel}>
          <X size={15} />
        </button>
      </header>
      <div className="well-message">{children}</div>
      <footer>
        <button className="secondary" disabled={busy} onClick={cancel}>
          {zh ? "取消" : "Cancel"}
        </button>
        <button className="primary" disabled={busy || disabled} onClick={apply}>
          {label}
        </button>
      </footer>
    </dialog>
  );
}

export function useWellConfirmation(zh: boolean, hosted = false) {
  const [question, ask] = useState<{ name: string; resolve: (ok: boolean) => void }>();
  const pending = useRef<((ok: boolean) => void) | undefined>(undefined);
  useLayoutEffect(() => () => pending.current?.(false), []);
  function finish(ok: boolean) {
    pending.current = undefined;
    ask(undefined);
    question?.resolve(ok);
  }
  function confirmClose(name: string) {
    if (pending.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      pending.current = resolve;
      ask({ name, resolve });
    });
  }
  const dialog = question && (
    <WellDialog
      zh={zh}
      title={zh ? "放弃临时编辑？" : "Discard temporary edits?"}
      cancel={() => finish(false)}
      apply={() => finish(true)}
      label={zh ? "放弃并切换" : "Discard and switch"}
    >
      <strong>{question.name}</strong>
      <p>
        {hosted ? (zh
          ? "切换样本将关闭此孔，未保存的编辑会丢失。要保留修改，请取消并切回该孔，选择「保存当前孔」。"
          : "Switching samples will close this well and discard its unsaved edits. To keep them, cancel, return to this well and choose Save well.")
          : zh
          ? "切换样本将关闭此孔，未保存的临时编辑会丢失。要保留修改，请取消并切回该孔，先下载 JSON。"
          : "Switching samples will close this well and discard its unsaved edits. To keep them, cancel, return to this well and download its JSON first."}
      </p>
    </WellDialog>
  );
  return { confirmClose, dialog };
}
