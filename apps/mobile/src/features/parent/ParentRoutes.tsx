import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { AvatarKind } from '@everthere/shared';
import { useQueryClient } from '@tanstack/react-query';
import { qk, useChildren } from '../../lib/queries';
import { Skeleton } from '../../ui';
import { AlertsScreen } from '../alerts/AlertsScreen';
import { AvatarSetup } from '../avatar/AvatarSetup';
import { Creating } from '../avatar/Creating';
import { MyAvatar } from '../avatar/MyAvatar';
import { TestAndApprove } from '../avatar/TestAndApprove';
import { billingEnabled } from '../billing/billingApi';
import { Paywall } from '../billing/Paywall';
import { UsageScreen } from '../billing/UsageScreen';
import { CaregiversTab } from '../caregivers/CaregiversTab';
import { AboutChild } from '../plan/AboutChild';
import { ComfortPlan } from '../plan/ComfortPlan';
import { RulesScreen } from '../plan/RulesScreen';
import { SessionDetail } from '../sessions/SessionDetail';
import { SessionsTab } from '../sessions/SessionsTab';
import { ChildForm } from './ChildForm';
import { ParentHome } from './ParentHome';
import { ParentScreen } from './ParentScreen';
import { retryPath } from './CreateAvatarCard';

function CreatingRoute() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const kind = (useLocation().state as { kind?: AvatarKind } | null)?.kind;
  return (
    <Creating
      avatarId={id}
      onBack={() => navigate('/parent/avatar', { replace: true })}
      kind={kind}
      onRetake={(k) => navigate(retryPath(k), { replace: true })}
      onReady={() => {
        void qc.invalidateQueries({ queryKey: qk.avatar() });
        navigate(`/parent/avatar/test/${id}`, { replace: true });
      }}
    />
  );
}

function TestRoute() {
  const { id = '' } = useParams();
  return <TestAndApprove avatarId={id} />;
}

function EditChildRoute() {
  const { id } = useParams();
  const children = useChildren();
  if (children.isPending) return <ParentScreen tab="home"><Skeleton shape="card" /></ParentScreen>;
  const child = children.data?.find((c) => c.id === id);
  return child ? <ChildForm key={child.id} child={child} /> : <Navigate to="/parent" replace />;
}

/** Everything under /parent/*. The tab screens carry the TabBar; the avatar flows are full screen. */
export function ParentRoutes() {
  return (
    <Routes>
      <Route index element={<ParentHome />} />
      <Route path="avatar" element={<MyAvatar />} />
      <Route path="avatar/setup/*" element={<AvatarSetup key="new" intent="new" />} />
      <Route path="avatar/retake/*" element={<AvatarSetup key="photo" intent="photo" />} />
      <Route path="avatar/voice/*" element={<AvatarSetup key="voice" intent="voice" />} />
      <Route path="avatar/creating/:id" element={<CreatingRoute />} />
      <Route path="avatar/test/:id" element={<TestRoute />} />
      <Route path="sessions" element={<SessionsTab />} />
      <Route path="sessions/:id" element={<SessionDetail />} />
      <Route path="alerts" element={<AlertsScreen />} />
      <Route path="caregivers" element={<CaregiversTab />} />
      {billingEnabled() ? <Route path="plan" element={<UsageScreen />} /> : null}
      {billingEnabled() ? <Route path="paywall" element={<Paywall />} /> : null}
      <Route path="children/new" element={<ChildForm />} />
      <Route path="children/:childId/plan/:avatarId" element={<ComfortPlan />} />
      <Route path="children/:childId/about" element={<AboutChild />} />
      <Route path="children/:childId/rules" element={<RulesScreen />} />
      <Route path="children/:id" element={<EditChildRoute />} />
      <Route path="*" element={<Navigate to="/parent" replace />} />
    </Routes>
  );
}

export default ParentRoutes;
