type Confirmation = {
  title: string;
  action: string;
  zh: boolean;
  danger?: boolean;
  cancel?: string;
  owner?: HTMLElement | null;
};

let active: HTMLDialogElement | undefined;

// Install before workspace hotkeys and capture-phase outside-click handlers.
// The browser still supplies button activation and native modal inertness.
export function installConfirmationGuards() {
  const shield = (event: Event) => {
    if (active?.open && event.composedPath().includes(active)) event.stopImmediatePropagation();
  };
  window.addEventListener("pointerdown", shield, true);
  window.addEventListener("mousedown", shield, true);
  window.addEventListener("keydown", (event) => {
    const dialog = active;
    if (!dialog?.open || !event.composedPath().includes(dialog)) return;
    event.stopImmediatePropagation();
    if (event.isComposing) return;
    if (event.key === "Escape" || (event.repeat && ["Enter", " "].includes(event.key))) {
      event.preventDefault();
      if (event.key === "Escape" && !event.repeat) dialog.close();
    } else if (event.key === "Tab") {
      event.preventDefault();
      const buttons = dialog.querySelectorAll("button");
      const index = Array.from(buttons).findIndex(b => b === document.activeElement);
      buttons[index < 0 ? (event.shiftKey ? 1 : 0) : 1 - index].focus();
    }
  }, true);
}

export function askConfirmation(message: string, options: Confirmation): Promise<boolean> {
  if (active) return Promise.resolve(false);
  const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const owner = options.owner ?? trigger?.closest("dialog");
  const parent = owner?.closest("dialog");
  const stillOpen = () => (!owner || owner.isConnected) && (!parent || parent.open);
  if (!stillOpen()) return Promise.resolve(false);

  const dialog = document.createElement("dialog");
  dialog.className = "ff-confirmation";
  dialog.lang = options.zh ? "zh-CN" : "en";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "ff-confirm-title");
  dialog.setAttribute("aria-describedby", "ff-confirm-text");
  const title = document.createElement("h2");
  title.id = "ff-confirm-title";
  title.textContent = options.title;
  const detail = document.createElement("p");
  detail.id = "ff-confirm-text";
  detail.textContent = message;
  const actions = document.createElement("footer");
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.dataset.ffCancel = "";
  cancel.autofocus = true;
  cancel.textContent = options.cancel ?? (options.zh ? "取消" : "Cancel");
  const accept = document.createElement("button");
  accept.type = "button";
  accept.dataset.ffAccept = "";
  accept.textContent = options.action;
  if (options.danger) dialog.dataset.destructive = "";
  actions.append(cancel, accept);
  dialog.append(title, detail, actions);

  return new Promise(resolve => {
    let settled = false;
    const observer = new MutationObserver(() => {
      if (!stillOpen() || !dialog.isConnected || !dialog.open) finish(false);
    });
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      const valid = stillOpen() && dialog.isConnected && dialog.open;
      observer.disconnect();
      if (dialog.open) dialog.close();
      dialog.remove();
      active = undefined;
      const target = trigger?.isConnected && trigger !== document.body ? trigger : owner;
      if (stillOpen() && target?.isConnected) target.focus({ preventScroll: true });
      resolve(ok && valid);
    };
    dialog.addEventListener("close", () => finish(false));
    dialog.addEventListener("cancel", e => { e.preventDefault(); finish(false); });
    dialog.addEventListener("click", e => e.stopPropagation());
    // Keep activation in the user's click task for downloads and pickers.
    cancel.onclick = () => finish(false);
    accept.onclick = () => finish(true);
    active = dialog;
    document.body.append(dialog);
    try {
      dialog.showModal();
      cancel.focus({ preventScroll: true });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
    } catch {
      finish(false);
    }
  });
}
