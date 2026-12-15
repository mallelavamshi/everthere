import { useId } from 'react';
import clsx from 'clsx';
import type { RosterTile } from '@everthere/shared';
import type { ReadyAvatarView } from '@everthere/shared';
import { useUnavailableAvatars } from '../../lib/platformState';
import { Avatar, Badge, Card } from '../../ui';

/** Switched off by the platform (the roster says so), or a call start just refused it. */
export const isAvatarOff = (a: Pick<ReadyAvatarView, 'avatarId' | 'disabled'>, refused: ReadonlySet<string>): boolean =>
  !!a.disabled || refused.has(a.avatarId);

export const OFF_LABEL = 'Not available right now';
export const PLAN_ENDED_LABEL = 'Plan ended, calls paused';

/** One child on the roster, whether it came from a classroom roster or a nanny's own list. */
export type TileModel = Pick<RosterTile, 'name' | 'photoUrl' | 'status' | 'readyAvatars' | 'planEnded' | 'demo'> & { key: string; childId?: string };

export const badgeFor = (t: TileModel): { tone: 'mint' | 'neutral'; text: string } => {
  if (t.status === 'ready') {
    const titles = t.readyAvatars.map((a) => a.parentTitle).join(' + ');
    return { tone: 'mint', text: t.readyAvatars.length > 1 ? `✨ ${titles}` : `✨ ${titles} ready` };
  }
  if (t.status === 'setup_pending') return { tone: 'neutral', text: '⏳ Setup pending' };
  return { tone: 'neutral', text: '✉️ Invite sent' };
};

/** Why a tile can't start a call yet, as a sentence for a gentle toast. */
export const whyNot = (t: TileModel): string =>
  t.status === 'invite_sent' ? `Waiting for ${t.name}'s family to join` : `${t.name}'s family is still setting up`;

export function ChildTile({ tile, onTap }: { tile: TileModel; onTap: (t: TileModel) => void }) {
  const refused = useUnavailableAvatars();
  const noteId = useId();
  const paused = !!tile.planEnded;
  const ready = tile.status === 'ready' && !paused;
  const allOff = ready && tile.readyAvatars.length > 0 && tile.readyAvatars.every((a) => isAvatarOff(a, refused));
  const badge = paused ? { tone: 'neutral' as const, text: PLAN_ENDED_LABEL } : allOff ? { tone: 'neutral' as const, text: OFF_LABEL } : badgeFor(tile);
  return (
    <Card
      lift={ready && !allOff}
      // A plan that ended can't call: the tile stays on the roster, says why, and a tap does nothing.
      onClick={paused ? undefined : () => onTap(tile)}
      role="button"
      tabIndex={paused ? 0 : undefined}
      aria-disabled={ready ? undefined : true}
      aria-describedby={paused ? noteId : undefined}
      className={clsx('flex min-h-[148px] flex-col items-center justify-center gap-1.5 px-2 py-4 text-center', (!ready || allOff) && '!border-dashed !bg-cream', paused && 'cursor-default')}
    >
      <Avatar src={tile.photoUrl} size={76} ring={ready} className={ready && !allOff ? undefined : 'opacity-60'} />
      <span className="flex max-w-full items-center justify-center gap-1.5">
        <span className="min-w-0 truncate text-[20px] font-semibold leading-tight text-ink">{tile.name}</span>
        {tile.demo ? <Badge tone="lilac">Demo</Badge> : null}
      </span>
      <Badge tone={badge.tone}>
        <span id={paused ? noteId : undefined}>{badge.text}</span>
      </Badge>
    </Card>
  );
}
