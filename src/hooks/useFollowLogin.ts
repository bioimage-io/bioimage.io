import { useEffect, useSyncExternalStore } from 'react';
import { useHyphaStore } from '../store/hyphaStore';
import { useIsSending } from '../utils/sending';

/**
 * Whether somebody has logged in in another tab since this one connected. The browser says it once only, so it
 * is noted here and not in a page: a page may be left before it can act on it.
 */
let hasLoginElsewhere = false;
const listeners = new Set<() => void>();
const note = (now: boolean) => {
  hasLoginElsewhere = now;
  listeners.forEach((listener) => listener());
};
window.addEventListener('storage', ({ key, newValue }) => {
  // Written after the token itself, and never the same twice. A logout takes it away.
  if (key === 'tokenExpiry') note(newValue !== null);
});
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/**
 * For a page with somebody's own work on it. It goes on as whoever has logged in in another tab. For the same
 * person nothing changes by it. What is on its way to the server is finished first.
 */
export function useFollowLogin(): void {
  const isWaiting = useSyncExternalStore(subscribe, () => hasLoginElsewhere);
  const isSending = useIsSending();
  const isReconnecting = useHyphaStore((state) => state.connectionStatus === 'reconnecting');
  useEffect(() => {
    if (!isWaiting || isSending || isReconnecting) return;
    note(false);
    const { reconnect, attemptReconnect } = useHyphaStore.getState();
    reconnect().catch(() => attemptReconnect());
  }, [isWaiting, isSending, isReconnecting]);
}
