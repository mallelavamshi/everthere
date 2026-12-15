import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError, NETWORK_MESSAGE } from '../api';
import { dollarsToCents } from '../ui/format';

type Created = { id: string; emailSent: boolean };

const browserZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

export function NewDaycare() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: '', address: '', state: '', phone: '', website: '', licence: '', timezone: browserZone(), directorName: '', directorEmail: '', commission: '', reason: '',
  });
  const [demoOn, setDemoOn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));

  const cents = f.commission.trim() === '' ? null : dollarsToCents(f.commission);
  const commissionBad = f.commission.trim() !== '' && (cents === null || cents > 100000);
  const stateOk = /^[A-Za-z]{2}$/.test(f.state.trim());
  const ready =
    f.name.trim() && f.address.trim() && stateOk && f.phone.trim() && f.licence.trim() && f.directorName.trim() && /^\S+@\S+\.\S+$/.test(f.directorEmail.trim()) && f.timezone.trim() && !commissionBad && f.reason.trim().length >= 5;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const made = await api<Created>('/owner-api/owner/daycares', {
        method: 'POST',
        body: {
          name: f.name.trim(),
          address: f.address.trim(),
          timezone: f.timezone.trim(),
          licenceNumber: f.licence.trim(),
          state: f.state.trim().toUpperCase(),
          phone: f.phone.trim(),
          ...(f.website.trim() ? { website: f.website.trim() } : {}),
          directorName: f.directorName.trim(),
          directorEmail: f.directorEmail.trim(),
          commissionCents: cents,
          demoEnabled: demoOn,
          reason: f.reason.trim(),
        },
      });
      await qc.invalidateQueries({ queryKey: ['daycares'] });
      navigate(`/daycares/${made.id}`, {
        state: { notice: made.emailSent ? 'Daycare added. The director has been emailed an invite.' : "Daycare added, but the invite email didn't go out. Use “Send the invite again” below." },
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof TypeError ? NETWORK_MESSAGE : 'Something went wrong. Try again.');
      setBusy(false);
    }
  };

  const text = (key: keyof typeof f, label: string, extra: { type?: string; hint?: string } = {}) => (
    <div className="field">
      <label htmlFor={`nd-${key}`}>{label}</label>
      <input id={`nd-${key}`} type={extra.type ?? 'text'} value={f[key]} onChange={set(key)} autoComplete="off" />
      {extra.hint ? <p className="muted">{extra.hint}</p> : null}
    </div>
  );

  return (
    <>
      <p><Link to="/daycares">← All daycares</Link></p>
      <h1>Add a daycare</h1>
      <p className="muted">A daycare you add is approved straight away. We email the director a link to take charge of the account; it only works for that email address.</p>
      <form className="form" onSubmit={(e) => void submit(e)}>
        {text('name', 'Daycare name')}
        {text('licence', 'State licence number')}
        {text('address', 'Address')}
        {text('state', 'State (two letters)', { hint: 'For example TX.' })}
        {text('timezone', 'Time zone', { hint: 'For example America/Chicago. Used for call times and quiet hours.' })}
        {text('phone', 'Phone')}
        {text('website', 'Website (optional)')}
        {text('directorName', 'Director name')}
        {text('directorEmail', 'Director email', { type: 'email' })}
        <div className="field">
          <label htmlFor="nd-commission">Commission per family (dollars)</label>
          <input id="nd-commission" inputMode="decimal" value={f.commission} onChange={set('commission')} autoComplete="off" />
          <p className="muted">Leave empty to use the usual amount.</p>
          {commissionBad ? <p className="error">Enter an amount like 15.00.</p> : null}
        </div>
        <div className="field">
          <label><input type="checkbox" checked={demoOn} onChange={(e) => setDemoOn(e.target.checked)} /> Let this daycare try the demo</label>
        </div>
        <div className="field">
          <label htmlFor="nd-reason">Why are you adding this daycare?</label>
          <textarea id="nd-reason" rows={2} value={f.reason} onChange={set('reason')} />
          <p className="muted">At least 5 characters. This goes in the audit log.</p>
        </div>
        {error ? <p role="alert" className="error">{error}</p> : null}
        <button type="submit" className="primary" disabled={!ready || busy}>Add daycare</button>
      </form>
    </>
  );
}
