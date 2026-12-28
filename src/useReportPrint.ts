import { useLayoutEffect, type RefObject } from "react";

export function useReportPrint(dialog: RefObject<HTMLDialogElement | null>, enabled: boolean) {
  // Chromium ignores named page sizes in a modal dialog's top layer.
  // Keep the same document, canvases and images mounted for printing.
  useLayoutEffect(() => {
    const d = dialog.current;
    if (!d || !enabled) return;
    let restore: (() => void) | undefined;
    const before = () => {
      if (restore || !d.matches(":modal") || document.querySelector("dialog.report-transfer[open]")) return;
      const active = document.activeElement;
      const positions = [d, ...d.querySelectorAll<HTMLElement>(".report-stage")].map((el) => ({
        el,
        x: el.scrollLeft,
        y: el.scrollTop,
      }));
      const page = [window.scrollX, window.scrollY] as const;
      d.close();
      d.show();
      restore = () => {
        if (!d.isConnected || !d.open) return;
        d.close();
        d.showModal();
        if (active instanceof HTMLElement && d.contains(active)) active.focus({ preventScroll: true });
        for (const { el, x, y } of positions) el.scrollTo(x, y);
        window.scrollTo(...page);
      };
    };
    const after = () => {
      const reset = restore;
      restore = undefined;
      reset?.();
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
      after();
    };
  }, [enabled, dialog]);
}
