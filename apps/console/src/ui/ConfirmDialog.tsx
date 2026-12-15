import { useEffect, useId, useState } from 'react';
import { ApiError, NETWORK_MESSAGE } from '../api';

export type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description: string;
  /** The word or name the owner must type (case-insensitive). */
  confirmText?: string;
  danger?: boolean;
  onConfirm: (v: { reason: string; confirm?: string }) => Promise<void>;
  onClose: () => void;
};

export function ConfirmDialog({ open, title, description, confirmText, danger, onConfirm, onClose }: ConfirmDialogProps) {
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  useEffect(() => {
    if (open) {
      setReason('');
      setTyped('');
      setError(null);
      setBusy(false);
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
      setError(e instanceof ApiError ? e.message : NETWORK_MESSAGE);
      setBusy(false);
    }
  };

  return (
    <div className="overlay">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-t`}>
        <h2 id={`${id}-t`}>{title}</h2>
        <p>{description}</p>
        <label htmlFor={`${id}-r`}>Why are you doing this?</label>
        <textarea id={`${id}-r`} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        {confirmText !== undefined ? (
          <>
            <label htmlFor={`${id}-c`}>Type {confirmText} to confirm</label>
            <input id={`${id}-c`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </>
        ) : null}
        {error ? <p role="alert" className="error">{error}</p> : null}
        <div className="dialog-actions">
          <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={danger ? 'danger' : 'primary'} disabled={!reasonOk || !typedOk || busy} onClick={submit}>
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}
