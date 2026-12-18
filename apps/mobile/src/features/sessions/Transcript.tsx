import { useState } from 'react';
import clsx from 'clsx';
import { ApiError, friendlyMessage } from '../../lib/api';
import { haptics } from '../../lib/native';
import { Button, Field, Sheet, toast } from '../../ui';
import { reportReply } from '../plan/rulesApi';
import type { TranscriptLine } from '../../lib/queries';
import { clockLabel } from './sessionCopy';

/**
 * The lines a parent sees: only what the child and the avatar said (system lines are internal), and never a turn
 * with no words (an empty "Mia said" bubble, device test P-5).
 */
export const shownLines = (lines: TranscriptLine[]): TranscriptLine[] =>
  lines.filter((l) => (l.role === 'User' || l.role === 'Assistant') && typeof l.text === 'string' && l.text.trim() !== '');

/** The conversation as chat bubbles: the avatar on the left, the child on the right, each with its time (epoch ms). */
export function Transcript({ lines, childName, avatarName = 'Your avatar', sessionId }: { lines: TranscriptLine[]; childName: string; avatarName?: string; sessionId?: string }) {
  /** The avatar line being reported (parents only: pass sessionId to turn it on). */
  const [reporting, setReporting] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const close = () => {
    setReporting(null);
    setNote('');
  };
  const send = async () => {
    if (!sessionId || reporting === null) return;
    setSending(true);
    try {
      await reportReply(sessionId, reporting, note);
      haptics.success();
      toast.success("Thanks for telling us. We'll take a look 💛");
      close();
    } catch (e) {
      haptics.error();
      toast.error(e instanceof ApiError ? friendlyMessage(e.code) : friendlyMessage('INTERNAL'));
    } finally {
      setSending(false);
    }
  };
  return (
    <>
    <ol className="flex flex-col gap-2.5" aria-label="Conversation">
      {shownLines(lines).map((l, i) => {
        const kid = l.role === 'User';
        return (
          <li key={i} data-side={kid ? 'right' : 'left'} className={clsx('flex flex-col', kid ? 'items-end' : 'items-start')}>
            <p
              className={clsx(
                'max-w-[82%] whitespace-pre-wrap break-words rounded-[20px] px-3.5 py-2 text-[15px] leading-snug',
                kid ? 'rounded-br-md bg-sun text-ink' : 'rounded-bl-md border-card border-line bg-white text-ink',
              )}
            >
              <span className="sr-only">{kid ? `${childName} said: ` : `${avatarName} said: `}</span>
              {l.text}
            </p>
            {typeof l.timestamp === 'number' && Number.isFinite(l.timestamp) ? (
              <span className="mt-0.5 px-1 text-[11px] text-mutedText">{clockLabel(l.timestamp)}</span>
            ) : null}
            {!kid && sessionId ? (
              <button type="button" onClick={() => setReporting(l.text ?? '')} className="mt-0.5 min-h-[32px] px-1 text-[12px] font-semibold text-mutedText underline underline-offset-2">
                Report this reply
              </button>
            ) : null}
          </li>
        );
      })}
    </ol>
    <Sheet
      open={reporting !== null}
      onClose={close}
      title="Report this reply"
      footer={
        <Button size="lg" fullWidth loading={sending} onClick={() => void send()}>
          Send report
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="rounded-2xl bg-cream px-3 py-2 text-[15px] leading-snug">&ldquo;{reporting}&rdquo;</p>
        <Field multiline label="Add a note (optional)" hint="Tell us what felt wrong." value={note} maxLength={500} rows={3} onChange={(e) => setNote(e.target.value)} />
      </div>
    </Sheet>
    </>
  );
}
