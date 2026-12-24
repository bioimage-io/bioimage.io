import { create } from 'zustand';

/**
 * One short message at the bottom of the page, for a SUCCESS the user would
 * otherwise only infer (a delete that went through, a label that was made).
 * Errors do not go here: they are said inline, next to their cause.
 *
 * Three seconds, and a newer message replaces an older one rather than
 * queueing behind it, so a burst of successes never keeps the corner busy.
 */
export const TOAST_MS = 3000;

export type ToastType = 'success' | 'info';

interface ToastState {
  message: string;
  type: ToastType;
  /** How long it stays, in milliseconds. */
  duration: number;
  /** Bumped per message, so the same text twice still restarts the timer. */
  id: number;
  open: boolean;
  show: (message: string, type?: ToastType, duration?: number) => void;
  close: () => void;
}

export const useToastStore = create<ToastState>((set) => ({
  message: '',
  type: 'success',
  duration: TOAST_MS,
  id: 0,
  open: false,
  show: (message, type = 'success', duration = TOAST_MS) =>
    set((s) => ({ message, type, duration, id: s.id + 1, open: true })),
  close: () => set({ open: false }),
}));

/** Show a success message, for three seconds unless it takes longer to read. Callable from anywhere. */
export function showToast(message: string, type: ToastType = 'success', duration: number = TOAST_MS): void {
  useToastStore.getState().show(message, type, duration);
}
