import { useQuery } from '@tanstack/react-query';
import type { PlatformStatus } from '@everthere/shared';
import { api } from '../../lib/api';

export const PLATFORM_STATUS_REFRESH_MS = 5 * 60_000;

/**
 * The announcement banner (and whether calls are paused everywhere). Public, so it works signed out. A failure is
 * silent: no banner, never an error on screen. Used once, by the shell.
 */
export function usePlatformStatus() {
  return useQuery({
    queryKey: ['platform', 'status'],
    queryFn: ({ signal }) => api<PlatformStatus>('/platform/status', { signal }),
    refetchInterval: PLATFORM_STATUS_REFRESH_MS,
    refetchOnWindowFocus: true,
    retry: false,
    networkMode: 'always',
  });
}
