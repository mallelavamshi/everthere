import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, friendlyMessage } from '../../lib/api';
import { qk } from '../../lib/queries';
import { Button, Field, toast } from '../../ui';
import type { AboutFieldCopy } from './aboutCopy';
import { addStory, PROFILE_LIMITS, putStory, removeStory, type Story } from './profileApi';

const say = (e: unknown) => toast.error(e instanceof ApiError ? friendlyMessage(e.code) : friendlyMessage('INTERNAL'));

/** Up to five stories, each saved on its own. `editing` is a story id, 'new', or null. */
export function StoriesEditor({ childId, stories, copy }: { childId: string; stories: Story[]; copy: AboutFieldCopy }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: qk.profile(childId) });
  const close = () => {
    setEditing(null);
    setTitle('');
    setBody('');
  };
  const save = useMutation({
    mutationFn: () => (editing === 'new' ? addStory(childId, title.trim(), body.trim()) : putStory(childId, editing!, title.trim(), body.trim())),
    onSuccess: () => {
      close();
      return refresh();
    },
    onError: say,
  });
  const del = useMutation({ mutationFn: (id: string) => removeStory(childId, id), onSuccess: refresh, onError: say });
  const open = (s?: Story) => {
    setEditing(s ? s.id : 'new');
    setTitle(s?.title ?? '');
    setBody(s?.body ?? '');
  };

  return (
    <section aria-label={copy.label} className="flex flex-col gap-2">
      <h3 className="text-[13px] font-semibold uppercase tracking-[0.06em] text-mutedText">{copy.label}</h3>
      <p className="text-[13px] leading-snug text-mutedText">
        {copy.hint} {copy.example}
      </p>
      {stories.length ? (
        <ul className="flex flex-col gap-2">
          {stories.map((s) => (
            <li key={s.id} className="flex items-center gap-2 rounded-seg border-2 border-ink/20 bg-white px-3 py-2">
              <span className="flex-1 truncate text-[15px] font-medium">📖 {s.title}</span>
              <Button variant="ghost" size="sm" aria-label={`Edit story ${s.title}`} onClick={() => open(s)}>
                Edit
              </Button>
              <Button variant="ghost" size="sm" aria-label={`Remove story ${s.title}`} onClick={() => del.mutate(s.id)}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {editing ? (
        <div className="flex flex-col gap-2">
          <Field label="Story title" value={title} maxLength={PROFILE_LIMITS.storyTitle} onChange={(e) => setTitle(e.target.value)} />
          <Field multiline label="The story" value={body} maxLength={PROFILE_LIMITS.storyBody} rows={6} onChange={(e) => setBody(e.target.value)} />
          <div className="flex gap-2">
            <Button loading={save.isPending} disabled={!title.trim() || !body.trim()} onClick={() => save.mutate()}>
              Save story
            </Button>
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
          </div>
        </div>
      ) : stories.length >= PROFILE_LIMITS.stories ? (
        <p className="text-[13px] font-medium text-mintInk">That's five stories, the most we can keep.</p>
      ) : (
        <Button variant="ghost" onClick={() => open()}>
          ＋ Add a story
        </Button>
      )}
    </section>
  );
}
