import { useSyncExternalStore } from 'react';

// Small in-memory flags shared across the app. Nothing here is saved: a fresh app start begins clean.

interface State {
  /** The server said this account is paused (any request). Cleared when the person signs out. */
  suspended: boolean;
  /** Banner text the person closed this session. A different text shows again. */
  dismissedBanner: string | null;
  /** Avatars a call start refused as switched off, until the next roster refresh. */
  unavailable: ReadonlySet<string>;
}

const fresh = (): State => ({ suspended: false, dismissedBanner: null, unavailable: new Set() });
let state: State = fresh();
const listeners = new Set<() => void>();

function set(patch: Partial<State>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const use = <T,>(pick: (s: State) => T): T => useSyncExternalStore(subscribe, () => pick(state));

export const markSuspended = () => {
  if (!state.suspended) set({ suspended: true });
};
export const clearSuspended = () => {
  if (state.suspended) set({ suspended: false });
};
export const useSuspended = () => use((s) => s.suspended);

export const dismissBanner = (text: string) => set({ dismissedBanner: text });
export const useDismissedBanner = () => use((s) => s.dismissedBanner);

export const markAvatarUnavailable = (avatarId: string) => {
  if (!state.unavailable.has(avatarId)) set({ unavailable: new Set(state.unavailable).add(avatarId) });
};
export const clearUnavailableAvatars = () => {
  if (state.unavailable.size) set({ unavailable: new Set() });
};
export const useUnavailableAvatars = () => use((s) => s.unavailable);

/** Test helper: back to a clean start. */
export const resetPlatformState = () => set(fresh());
