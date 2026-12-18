import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { QueryState } from '../ui/QueryState';
import { Table } from '../ui/Table';
import { dollarsToCents, money } from '../ui/format';
import { useConfirmedAction } from '../ui/useConfirmedAction';

type Banner = { text: string; level: 'info' | 'warning'; endsAt: number | null };
type Settings = {
  calls_paused: boolean;
  banner: Banner | null;
  family_daily_minutes_cap: number | null;
  daycare_commission_default_cents: number;
  daycare_real_call_min_seconds: number;
  daycare_real_calls_required: number;
  daycare_paid_months_required: number;
  daycare_demo_minutes_monthly: number;
};
type SwitchesView = {
  settings: Settings;
  creditGuard: { capUsd: number; spentUsd: number; period: 'lifetime' | 'monthly'; warn: boolean; warnShare: number };
  history: { month: string; spentUsd: number; capUsd: number }[];
};
type Ask = ReturnType<typeof useConfirmedAction>['ask'];

const BANNER_MAX = 200;
const MAINTENANCE_TEXT = 'EverThere is having a short tune-up. Calls will be back soon.';

/** One program setting, edited in place. Money is typed in dollars; everything else is a whole number. */
type Field = {
  key: Exclude<keyof Settings, 'calls_paused' | 'banner'>;
  label: string;
  help: string;
  kind: 'dollars' | 'whole';
  min: number;
  max: number;
  off?: string;
  fallback: number | null;
};
const FIELDS: Field[] = [
  { key: 'family_daily_minutes_cap', label: 'Daily call limit per family (minutes)', help: 'Leave empty for no limit.', kind: 'whole', min: 1, max: 600, off: 'No limit', fallback: null },
  { key: 'daycare_commission_default_cents', label: 'Commission per family (dollars)', help: 'What a daycare earns for each paying family, unless you set something else for that daycare.', kind: 'dollars', min: 0, max: 100000, fallback: 1500 },
  { key: 'daycare_real_call_min_seconds', label: 'A real call lasts at least (seconds)', help: 'Shorter calls do not count towards a family being active.', kind: 'whole', min: 10, max: 600, fallback: 60 },
  { key: 'daycare_real_calls_required', label: 'Real calls needed', help: 'How many real calls a family makes before the daycare earns its commission.', kind: 'whole', min: 0, max: 20, fallback: 3 },
  { key: 'daycare_paid_months_required', label: 'Paid months needed', help: 'How many months a family pays before the daycare earns its commission.', kind: 'whole', min: 1, max: 12, fallback: 2 },
  { key: 'daycare_demo_minutes_monthly', label: 'Demo minutes per month', help: 'Call time each daycare gets for demonstrations, every month.', kind: 'whole', min: 0, max: 2000, fallback: 200 },
];

const show = (f: Field, v: number | null): string => (v === null ? '' : f.kind === 'dollars' ? (v / 100).toFixed(2) : String(v));
const defaultText = (f: Field): string => (f.fallback === null ? (f.off ?? 'Off') : f.kind === 'dollars' ? money(f.fallback) : String(f.fallback));

/** The typed text as the number the server stores, or why it can't be used. */
function parse(f: Field, text: string): { ok: true; value: number | null } | { ok: false; message: string } {
  const t = text.trim();
  if (t === '' && f.off) return { ok: true, value: null };
  const n = f.kind === 'dollars' ? dollarsToCents(t) : /^\d+$/.test(t) ? Number(t) : null;
  if (n === null) return { ok: false, message: f.kind === 'dollars' ? 'Enter an amount like 15.00.' : 'Enter a whole number.' };
  if (n < f.min || n > f.max) {
    const lo = f.kind === 'dollars' ? money(f.min) : f.min;
    const hi = f.kind === 'dollars' ? money(f.max) : f.max;
    return { ok: false, message: `Enter a value from ${lo} to ${hi}.` };
  }
  return { ok: true, value: n };
}

function SettingRow({ field, current, ask }: { field: Field; current: number | null; ask: Ask }) {
  const [text, setText] = useState(show(field, current));
  const parsed = parse(field, text);
  const changed = parsed.ok && parsed.value !== current;
  const id = `setting-${field.key}`;
  return (
    <div className="setting">
      <label htmlFor={id}>{field.label}</label>
      <div className="setting-edit">
        <input id={id} inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
        <button
          type="button"
          aria-label={`Save ${field.label.replace(/ \(.*\)$/, '').replace(/^./, (c) => c.toLowerCase())}`}
          disabled={!changed}
          onClick={() =>
            parsed.ok &&
            ask({
              title: 'Change this setting',
              description: `${field.label.replace(/ \(.*\)$/, '')} will change to ${parsed.value === null ? (field.off ?? 'off').toLowerCase() : field.kind === 'dollars' ? money(parsed.value) : parsed.value}.`,
              run: async (v) => {
                await api('/owner-api/owner/switches/settings', { method: 'PUT', body: { values: { [field.key]: parsed.value }, reason: v.reason } });
              },
              success: 'Saved.',
            })
          }
        >
          Save
        </button>
      </div>
      {!parsed.ok ? <p className="error">{parsed.message}</p> : null}
      <p className="muted">{field.help} Now: {current === null ? (field.off ?? 'Off') : field.kind === 'dollars' ? money(current) : current}. Usual setting: {defaultText(field)}.</p>
    </div>
  );
}

