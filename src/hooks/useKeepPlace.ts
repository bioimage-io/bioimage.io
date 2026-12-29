import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { OnMount } from '@monaco-editor/react';

type CodeEditor = Parameters<OnMount>[0];

/**
 * Keeps the caret and the scroll position when a text editor gets another text from outside.
 *
 * The editor component puts a new `value` in place of the whole old text, which leaves the caret behind the
 * last line. The view does not move, so the caret is out of sight and the next key goes to the end.
 *
 * Give it the `value` of the editor, and give what it returns to `onMount`.
 */
export function useKeepPlace(value: string): OnMount {
  const editorRef = useRef<CodeEditor | null>(null);
  const place = useRef<{ selections: ReturnType<CodeEditor['getSelections']>; top: number; left: number } | null>(null);

  // Before the editor component sees the new text, which it does in an effect. Typing is not meant: then the
  // editor has the text already.
  useLayoutEffect(() => {
    const editor = editorRef.current;
    place.current = editor?.getModel() && editor.getValue() !== value
      ? { selections: editor.getSelections(), top: editor.getScrollTop(), left: editor.getScrollLeft() }
      : null;
  }, [value]);

  // After it: the effects of a child run before the ones of its parent. A line that is gone means the last one.
  useEffect(() => {
    const editor = editorRef.current;
    const was = place.current;
    place.current = null;
    if (!was?.selections || !editor?.getModel()) return;
    editor.setSelections(was.selections);
    editor.setScrollPosition({ scrollTop: was.top, scrollLeft: was.left });
  }, [value]);

  return useCallback((editor) => { editorRef.current = editor; }, []);
}
