// The hosted web build is a shared demo: judges try it, close the tab, and the next visit must start on the Welcome
// screen again, not inside whoever was signed in last. A browser tab's sessionStorage lives exactly as long as the
// tab (it survives reloads, not a close), so a missing marker means "a new visit": the gate then signs out and wipes
// the device state once before anything renders, and only then marks the tab (so a reload mid-reset resets again).
// The Android and iPhone apps keep their sign-in as usual.

type TabStore = Pick<Storage, 'getItem' | 'setItem'>;
const MARKER = 'everthere.tabOpen';

let fresh = false;
let tab: TabStore | null = null;

/**
 * Called once at startup (main.tsx): is this a new visit in this browser tab? Never on native, and never when the
 * browser blocks storage (then nothing is reset, rather than resetting every load).
 */
export function noteWebVisit(native: boolean, store: TabStore | null = safeSessionStorage()): boolean {
  fresh = false;
  tab = null;
  if (native || !store) return false;
  try {
    fresh = !store.getItem(MARKER);
    tab = store;
  } catch {
    fresh = false;
  }
  return fresh;
}

/** True once, on a new visit: the caller resets the session, then calls finishWebVisitReset(). */
export function takeFreshWebVisit(): boolean {
  const f = fresh;
  fresh = false;
  return f;
}

/** The reset is done: later loads in this tab (reloads) keep whoever signs in next. */
export function finishWebVisitReset(): void {
  try {
    tab?.setItem(MARKER, '1');
  } catch {
    /* a blocked store only means the next load resets again */
  }
}

function safeSessionStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}
