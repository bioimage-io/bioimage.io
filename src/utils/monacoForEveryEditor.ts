import { loader } from '@monaco-editor/react';
import { loadMonaco } from './loadMonaco';

/**
 * Makes every editor of the site load its program with `loadMonaco`.
 *
 * The library's own loader asks once and remembers a failure until the page is reloaded. One editor
 * that failed, on whatever page, then kept all others at "Loading..." although the program was there.
 */
export function loadMonacoForEveryEditor(): void {
  (loader as any).init = () => {
    let cancelled = false;
    const arriving: any = loadMonaco().then(() => {
      // What the library expects of an editor that has left the page meanwhile.
      if (cancelled) return Promise.reject({ type: 'cancelation' });
      return (window as any).monaco;
    });
    arriving.cancel = () => { cancelled = true; };
    return arriving;
  };
}
