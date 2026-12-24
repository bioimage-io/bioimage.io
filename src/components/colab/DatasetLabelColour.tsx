import React, { useState } from 'react';
import LabelColourButton from '../annotate/LabelColourButton';
import { showToast } from '../../store/toastStore';
import { DatasetLabel, setLabelColour } from './brokerApi';

interface DatasetLabelColourProps {
  server: any;
  artifactId: string;
  name: string;
  /** What the pages show now. */
  colour: string;
  /** Whether the owner chose it. */
  chosen: boolean;
  onSaved: (labels: DatasetLabel[]) => void;
}

/**
 * The colour of a label for everybody, for those who run the dataset. It is
 * stored when the picker closes, not at every step of the choosing.
 */
const DatasetLabelColour: React.FC<DatasetLabelColourProps> = ({ server, artifactId, name, colour, chosen, onSaved }) => {
  // undefined: nothing picked. null: back to the default.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  // How many are on their way. Until they are there, `chosen` may be out of date.
  const [storing, setStoring] = useState(0);

  const store = async () => {
    const nothingNew = picked === undefined || (storing === 0 && ((picked === null && !chosen) || (picked === colour && chosen)));
    if (nothingNew) { setPicked(undefined); return; }
    setStoring((n) => n + 1);
    try {
      const { labels } = await setLabelColour(server, artifactId, name, picked);
      onSaved(labels ?? []);
    } catch (err) {
      const old = /Unknown method|has no attribute|method not found/i.test(String((err as Error)?.message ?? ''));
      showToast(old
        ? 'The annotation service is too old to store a colour. Try again after it is updated.'
        : `Could not store the colour of ${name}. Try again.`, 'info');
    } finally {
      setStoring((n) => n - 1);
      // Not one that was picked while this one was being stored.
      setPicked((now) => (now === picked ? undefined : now));
    }
  };

  return (
    // Not for the row around it, which shows and hides the label.
    <span
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className="-ml-1.5 shrink-0"
      data-testid={`label-colour-${name}`}
      data-colour={colour}
    >
      <LabelColourButton
        label={{ id: name, name, color: picked ?? colour }}
        chosen={picked === undefined ? chosen || storing > 0 : picked !== null}
        note="Everybody sees this colour, unless they pick their own."
        onChange={setPicked}
        onClose={store}
      />
    </span>
  );
};

export default DatasetLabelColour;