function SpendingCap({ data, ask }: { data: SwitchesView; ask: Ask }) {
  const g = data.creditGuard;
  const [text, setText] = useState(g.capUsd.toFixed(2));
  const cents = dollarsToCents(text);
  const share = g.capUsd > 0 ? Math.min(1, g.spentUsd / g.capUsd) : 0;
  const monthly = g.period === 'monthly';
  return (
    <section className="section">
      <h2>Spending cap</h2>
      <p>
        {monthly ? 'Spent this month' : 'Spent so far (all time)'}: <strong>{money(Math.round(g.spentUsd * 100))}</strong> of {money(Math.round(g.capUsd * 100))}
        {g.warn ? <> <span className="bad">Getting close to the cap.</span></> : null}
      </p>
      <div className={`bar${g.warn ? ' warn' : ''}`} aria-hidden="true"><div style={{ width: `${Math.round(share * 100)}%` }} /></div>
      <p className="muted">When the cap is reached, new calls stop. {monthly ? 'It starts again on the 1st of each month.' : 'This total never resets.'}</p>
      <div className="setting-edit">
        <label htmlFor="cap-input">Cap (dollars)</label>
        <input id="cap-input" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
        <button
          type="button"
          aria-label="Save spending cap"
          disabled={cents === null || cents <= 0 || cents / 100 === g.capUsd}
          onClick={() =>
            cents !== null &&
            ask({
              title: 'Change the spending cap',
              description: `The cap will change to ${money(cents)}.`,
              run: async (v) => {
                await api('/owner-api/owner/switches/cap', { method: 'PUT', body: { capUsd: cents / 100, reason: v.reason } });
              },
              success: 'Cap saved.',
            })
          }
        >
          Save
        </button>
      </div>
      {cents === null || cents <= 0 ? <p className="error">Enter an amount above zero, like 100.00.</p> : null}
      {monthly ? (
        <>
          <h3>Earlier months</h3>
          <Table
            rows={data.history}
            empty="No earlier months yet."
            rowKey={(h) => h.month}
            columns={[
              { header: 'Month', cell: (h) => h.month },
              { header: 'Spent', cell: (h) => money(Math.round(h.spentUsd * 100)), align: 'right' },
              { header: 'Cap that month', cell: (h) => money(Math.round(h.capUsd * 100)), align: 'right' },
            ]}
          />
        </>
      ) : null}
    </section>
  );
}

function Calls({ s, ask }: { s: Settings; ask: Ask }) {
  const maintenance = s.calls_paused && s.banner?.level === 'warning';
  return (
    <section className="section">
      <h2>Calls</h2>
      <p>{s.calls_paused ? 'Calls are paused. Families see that calls will be back soon. Calls already in progress carry on.' : 'Calls are running normally.'}</p>
      <p className="muted">To end calls already in progress, go to <Link to="/calls">Calls &amp; avatars</Link>.</p>
      <div className="actions">
        {s.calls_paused ? (
          <button
            type="button"
            className="primary"
            onClick={() =>
              ask({
                title: 'Resume calls',
                description: 'Families will be able to start calls again.',
                run: async (v) => {
                  await api('/owner-api/owner/switches/calls-paused', { method: 'PUT', body: { paused: false, reason: v.reason } });
                },
                success: 'Calls are running again.',
              })
            }
          >
            Resume calls
          </button>
        ) : (
          <button
            type="button"
            className="danger"
            onClick={() =>
              ask({
                title: 'Pause all calls',
                description: 'No one will be able to start a new call until you resume. Calls already in progress carry on.',
                confirmText: 'PAUSE',
                danger: true,
                run: async (v) => {
                  await api('/owner-api/owner/switches/calls-paused', { method: 'PUT', body: { paused: true, reason: v.reason, confirm: v.confirm } });
                },
                success: 'Calls are paused.',
              })
            }
          >
            Pause all calls
          </button>
        )}
        {maintenance ? (
          <button
            type="button"
            onClick={() =>
              ask({
                title: 'Turn off maintenance mode',
                description: 'The banner comes down and calls start again.',
                run: async (v) => {
                  await api('/owner-api/owner/switches/maintenance', { method: 'PUT', body: { on: false, reason: v.reason } });
                },
                success: 'Maintenance mode is off.',
              })
            }
          >
            Turn off maintenance mode
          </button>
        ) : (
          <button
            type="button"
            onClick={() =>
              ask({
                title: 'Turn on maintenance mode',
                description: `Replaces any banner now showing with this warning, and pauses calls, together: "${MAINTENANCE_TEXT}"`,
                confirmText: 'PAUSE',
                danger: true,
                run: async (v) => {
                  await api('/owner-api/owner/switches/maintenance', { method: 'PUT', body: { on: true, reason: v.reason, confirm: v.confirm } });
                },
                success: 'Maintenance mode is on.',
              })
            }
          >
            Turn on maintenance mode
          </button>
        )}
      </div>
    </section>
  );
}

