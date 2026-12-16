import { useEffect, useRef } from 'react';
import { useAnnotationStore } from '../../../store/annotationStore';
import { labelForKey } from '../maskStyle';
import { strokeGate } from '../strokeGate';

/**
 * Whether a key press is meant for the page rather than for something on it.
 * Not while typing, not with a modifier (browser and tool shortcuts keep
 * theirs), not from inside a dialog or while a modal is open (the label
 * behind it would change unseen), and not while a stroke is open (the stroke
 * would be filed under the new label, see strokeGate).
 */
export function pageOwnsKey(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) {
    return false;
  }
  if (t && typeof t.closest === 'function' && t.closest('[role="dialog"],[role="alertdialog"]')) return false;
  if (document.querySelector('[aria-modal="true"]')) return false;
  if (strokeGate.open) return false;
  return true;
}

/** Number keys 1 to 8 select the dataset's labels in order. */
export function useLabelNumberKeys(onSelect: (id: string) => void): void {
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const next = labelForKey(useAnnotationStore.getState().labels, e.key);
      if (!next || !pageOwnsKey(e)) return;
      e.preventDefault();
      onSelectRef.current(next.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
