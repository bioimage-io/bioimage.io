import React, { useCallback, useEffect, useRef, useState } from 'react';
import Editor, { EditorProps } from '@monaco-editor/react';
import { loadMonaco } from '../utils/loadMonaco';

/**
 * The text editor, for every page of the site. It takes the properties of `@monaco-editor/react`.
 *
 * Its program comes from another server. When that cannot be reached this says so and offers another
 * try. The text itself belongs to the page around it and is not touched by any of this.
 */
const CodeEditor: React.FC<EditorProps> = (props) => {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const mounted = useRef(true);

  const load = useCallback(() => {
    setState('loading');
    loadMonaco().then(
      () => { if (mounted.current) setState('ready'); },
      () => { if (mounted.current) setState('failed'); },
    );
  }, []);

  useEffect(() => {
    mounted.current = true;
    load();
    return () => { mounted.current = false; };
  }, [load]);

  if (state === 'ready') return <Editor {...props} />;

  const { height = '100%', width = '100%' } = props;
  return (
    <div style={{ height, width }} className="flex flex-col items-center justify-center p-6 text-center">
      {state === 'loading' ? 'Loading...' : (
        <div role="alert">
          <div className="text-xl font-semibold text-gray-900 mb-2">The text editor could not be loaded</div>
          <p className="text-gray-600 max-w-md">The connection to its server failed.{!props.options?.readOnly && ' Your changes are kept.'}</p>
          <button
            type="button"
            onClick={load}
            className="mt-6 px-4 py-2 rounded-md font-medium bg-blue-600 text-white hover:bg-blue-700"
          >
            Try again
          </button>
        </div>
      )}
    </div>
  );
};

export default CodeEditor;
