import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ApiError, NETWORK_MESSAGE } from '../api';

export type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description: string;
  /** The word or name the owner must type (case-insensitive). */
  confirmText?: string;
  danger?: boolean;
  /** Extra inputs shown above the reason (e.g. a number of minutes). */
  children?: ReactNode;
  /** False while those extra inputs aren't valid yet. */
  canSubmit?: boolean;
  onConfirm: (v: { reason: string; confirm?: string }) => Promise<void>;
  onClose: () => void;
};

export function ConfirmDialog({ open, title, description, confirmText, danger, children, canSubmit = true, onConfirm, onClose }: ConfirmDialogProps) {
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setReason('');
      setTyped('');
      setError(null);
      setBusy(false);
      reasonRef.current?.focus();
    }
  }, [open]);

  if (!open) return null;

  const reasonOk = reason.trim().length >= 5;
  const typedOk = confirmText === undefined || typed.trim().toLowerCase() === confirmText.trim().toLowerCase();

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(confirmText === undefined ? { reason: reason.trim() } : { reason: reason.trim(), confirm: typed.trim() });
      onClose();
    } catch (e) {
      setError(
        e instanceof ApiError ? e.message : e instanceof TypeError ? NETWORK_MESSAGE : 'Something went wrong. Try again.',
      );
      setBusy(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (!busy) onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = dialogRef.current?.querySelectorAll<HTMLElement>('textarea, input, button:not(:disabled)');
    if (!items || items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="overlay" onKeyDown={onKeyDown}>
      <div ref={dialogRef} className="dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-t`}>
        <h2 id={`${id}-t`}>{title}</h2>
        <p>{description}</p>
        {children}
        <label htmlFor={`${id}-r`}>Why are you doing this?</label>
        <textarea ref={reasonRef} id={`${id}-r`} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        {confirmText !== undefined ? (
          <>
            <label htmlFor={`${id}-c`}>Type {confirmText} to confirm</label>
            <input id={`${id}-c`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </>
        ) : null}
        {error ? <p role="alert" className="error">{error}</p> : null}
        <div className="dialog-actions">
          <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={danger ? 'danger' : 'primary'} disabled={!reasonOk || !typedOk || !canSubmit || busy} onClick={submit}>
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}
