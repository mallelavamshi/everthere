// A "Contact" pill for the hosted web build: one tap shows the maker's email, with a mail link and a copy button.
import { useEffect, useRef, useState } from 'react';

export const CONTACT_EMAIL = 'mallela247365@gmail.com';

export function ContactButton({
  className = '',
  align = 'left',
  compact = false,
}: {
  className?: string;
  align?: 'left' | 'right';
  /** A smaller pill, for a phone screen's top corner. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // Close on a tap outside the card or on Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(CONTACT_EMAIL);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked: the address is on screen and selectable anyway.
    }
  };

  return (
    // className positions the pill (absolute in the phone frame); it defaults to `relative` so the card anchors to it.
    <div ref={root} className={`z-20 ${className || 'relative'}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls="contact-card"
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center rounded-full bg-ink font-semibold text-white shadow-chunky transition hover:bg-ink/85 ${
          compact ? 'min-h-[36px] gap-1.5 px-3 text-[13px]' : 'min-h-[44px] gap-2 px-5 text-[15px]'
        }`}
      >
        <span aria-hidden="true">✉️</span>
        Contact
      </button>
      {open ? (
        <div
          id="contact-card"
          role="dialog"
          aria-label="Contact"
          className={`absolute top-full mt-2 w-[280px] rounded-[20px] bg-white p-4 text-left text-ink shadow-[0_18px_50px_rgba(43,33,64,0.25)] ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          <p className="text-[15px] font-semibold">Get in touch with the maker</p>
          <a
            href={`mailto:${CONTACT_EMAIL}?subject=EverThere`}
            className="mt-2 block select-all break-all text-[16px] font-semibold text-danger underline decoration-coral decoration-2 underline-offset-4"
          >
            {CONTACT_EMAIL}
          </a>
          <button
            type="button"
            onClick={copy}
            className="mt-3 min-h-[40px] w-full rounded-full bg-ink/5 text-[14px] font-semibold text-ink transition hover:bg-ink/10"
          >
            {copied ? 'Copied ✓' : 'Copy email'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
