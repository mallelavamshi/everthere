import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ChildProfileView } from '@everthere/shared';
import { ApiError, friendlyMessage } from '../../lib/api';
import { qk } from '../../lib/queries';
import { Button, Field, toast } from '../../ui';
import type { AboutFieldCopy } from './aboutCopy';
import { addMemory, PROFILE_LIMITS, removeMemory } from './profileApi';

const say = (e: unknown) => toast.error(e instanceof ApiError ? friendlyMessage(e.code) : friendlyMessage('INTERNAL'));

/** Happy moments, saved one at a time (they do not wait for the Save button). */
export function MemoriesEditor({ childId, memories, copy }: { childId: string; memories: ChildProfileView['memories']; copy: AboutFieldCopy }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: qk.profile(childId) });
  const add = useMutation({
    mutationFn: (t: string) => addMemory(childId, t),
    onSuccess: () => {
      setText('');
      return refresh();
    },
    onError: say,
  });
  const del = useMutation({ mutationFn: (id: string) => removeMemory(childId, id), onSuccess: refresh, onError: say });
  const full = memories.length >= PROFILE_LIMITS.memories;
  const trimmed = text.trim();

  return (
    <section aria-label={copy.label} className="flex flex-col gap-2">
      <h3 className="text-[13px] font-semibold uppercase tracking-[0.06em] text-mutedText">{copy.label}</h3>
      <p className="text-[13px] leading-snug text-mutedText">
        {copy.hint} {copy.example}
      </p>
      {memories.length ? (
        <ul className="flex flex-col gap-2">
          {memories.map((m) => (
            <li key={m.id} className="flex items-start gap-2 rounded-seg border-2 border-ink/20 bg-white px-3 py-2">
              <span className="flex-1 text-[15px] leading-snug">{m.text}</span>
              <Button variant="ghost" size="sm" aria-label={`Remove memory: ${m.text}`} onClick={() => del.mutate(m.id)}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {full ? (
        <p className="text-[13px] font-medium text-mintInk">That's plenty of memories!</p>
      ) : (
        <>
          <Field label="Add a memory" value={text} maxLength={PROFILE_LIMITS.memory} placeholder={copy.placeholder} onChange={(e) => setText(e.target.value)} />
          <Button variant="ghost" loading={add.isPending} disabled={!trimmed} onClick={() => add.mutate(trimmed)}>
            Add memory
          </Button>
        </>
      )}
    </section>
  );
}
