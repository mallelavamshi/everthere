import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Field, Illustration } from '../../ui';
import { ApiError } from '../../lib/api';
import { haptics } from '../../lib/native';
import { nannyApi } from '../caregivers/nannyApi';
import { useAuthOps } from './authOps';
import { useAuthTarget } from './flow';
import { friendlyClerkError, scrollIntoViewSoon } from './lib';
import { PasswordField } from './SignUp';
import { InlineError, Step } from './Step';

export const NANNY_WRONG = "That username or password isn't right";
export const NANNY_SLOW_DOWN = 'Too many tries. Please wait a few minutes and try again.';

function nannyError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'RATE_LIMITED') return NANNY_SLOW_DOWN;
    if (e.code === 'UNAUTHENTICATED' || e.code === 'INVALID' || e.code === 'NOT_FOUND') return NANNY_WRONG;
    if (e.code === 'NETWORK') return e.message;
    return "We couldn't sign you in just now. Please try again.";
  }
  return friendlyClerkError(e).message;
}

/** Sign in with the username and password a parent made for a nanny. */
export function NannySignIn() {
  const ops = useAuthOps();
  const navigate = useNavigate();
  const { dest } = useAuthTarget();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = username.trim() !== '' && password !== '';

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { ticket } = await nannyApi.signIn(username.trim(), password);
      await ops.ticketSignIn(ticket);
      haptics.success();
      navigate(dest, { replace: true });
    } catch (err) {
      haptics.error();
      setError(nannyError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Step
      back={() => navigate(-1)}
      hero={<Illustration asset="brand.icon" size={88} priority />}
      title="Nanny sign-in"
      sub="Use the username and password the parent gave you."
      footer={
        <Button type="submit" form="nanny-form" size="lg" fullWidth haptic loading={busy} disabled={!ready}>
          Sign in
        </Button>
      }
    >
      <form id="nanny-form" onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
        <Field
          label="Username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          enterKeyHint="next"
          value={username}
          onChange={(e) => {
            setUsername(e.target.value);
            setError(null);
          }}
          onFocus={(e) => scrollIntoViewSoon(e.currentTarget)}
        />
        <PasswordField
          value={password}
          autoComplete="current-password"
          showRules={false}
          onChange={(v) => {
            setPassword(v);
            setError(null);
          }}
        />
        {error ? <InlineError message={error} /> : null}
        <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
      </form>
    </Step>
  );
}
