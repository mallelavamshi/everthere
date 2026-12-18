import { useState, type ReactNode } from 'react';
import { ConfirmDialog } from './ConfirmDialog';

export type Confirmed = { reason: string; confirm?: string };

/** One thing staff are about to do: the words on the dialog, what it asks for, and how to send it. */
export type Pending = {
  title: string;
  description: string;
  confirmText?: string;
  danger?: boolean;
  /** An extra number to ask for; with `confirmAgain` staff must type it a second time to confirm. */
  field?: { label: string; max: number; confirmAgain?: boolean };
  /** Sends it. A string it returns is shown as the success line; otherwise `success` is. */
  run: (v: Confirmed, n: number) => Promise<string | void>;
  success?: string;
};

/**
 * The shared "ask for a reason, send, say what happened, refresh" flow behind every staff action.
 * Call `ask` with what to do and render `dialog` once on the page.
 */
export function useConfirmedAction({ tell, refresh }: { tell: (message: string) => void; refresh: () => Promise<unknown> }): { ask: (p: Pending) => void; dialog: ReactNode } {
  const [pending, setPending] = useState<Pending | null>(null);
  const [num, setNum] = useState('');

  const ask = (p: Pending) => {
    setNum('');
    tell('');
    setPending(p);
  };

  const parsed = Number(num);
  const numOk = pending?.field ? /^\d+$/.test(num.trim()) && parsed >= 1 && parsed <= pending.field.max : true;

  const dialog = pending ? (
    <ConfirmDialog
      open
      title={pending.title}
      description={pending.description}
      confirmText={pending.field?.confirmAgain ? (numOk && num.trim() ? num.trim() : undefined) : pending.confirmText}
      danger={pending.danger}
      canSubmit={numOk && (!pending.field || num.trim() !== '')}
      onClose={() => setPending(null)}
      onConfirm={async (v) => {
        const message = await pending.run(v, parsed);
        tell(typeof message === 'string' ? message : (pending.success ?? ''));
        await refresh();
      }}
    >
      {pending.field ? (
        <>
          <label htmlFor="dialog-number">{pending.field.label}</label>
          <input id="dialog-number" inputMode="numeric" value={num} onChange={(e) => setNum(e.target.value)} autoComplete="off" />
        </>
      ) : null}
    </ConfirmDialog>
  ) : null;

  return { ask, dialog };
}
