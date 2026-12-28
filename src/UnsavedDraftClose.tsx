import {useEffect, useId, useRef, useState} from 'react';
import {useI18n} from './i18n';

export interface UnsavedDraftCloseOptions {
  dirty: boolean;
  blocked: boolean;
  /** A replacement child dialog owns Escape while this editor is hidden. */
  suspended?: boolean;
  onClose: () => void;
  onApply: () => Promise<boolean>;
  /** Already localized validation/backend error; updates while the prompt remains open. */
  error?: string;
  canApply?: boolean;
  applyDisabledReason?: string;
}

/** The native modal makes the underlying editor inert and traps keyboard focus. */
export function UnsavedDraftClose({open, pending, error = '', canApply = true,
  applyDisabledReason = '', onApply, onDiscard, onKeepEditing}: {
  open: boolean; pending: boolean; error?: string; canApply?: boolean;
  applyDisabledReason?: string; onApply: () => void; onDiscard: () => void;
  onKeepEditing: () => void;
}) {
  const {t, diagnostic} = useI18n();
  const id = useId(), dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open || !dialog.current) return;
    const element = dialog.current;
    element.showModal();
    keep.current?.focus();
    return () => { if (element.open) element.close(); };
  }, [open]);
  if (!open) return null;
  return <dialog ref={dialog} className="unsaved-draft-close" aria-labelledby={`${id}-title`}
    aria-describedby={`${id}-description`} aria-busy={pending}
    onCancel={event => {event.preventDefault(); if (!pending) onKeepEditing();}}>
    <header><h2 id={`${id}-title`}>{t('unsavedDraft.title')}</h2></header>
    <p id={`${id}-description`}>{t('unsavedDraft.description')}</p>
    {!canApply && applyDisabledReason && <p className="alert warning">{applyDisabledReason}</p>}
    {error && <p className="inline-error" role="alert">{diagnostic(t(error))}</p>}
    {pending && <p role="status">{t('unsavedDraft.applying')}</p>}
    <footer>
      <button className="button primary" disabled={pending || !canApply} onClick={onApply}>{t('unsavedDraft.apply')}</button>
      <button className="button" disabled={pending} onClick={onDiscard}>{t('unsavedDraft.discard')}</button>
      <button ref={keep} className="button" disabled={pending} onClick={onKeepEditing}>{t('unsavedDraft.keep')}</button>
    </footer>
  </dialog>;
}

const focusable = 'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])';

/** Only wire frame X/backdrop through requestClose. Explicit Cancel remains the owner's action. */
export function useUnsavedDraftClose(options: UnsavedDraftCloseOptions) {
  const latest = useRef(options);
  latest.current = options;
  const [open, setOpen] = useState(false), [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const promptOpen = useRef(false), applying = useRef(false), mounted = useRef(false);
  const origin = useRef<HTMLElement | null>(null), owner = useRef<HTMLElement | null>(null);

  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const keepEditing = () => {
    if (applying.current || latest.current.blocked) return;
    promptOpen.current = false;
    setOpen(false);
    // Run after React closes the native dialog; its background must no longer be inert.
    setTimeout(() => {
      if (!mounted.current) return;
      const trigger = origin.current;
      if (trigger?.isConnected && trigger.matches(focusable)) {trigger.focus(); return;}
      const parent = owner.current;
      if (!parent?.isConnected) return;
      const first = Array.from(parent.querySelectorAll<HTMLElement>(focusable)).find(element => element.getClientRects().length > 0);
      if (first) first.focus();
      else {if (!parent.hasAttribute('tabindex')) parent.setAttribute('tabindex', '-1'); parent.focus();}
    }, 0);
  };
  const requestClose = (trigger?: HTMLElement | null) => {
    const current = latest.current;
    if (current.blocked || applying.current || promptOpen.current) return;
    if (!current.dirty) {current.onClose(); return;}
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    origin.current = trigger?.matches(focusable) ? trigger : active;
    owner.current = trigger?.closest<HTMLElement>('[role="dialog"]')
      ?? trigger?.querySelector<HTMLElement>('[role="dialog"]')
      ?? active?.closest<HTMLElement>('[role="dialog"]') ?? null;
    setFailure(null); promptOpen.current = true; setOpen(true);
  };
  const handlers = useRef({requestClose, keepEditing});
  handlers.current = {requestClose, keepEditing};
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || latest.current.suspended ||
          document.querySelector('.ordinary-slider[data-dragging]')) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (promptOpen.current) handlers.current.keepEditing();
      else handlers.current.requestClose();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, []);
  const apply = async () => {
    const current = latest.current;
    if (applying.current || current.blocked || current.canApply === false) return;
    applying.current = true; setPending(true); setFailure(null);
    try {
      const saved = await current.onApply();
      if (!mounted.current) return;
      if (saved) current.onClose();
      else setFailure('unsavedDraft.failed');
    } catch (cause) {
      if (mounted.current) setFailure(cause instanceof Error ? cause.message : String(cause));
    } finally {
      applying.current = false;
      if (mounted.current) setPending(false);
    }
  };
  return {
    requestClose,
    confirmation: <UnsavedDraftClose open={open} pending={pending || options.blocked}
      canApply={options.canApply} applyDisabledReason={options.applyDisabledReason}
      error={options.error || failure || ''} onApply={() => void apply()}
      onDiscard={() => {if (!applying.current && !latest.current.blocked) latest.current.onClose();}}
      onKeepEditing={keepEditing}/>,
  };
}
