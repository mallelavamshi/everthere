import type { Env } from '../env';

export type EmailMessage = { to: string; subject: string; text: string; html: string };
export type EmailSender = { send(m: EmailMessage): Promise<void> };

const RESEND_URL = 'https://api.resend.com/emails';

/**
 * Production sender over Resend. Throws "Email isn't set up" without a key or a from-address, and on any non-2xx
 * (status only: the response body and the message are never put in the error). Callers treat a throw as "not sent".
 */
export function resendSender(env: Pick<Env, 'EMAIL_API_KEY' | 'EMAIL_FROM'>, fetchImpl: typeof fetch = fetch): EmailSender {
  return {
    async send(m) {
      if (!env.EMAIL_API_KEY || !env.EMAIL_FROM) throw new Error("Email isn't set up");
      const res = await fetchImpl(RESEND_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.EMAIL_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [m.to], subject: m.subject, text: m.text, html: m.html }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Email send failed (${res.status})`);
    },
  };
}

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
