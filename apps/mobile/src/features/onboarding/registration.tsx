import { useId } from 'react';
import clsx from 'clsx';
import { US_STATES } from '@everthere/shared';
import { Field } from '../../ui';
import { scrollIntoViewSoon } from './lib';

type UsState = (typeof US_STATES)[number];

/** Full names for the state picker (the 50 states and DC, in the shared list's order). */
const STATE_NAMES: Record<UsState, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

export interface Registration {
  licenceNumber: string;
  state: string;
  phone: string;
  website: string;
  directorName: string;
}
export const EMPTY_REGISTRATION: Registration = { licenceNumber: '', state: '', phone: '', website: '', directorName: '' };
export type RegistrationErrors = Partial<Record<keyof Registration, string>>;

/** The real service asks for the details; the hackathon stack lets them stay empty. */
export const registrationRequired = () => import.meta.env.VITE_DEMO_ENABLED === '0';

/** "sunnyacorns.com" becomes "https://sunnyacorns.com"; null when it doesn't look like a web address. */
export function normalizeWebsite(raw: string): string | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  const url = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const u = new URL(url);
    return u.hostname.includes('.') && !u.hostname.startsWith('.') && !u.hostname.endsWith('.') ? url : null;
  } catch {
    return null;
  }
}

const digits = (s: string) => s.replace(/\D/g, '').length;

/**
 * Plain-words problems with the registration form, and the body fields to send. Empty fields are left out; they only
 * count as problems when `required` is on.
 */
export function checkRegistration(r: Registration, required: boolean): { errors: RegistrationErrors; body: Partial<Registration> } {
  const errors: RegistrationErrors = {};
  const body: Partial<Registration> = {};
  const licence = r.licenceNumber.trim();
  if (licence) body.licenceNumber = licence;
  else if (required) errors.licenceNumber = 'Please add your licence number.';

  if (r.state) body.state = r.state;
  else if (required) errors.state = 'Please choose your state.';

  const phone = r.phone.trim();
  if (!phone) {
    if (required) errors.phone = 'Please add a phone number.';
  } else if (digits(phone) < 10) errors.phone = 'Please check the phone number.';
  else body.phone = phone;

  if (r.website.trim()) {
    const site = normalizeWebsite(r.website);
    if (site && site.length <= 200) body.website = site;
    else errors.website = 'That website address doesn’t look right.';
  }

  const director = r.directorName.trim();
  if (director) body.directorName = director;
  else if (required) errors.directorName = "Please add the director's name.";
  return { errors, body };
}

/** A native picker (the phone's own wheel) styled like Field. */
function StateSelect({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-semibold uppercase tracking-[0.06em] text-mutedText">
        State
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        className={clsx(
          'min-h-[52px] w-full rounded-seg border-2 bg-white px-4 text-[16px] text-ink focus:border-ink focus:outline-none focus:shadow-focus',
          error ? 'border-danger' : 'border-ink/80',
          !value && 'text-muted',
        )}
      >
        <option value="">Choose your state</option>
        {US_STATES.map((code) => (
          <option key={code} value={code}>
            {STATE_NAMES[code]}
          </option>
        ))}
      </select>
      {error ? (
        <p id={`${id}-err`} role="alert" className="flex items-start gap-1 text-[13px] font-medium text-danger">
          <span aria-hidden="true">⚠️</span>
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}

/** The registration details a daycare gives so we can approve it: licence, state, phone, website, director. */
export function RegistrationFields({
  value,
  errors,
  onChange,
}: {
  value: Registration;
  errors: RegistrationErrors;
  onChange: (patch: Partial<Registration>) => void;
}) {
  const required = registrationRequired();
  const focus = (e: { currentTarget: HTMLElement }) => scrollIntoViewSoon(e.currentTarget);
  return (
    <>
      <Field
        label="Licence number"
        enterKeyHint="next"
        autoCapitalize="characters"
        hint="Your state childcare licence."
        value={value.licenceNumber}
        error={errors.licenceNumber}
        onChange={(e) => onChange({ licenceNumber: e.target.value })}
        onFocus={focus}
      />
      <StateSelect value={value.state} onChange={(state) => onChange({ state })} error={errors.state} />
      <Field
        label="Phone"
        type="tel"
        autoComplete="tel"
        enterKeyHint="next"
        value={value.phone}
        error={errors.phone}
        onChange={(e) => onChange({ phone: e.target.value })}
        onFocus={focus}
      />
      <Field
        label={required ? 'Website (optional)' : 'Website'}
        type="url"
        autoCapitalize="none"
        autoCorrect="off"
        enterKeyHint="next"
        value={value.website}
        error={errors.website}
        onChange={(e) => onChange({ website: e.target.value })}
        onFocus={focus}
      />
      <Field
        label="Director's name"
        autoCapitalize="words"
        enterKeyHint="next"
        value={value.directorName}
        error={errors.directorName}
        onChange={(e) => onChange({ directorName: e.target.value })}
        onFocus={focus}
      />
    </>
  );
}
