import React, { useEffect, useState } from 'react';
import { Dialog } from '@mui/material';
import { describeExampleError, getImageUrl, LabelExample, markLabelExample } from './brokerApi';
import { AnnotationPair, listLatestPairs, withStageRetry } from './datasetApi';
import { isExample } from './labelExamples';
import { readExample } from '../annotate/hooks/useLabelExamples';
import { ExamplePicture } from './LabelExamples';

interface AddExampleDialogProps {
  server: any;
  artifactManager: any;
  artifactId: string;
  label: string;
  colour: string;
  examples: readonly LabelExample[];
  imageStems: readonly string[];
  onClose: () => void;
  onAdded: (examples: LabelExample[]) => void;
  onDraw: (stem: string) => void;
}

type Way = 'saved' | 'draw';

/** "20261224-091558" as a date and time the reader knows. The names are in UTC. */
export function savedAt(timestamp: string): string {
  const m = timestamp.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
  if (!m) return timestamp;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Add one example of a label: an annotation that is saved, or a new drawing. */
const AddExampleDialog: React.FC<AddExampleDialogProps> = ({
  server, artifactManager, artifactId, label, colour, examples, imageStems, onClose, onAdded, onDraw,
}) => {
  const [way, setWay] = useState<Way>('saved');
  const [pairs, setPairs] = useState<AnnotationPair[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [pair, setPair] = useState<AnnotationPair | null>(null);
  const [stem, setStem] = useState<string | null>(null);
  const [view, setView] = useState<{ imageUrl: string | null; maskUrl: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listLatestPairs(artifactManager, artifactId, label).then(
      (found) => {
        if (!active) return;
        const open = found.filter((p) => !isExample(p, examples));
        setPairs(open);
        setPair(open[0] ?? null);
        // Nothing is saved to pick from, so drawing is the way.
        if (open.length === 0) setWay('draw');
      },
      () => { if (active) { setPairs([]); setFailed(true); } },
    );
    return () => { active = false; };
    // Read once, when the dialog opens.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setStem((now) => now ?? imageStems[0] ?? null); }, [imageStems]);

  const shownStem = way === 'saved' ? pair?.stem ?? null : stem;
  const maskPath = way === 'saved' ? pair?.pngPath ?? null : null;
  useEffect(() => {
    setView(null);
    if (!shownStem) return undefined;
    let active = true;
    let close = () => {};
    readExample(
      () => getImageUrl(server, artifactId, shownStem),
      maskPath ? () => withStageRetry(() => artifactManager.get_file({ artifact_id: artifactId, file_path: maskPath, stage: true, _rkwargs: true })) : null,
      colour,
    ).then((read) => {
      if (!active) { read.close(); return; }
      close = read.close;
      setView(read);
    });
    return () => { active = false; close(); };
  }, [server, artifactManager, artifactId, shownStem, maskPath, colour]);

  const use = async () => {
    if (!pair) return;
    setBusy(true);
    setError(null);
    try {
      const res = await markLabelExample(server, artifactId, {
        label, userFolder: pair.userFolder, stem: pair.stem, timestamp: pair.timestamp,
      });
      onAdded(res.examples ?? []);
    } catch (err) {
      setError(describeExampleError(err));
      setBusy(false);
    }
  };

  const tab = (value: Way, text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={way === value}
      onClick={() => { setWay(value); setError(null); }}
      className={`px-3 py-1.5 text-sm font-medium rounded-lg transition-colors ${way === value ? 'bg-purple-100 text-purple-800' : 'text-gray-600 hover:bg-gray-100'}`}
    >
      {text}
    </button>
  );
  const item = (key: string, name: string, note: string | null, chosen: boolean, choose: () => void) => (
    <li key={key}>
      <button
        type="button"
        onClick={choose}
        aria-pressed={chosen}
        className={`w-full text-left px-3 py-1.5 rounded-lg transition-colors ${chosen ? 'bg-purple-50 text-purple-900' : 'hover:bg-gray-50 text-gray-800'}`}
      >
        <span className="block text-sm truncate" title={name}>{name}</span>
        {note && <span className="block text-xs text-gray-500">{note}</span>}
      </button>
    </li>
  );
  const none = way === 'saved'
    ? (pairs === null ? 'Loading saved annotations...'
      : failed ? 'Could not read the saved annotations. Close this and try again.'
        : pairs.length === 0 ? `No saved annotation of ${label} to pick.` : null)
    : imageStems.length === 0 ? 'Add an image to the dataset first.' : null;

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="md" fullWidth aria-labelledby="add-example-title" PaperProps={{ sx: { borderRadius: 3 } }}>
      <div className="px-6 pt-5 pb-3">
        <h2 id="add-example-title" className="text-lg font-semibold text-gray-900">Add an example of {label}</h2>
        <p className="mt-0.5 text-sm text-gray-500">Annotators see it next to the image they work on.</p>
        <div role="tablist" aria-label="Where the example comes from" className="mt-3 flex gap-1">
          {tab('saved', 'Pick a saved annotation')}
          {tab('draw', 'Draw a new one')}
        </div>
      </div>
      <div className="px-6 grid grid-cols-1 sm:grid-cols-[240px_1fr] gap-4 min-h-0">
        {none ? <p className="text-sm text-gray-500 py-6">{none}</p> : (
          <ul className="space-y-0.5 overflow-y-auto max-h-40 sm:max-h-[360px]">
            {way === 'saved'
              ? pairs!.map((p) => item(p.pngPath, p.stem, `Saved ${savedAt(p.timestamp)}`, p === pair, () => setPair(p)))
              : imageStems.map((s) => item(s, s, null, s === stem, () => setStem(s)))}
          </ul>
        )}
        <ExamplePicture view={view} loading={!view && !!shownStem} alt={shownStem ? `Preview of ${shownStem}` : ''} className="rounded-xl h-52 sm:h-[360px]" />
      </div>
      <div className="px-6 py-4 flex items-center justify-end gap-2">
        {error && <p className="mr-auto text-sm text-red-600" role="alert">{error}</p>}
        <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 text-sm font-medium rounded-lg text-gray-700 hover:bg-gray-100 disabled:opacity-50">
          Cancel
        </button>
        <button
          type="button"
          onClick={way === 'saved' ? use : () => stem && onDraw(stem)}
          disabled={busy || (way === 'saved' ? !pair : !stem)}
          className="px-4 py-2 text-sm font-medium rounded-lg bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50 transition-colors"
        >
          {way === 'saved' ? (busy ? 'Adding...' : 'Use as example') : 'Draw on this image'}
        </button>
      </div>
    </Dialog>
  );
};

export default AddExampleDialog;
