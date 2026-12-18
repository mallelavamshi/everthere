import type { Env } from '../env';

export type EmailMessage = { to: string; subject: string; text: string; html: string };
export type EmailSender = { send(m: EmailMessage): Promise<void> };

/** The Cloudflare Email Service binding (`[[send_email]] name = "EMAIL"`); only the part this app uses. */
export type SendEmailBinding = {
  send(m: { from: string | { email: string; name: string }; to: string; subject: string; text: string; html: string }): Promise<unknown>;
};

/** "EverThere <hi@x.com>" becomes a named address; a bare address stays a string. */
const fromAddress = (from: string): string | { email: string; name: string } => {
  const m = /^\s*(.+?)\s*<([^<>\s]+)>\s*$/.exec(from);
  return m ? { name: m[1]!, email: m[2]! } : from.trim();
};

/**
 * Production sender over Cloudflare Email Service (the EMAIL binding; no API key). Throws "Email isn't set up" without
 * the binding or a from-address, and on a failed send only its error code (never the message, which can name the
 * recipient). Callers treat a throw as "not sent".
 */
export function cloudflareSender(env: Pick<Env, 'EMAIL' | 'EMAIL_FROM'>): EmailSender {
  return {
    async send(m) {
      if (!env.EMAIL || !env.EMAIL_FROM) throw new Error("Email isn't set up");
      try {
        await env.EMAIL.send({ from: fromAddress(env.EMAIL_FROM), to: m.to, subject: m.subject, text: m.text, html: m.html });
      } catch (e) {
        const code = (e as { code?: unknown } | null)?.code;
        throw new Error(`Email send failed (${typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : 'error'})`);
      }
    },
  };
}

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
