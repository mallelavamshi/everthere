import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { startAlertsPoller, stopAlertsPoller } from '../lib/alertsPoller';
import { notificationPrimer, onNotificationTap, primerAllowedAt, primerTopic, setPrimerAllowed, useNotificationPrimer } from '../lib/notifications';
import { onPushTap, pushEligible, syncPush } from '../lib/push';
import { Button, Sheet } from '../ui';
import { useSession } from './SessionContext';

/** Platform-neutral: the same sheet comes before Android's and iOS's own permission prompt. */
export const NOTIFICATION_PRIMER_BODY =
  "We can tell you the moment your little one's summary is ready, or if something is worth a look. Your phone will ask you to allow it next.";

/** The same sheet on the "making your avatar" wait: the avatar-ready push needs the phone's OK too. */
export const AVATAR_PRIMER_BODY = "Making your avatar can take a while. We can send you a nudge the moment it's ready to try. Your phone will ask you to allow it next.";

/** The friendly "why" shown once, right before the first notification would appear and the OS asks for permission. */
export function NotificationPrimer() {
  const open = useNotificationPrimer();
  const avatar = primerTopic() === 'avatar';
  return (
    <Sheet
      open={open}
      onClose={() => notificationPrimer.answer(false)}
      title={avatar ? "We'll let you know when it's ready" : 'Want a nudge when a call ends?'}
      footer={
        <div className="flex flex-col gap-2">
          <Button fullWidth onClick={() => notificationPrimer.answer(true)}>
            Turn on nudges
          </Button>
          <Button variant="ghost" fullWidth onClick={() => notificationPrimer.answer(false)}>
            Not now
          </Button>
        </div>
      }
    >
      <p className="text-[16px] leading-relaxed">{avatar ? AVATAR_PRIMER_BODY : NOTIFICATION_PRIMER_BODY}</p>
      <p className="mt-2 text-[14px] text-mutedText">Either way, the bell in the app always shows what&apos;s new.</p>
    </Sheet>
  );
}

/**
 * Signed-in plumbing for alerts: polls while the app is in the foreground (parents on their own phone, not a shared
 * classroom tablet), registers for push, and opens the right screen when a notification (local or push) is tapped.
 */
export function AlertsBridge() {
  const { me, roles, device } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  // Quiet during a live comfort call: nothing may pop over it. Polling picks up again (straight away) when it ends.
  const { pathname } = useLocation();
  const inCall = pathname.startsWith('/live');
  const polls = roles.includes('parent') && !device && !inCall;
  const userId = me.user.id;

  useEffect(() => {
    if (!polls) return;
    startAlertsPoller(userId, qc);
    return stopAlertsPoller;
  }, [polls, userId, qc]);

  // The permission sheet only on Home, Sessions, Alerts and the "making your avatar" wait.
  const calm = primerAllowedAt(pathname);
  useEffect(() => setPrimerAllowed(calm), [calm]);

  useEffect(() => onNotificationTap((path) => navigate(path)), [navigate]);

  // Push (when the build has it): parents and daycare admins on their own phone. A phone that becomes a classroom
  // tablet drops its token. Permission comes only through the primer above (calm screens), never on mount.
  const wantsPush = pushEligible(me, device);
  useEffect(() => {
    void syncPush(userId, wantsPush);
  }, [userId, wantsPush]);
  useEffect(() => onPushTap((path) => navigate(path)), [navigate]);

  return <NotificationPrimer />;
}
