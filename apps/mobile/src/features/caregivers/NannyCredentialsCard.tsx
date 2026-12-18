import { Card } from '../../ui';
import { ShareButtons } from './CodeDisplay';

export interface NannyCredentials {
  name: string;
  username: string;
  password: string;
}

export function credentialsText({ name, username, password }: NannyCredentials): string {
  const first = name.trim().split(/\s+/)[0] ?? name;
  return `Hi ${first}! Here is your EverThere sign-in 💛 Open the app, tap "I'm a nanny", and use Username: ${username} Password: ${password}`;
}

/** The nanny's username and password, shown once so the parent can pass them on. */
export function NannyCredentialsCard({ creds }: { creds: NannyCredentials }) {
  return (
    <div className="flex flex-col gap-3 py-2">
      <p className="text-[15px] text-ink">
        Give {creds.name} these to sign in. This is the only time you will see the password, so copy or share it now.
      </p>
      <Card tone="sky" className="flex flex-col gap-2 p-4" aria-label="Sign-in details">
        <div>
          <p className="text-[13px] font-semibold uppercase tracking-[0.06em] text-mutedText">Username</p>
          <p className="break-all text-[20px] font-semibold text-ink">{creds.username}</p>
        </div>
        <div>
          <p className="text-[13px] font-semibold uppercase tracking-[0.06em] text-mutedText">Password</p>
          <p className="break-all text-[20px] font-semibold tracking-wide text-ink">{creds.password}</p>
        </div>
      </Card>
      <ShareButtons text={credentialsText(creds)} />
    </div>
  );
}

