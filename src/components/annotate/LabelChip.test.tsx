import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LabelChip from './LabelChip';
import { Label } from '../../store/annotationStore';

const mito: Label = { id: 'mitochondria', name: 'mitochondria', color: '#e11d48', guide: 'Outline each one.' };
const nucleus: Label = { id: 'nucleus', name: 'nucleus', color: '#2563eb', guide: '' };

const chip = () => screen.getByTestId('annotate-label-chip');
const guideOpen = () => screen.queryByTestId('annotate-label-guide') !== null;

describe('LabelChip', () => {
  it('names the active label, and does not show its guide until asked', () => {
    render(<LabelChip labels={[mito, nucleus]} activeLabel={mito} />);

    expect(chip()).toHaveTextContent('mitochondria');
    // The guide is reference material, shown on demand and never as permanent
    // prose. Asserting the ABSENCE matters as much as the presence below: a
    // panel that is always open is a different feature from this one.
    expect(guideOpen()).toBe(false);
    expect(screen.queryByText('Outline each one.')).toBeNull();
  });

  it('opens and closes on the g key', async () => {
    render(<LabelChip labels={[mito, nucleus]} activeLabel={mito} />);

    fireEvent.keyDown(document, { key: 'g' });
    await waitFor(() => expect(guideOpen()).toBe(true));
    expect(screen.getByText('Outline each one.')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'g' });
    await waitFor(() => expect(guideOpen()).toBe(false));
  });

  it('opens on a click too, so it is not keyboard-only', async () => {
    render(<LabelChip labels={[mito]} activeLabel={mito} />);
    fireEvent.click(chip());
    await waitFor(() => expect(guideOpen()).toBe(true));
  });

  it('ignores g while typing, and with a modifier held', async () => {
    // Same guard the tool shortcuts use. Without the first arm, typing the
    // letter g into any field pops a panel over the image; without the second,
    // this steals browser and OS chords.
    render(
      <>
        <input data-testid="field" />
        <LabelChip labels={[mito]} activeLabel={mito} />
      </>,
    );

    fireEvent.keyDown(screen.getByTestId('field'), { key: 'g' });
    expect(guideOpen()).toBe(false);

    fireEvent.keyDown(document, { key: 'g', ctrlKey: true });
    expect(guideOpen()).toBe(false);
    fireEvent.keyDown(document, { key: 'g', metaKey: true });
    expect(guideOpen()).toBe(false);

    // The control: the same key with nothing in the way DOES open it, so the
    // three negatives above are about the guards and not about a chip that
    // never opens at all.
    fireEvent.keyDown(document, { key: 'g' });
    await waitFor(() => expect(guideOpen()).toBe(true));
  });

  it('says so plainly when a label has no guide', async () => {
    render(<LabelChip labels={[nucleus]} activeLabel={nucleus} />);
    fireEvent.keyDown(document, { key: 'g' });
    await waitFor(() => expect(guideOpen()).toBe(true));
    expect(screen.getByText(/No guidance has been written for nucleus yet\./)).toBeInTheDocument();
  });

  it('lists the dataset\'s other labels, and says why they are not switchable', async () => {
    render(<LabelChip labels={[mito, nucleus]} activeLabel={mito} />);
    fireEvent.keyDown(document, { key: 'g' });
    await waitFor(() => expect(guideOpen()).toBe(true));

    const panel = screen.getByTestId('annotate-label-guide');
    expect(panel).toHaveTextContent('nucleus');
    // The save path keys its directory on the session's label, so switching
    // here would file one label's work under another. The user is told that
    // rather than left to find a disabled control.
    expect(panel).toHaveTextContent(/One image holds one label for now/);
  });

  it('omits the other-labels section when the dataset has only one', async () => {
    render(<LabelChip labels={[mito]} activeLabel={mito} />);
    fireEvent.keyDown(document, { key: 'g' });
    await waitFor(() => expect(guideOpen()).toBe(true));
    expect(screen.getByTestId('annotate-label-guide')).not.toHaveTextContent('OTHER LABELS HERE');
  });
});
