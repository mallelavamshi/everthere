import type { CSSProperties, ReactNode } from 'react';
import clsx from 'clsx';
import { dismissBanner, useDismissedBanner } from '../../lib/platformState';
import { usePlatformStatus } from './usePlatformStatus';

/** Zeroes the top safe-area inset for what sits under the banner: the banner already covers the status bar. */
const BELOW_BANNER = { '--et-safe-top': '0px' } as CSSProperties;

/**
 * The announcement from the EverThere team, under the status bar on every screen. Warm yellow for a heads-up, soft
 * green for good news. The person can close it for this visit; a new announcement shows again.
 */
export function Banner({ text, level }: { text: string; level: 'info' | 'warning' }) {
  return (
    <div
      role="status"
      className={clsx(
        'flex shrink-0 items-start gap-2 pl-safe pr-safe pt-safe text-[14px] font-semibold leading-snug',
        level === 'warning' ? 'bg-sun text-ink' : 'bg-mint text-mintInk',
      )}
    >
      <p className="min-w-0 flex-1 px-4 py-2">{text}</p>
      <button
        type="button"
        aria-label="Close announcement"
        onClick={() => dismissBanner(text)}
        className="mt-px grid h-11 w-11 shrink-0 place-items-center text-[20px] leading-none"
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}

/** The app shell's frame: the announcement (when there is one) above the screens. Reads the status once, here. */
export function PlatformShell({ children }: { children: ReactNode }) {
  const banner = usePlatformStatus().data?.banner ?? null;
  const dismissed = useDismissedBanner();
  const shown = banner && banner.text.trim() && banner.text !== dismissed ? banner : null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {shown ? <Banner text={shown.text} level={shown.level} /> : null}
      <div className="flex min-h-0 flex-1 flex-col" style={shown ? BELOW_BANNER : undefined}>
        {children}
      </div>
    </div>
  );
}
