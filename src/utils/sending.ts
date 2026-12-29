import { useSyncExternalStore } from 'react';
import { holdSession } from './sessionHold';

/**
 * What is on its way to the server in more than one step: an upload, a publish, a comment.
 *
 * It belongs to the person who began it. So a dropped connection does not sign them out meanwhile, and no
 * page goes on as somebody else before it has ended. It is counted here and not in the page: an upload goes
 * on when its page is left.
 */
let running = 0;
const listeners = new Set<() => void>();
const setRunning = (now: number) => {
  running = now;
  listeners.forEach((listener) => listener());
};

/** Counts until the returned function is called. Calling that twice is harmless. */
export function beginSending(): () => void {
  const releaseSession = holdSession();
  setRunning(running + 1);
  let hasEnded = false;
  return () => {
    if (hasEnded) return;
    hasEnded = true;
    releaseSession();
    setRunning(running - 1);
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const isSendingNow = (): boolean => running > 0;
export const useIsSending = (): boolean => useSyncExternalStore(subscribe, isSendingNow);