function BannerEditor({ current, ask }: { current: Banner | null; ask: Ask }) {
  const [text, setText] = useState(current?.text ?? '');
  const [level, setLevel] = useState<'info' | 'warning'>(current?.level ?? 'info');
  const [ends, setEnds] = useState('');
  const endsAt = ends ? Date.parse(ends) : null;
  const endsBad = endsAt !== null && (Number.isNaN(endsAt) || endsAt <= Date.now());
  const shown = text.trim();
  return (
    <section className="section">
      <h2>Banner</h2>
      <p>{current ? `A banner is showing in the app: “${current.text}”` : 'No banner is showing.'}</p>
      <label htmlFor="banner-text">Banner text</label>
      <textarea id="banner-text" rows={2} maxLength={BANNER_MAX} value={text} onChange={(e) => setText(e.target.value)} />
      <p className="muted">{text.length} of {BANNER_MAX} characters</p>
      <label htmlFor="banner-level">Style</label>
      <select id="banner-level" value={level} onChange={(e) => setLevel(e.target.value as 'info' | 'warning')}>
        <option value="info">Information</option>
        <option value="warning">Warning</option>
      </select>
      <label htmlFor="banner-ends">Take it down automatically at (optional)</label>
      <input id="banner-ends" type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} />
      {endsBad ? <p className="error">That time has already passed.</p> : null}
      <p className="muted">Preview, as parents see it at the top of the app:</p>
      <div role="group" aria-label="Banner preview" className={level === 'warning' ? 'banner-warn' : 'banner-info'}>
        {shown || 'Your banner text appears here.'}
      </div>
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={!shown || endsBad}
          onClick={() =>
            ask({
              title: 'Show this banner',
              description: 'Every parent will see it at the top of the app.',
              confirmText: 'SHOW',
              run: async (v) => {
                await api('/owner-api/owner/switches/banner', { method: 'PUT', body: { banner: { text: shown, level, endsAt }, reason: v.reason, confirm: v.confirm } });
              },
              success: 'The banner is showing.',
            })
          }
        >
          Show banner
        </button>
        {current ? (
          <button
            type="button"
            onClick={() =>
              ask({
                title: 'Hide the banner',
                description: 'The banner comes down for everyone.',
                run: async (v) => {
                  await api('/owner-api/owner/switches/banner', { method: 'PUT', body: { banner: null, reason: v.reason } });
                },
                success: 'The banner is hidden.',
              })
            }
          >
            Hide banner
          </button>
        ) : null}
      </div>
    </section>
  );
}

export function Switches() {
  const qc = useQueryClient();
  const [notice, setNotice] = useState('');
  const query = useQuery({ queryKey: ['switches'], queryFn: () => api<SwitchesView>('/owner-api/owner/switches') });
  const { ask, dialog } = useConfirmedAction({ tell: setNotice, refresh: () => qc.invalidateQueries({ queryKey: ['switches'] }) });
  const d = query.data;
  return (
    <>
      <h1>Switches</h1>
      <div role="status" className="notice">{notice}</div>
      <QueryState query={query} />
      {d ? (
        <>
          <SpendingCap key={`${d.creditGuard.capUsd}`} data={d} ask={ask} />
          <Calls s={d.settings} ask={ask} />
          <BannerEditor key={JSON.stringify(d.settings.banner)} current={d.settings.banner} ask={ask} />
          <section className="section">
            <h2>Limits and daycare settings</h2>
            {FIELDS.map((f) => (
              <SettingRow key={`${f.key}:${d.settings[f.key]}`} field={f} current={d.settings[f.key]} ask={ask} />
            ))}
          </section>
        </>
      ) : null}
      {dialog}
    </>
  );
}
