import React, { useMemo, useState } from 'react';
import {
  describeExampleError, getImageUrl, getLabelExampleUrls, LabelExample, MAX_LABEL_EXAMPLES, unmarkLabelExample,
} from './brokerApi';
import { exampleKey } from './labelExamples';
import { useLabelExamples, ExampleView } from '../annotate/hooks/useLabelExamples';
import AddExampleDialog from './AddExampleDialog';

/** An image with its masks over it, or a grey field while it is not there. The field pulses while it loads. */
export const ExamplePicture: React.FC<{ view: Pick<ExampleView, 'imageUrl' | 'maskUrl'> | null; alt: string; className?: string; loading?: boolean }> = ({
  view, alt, className = '', loading = false,
}) => (
  <span
    className={`relative block overflow-hidden ${loading ? 'bg-gray-200 animate-pulse motion-reduce:animate-none' : 'bg-gray-100'} ${className}`}
    title={loading ? 'Loading this example' : undefined}
  >
    {view?.imageUrl && <img src={view.imageUrl} alt={alt} className="absolute inset-0 w-full h-full object-contain" />}
    {view?.maskUrl && (
      <img src={view.maskUrl} alt="" aria-hidden="true" className="absolute inset-0 w-full h-full object-contain" style={{ imageRendering: 'pixelated' }} />
    )}
  </span>
);

interface LabelExamplesProps {
  server: any;
  artifactManager: any;
  artifactId: string;
  label: string;
  colour: string;
  examples: readonly LabelExample[];
  /** Images that can be drawn on. */
  imageStems: readonly string[];
  onChanged: (examples: LabelExample[]) => void;
  /** Open an image to draw an example on it. */
  onDraw: (stem: string) => void;
}

/**
 * What annotators see of a label besides its description: up to three
 * annotations as pictures. The people who run the dataset add and remove them
 * here, right at the label.
 */
const LabelExamples: React.FC<LabelExamplesProps> = ({
  server, artifactManager, artifactId, label, colour, examples, imageStems, onChanged, onDraw,
}) => {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const keys = examples.map(exampleKey).join('|');
  // A new object when the examples change, so they are read again.
  const service = useMemo(
    () => (keys ? {
      getLabelExampleUrls: (l: string) => getLabelExampleUrls(server, artifactId, l),
      getImageUrl: (stem: string) => getImageUrl(server, artifactId, stem),
    } : null),
    [server, artifactId, keys],
  );
  const state = useLabelExamples(service, label, colour);
  const views = new Map((state.status === 'ready' ? state.examples : []).map((v) => [v.key, v]));
  const full = examples.length >= MAX_LABEL_EXAMPLES;

  const remove = async (example: LabelExample) => {
    setRemoving(exampleKey(example));
    setError(null);
    try {
      const { examples: left } = await unmarkLabelExample(server, artifactId, {
        label, userFolder: example.user_folder ?? '', stem: example.stem, timestamp: example.timestamp,
      });
      onChanged(left ?? []);
    } catch (err) {
      setError(describeExampleError(err));
    } finally {
      setRemoving(null);
    }
  };

  return (
    // Clicks and keys here are not for the row around it, which shows and hides the label.
    <div className="mt-1.5 pl-[22px]" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} data-testid={`label-example-row-${label}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        {examples.map((example) => {
          const key = exampleKey(example);
          const view = views.get(key);
          return (
            <span key={key} className="relative group" data-testid="label-example-thumb">
              <ExamplePicture view={view ?? null} loading={view ? view.loading : state.status === 'loading'} alt={`Example of ${label} on ${example.stem}`} className="w-11 h-11 rounded-md ring-1 ring-black/10" />
              <button
                type="button"
                onClick={() => remove(example)}
                disabled={removing !== null}
                aria-label={`Remove the example on ${example.stem}`}
                title="Remove this example. The annotation stays."
                className="absolute -top-1.5 -right-1.5 w-[18px] h-[18px] flex items-center justify-center rounded-full bg-white border border-gray-300 text-gray-500 hover:text-red-600 hover:border-red-300 disabled:opacity-50 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-purple-500"
              >
                {removing === key ? (
                  <span className="w-2 h-2 rounded-full bg-gray-300 animate-pulse" />
                ) : (
                  <svg width="8" height="8" viewBox="0 0 8 8" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M1 1l6 6M7 1L1 7" /></svg>
                )}
              </button>
            </span>
          );
        })}
        <button
          type="button"
          onClick={() => { setError(null); setAdding(true); }}
          disabled={full}
          data-testid={`label-add-example-${label}`}
          className="text-xs font-medium text-purple-600 hover:text-purple-700 disabled:text-gray-400 transition-colors"
        >
          + Add example
        </button>
      </div>
      {full && <p className="mt-1 text-xs text-gray-400">{MAX_LABEL_EXAMPLES} examples at most. Remove one to add another.</p>}
      {error && <p className="mt-1 text-xs text-red-600" role="alert">{error}</p>}
      {adding && (
        <AddExampleDialog
          server={server}
          artifactManager={artifactManager}
          artifactId={artifactId}
          label={label}
          colour={colour}
          examples={examples}
          imageStems={imageStems}
          onClose={() => setAdding(false)}
          onAdded={(next) => { setAdding(false); onChanged(next); }}
          onDraw={onDraw}
        />
      )}
    </div>
  );
};

export default LabelExamples;
