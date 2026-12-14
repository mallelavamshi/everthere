import { PLATFORM_RULES } from '@everthere/shared';

/** The safety rules every avatar always follows (the same list the avatar is given). Read-only: nothing here can be changed. */
export function LockedRules() {
  return (
    <section aria-label="Always-on safety rules" className="rounded-card bg-lilac p-4">
      <h3 className="flex items-center gap-2 text-[15px] font-semibold leading-tight">
        <span aria-hidden="true" className="text-[18px]">
          🔒
        </span>
        Always on
      </h3>
      <ul className="mt-2 flex flex-col gap-1.5 text-[14px] leading-snug">
        {PLATFORM_RULES.map((r) => (
          <li key={r.short} className="flex items-start gap-1.5">
            <span aria-hidden="true" className="text-mintInk">
              ✓
            </span>
            <span>{r.plain}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[13px] leading-snug text-mutedText">These stay on for every call, whatever you add above.</p>
      <p className="mt-1 text-[13px] font-semibold leading-snug">Anything worrying is flagged to you after each call</p>
    </section>
  );
}
