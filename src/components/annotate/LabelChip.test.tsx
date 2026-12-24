import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LabelChip from './LabelChip';
import { Label } from '../../store/annotationStore';

const mito: Label = {
  id: 'mitochondria', name: 'mitochondria', color: '#e11d48', guide: 'Outline each one.', guideState: 'loaded',
};
/** A label whose guide was READ and is genuinely empty. */
const nucleus: Label = { id: 'nucleus', name: 'nucleus', color: '#2563eb', guide: '', guideState: 'loaded' };
/** The same empty guide, but the read did not succeed. */
const unread: Label = { id: 'nucleus', name: 'nucleus', color: '#2563eb', guide: '', guideState: 'unavailable' };
/** The same empty guide again, with the read still in flight. */
const pending: Label = { id: 'nucleus', name: 'nucleus', color: '#2563eb', guide: '', guideState: 'loading' };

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

  it('does NOT claim there is no guidance when the guide could not be read', async () => {
    // The defect a review caught. The guide is fetched straight from the
    // artifact manager, and a screening-link annotator on a non-public dataset
    // has no read access, so this is their only path. Telling them nobody has
    // written guidance is a statement about a file that was never opened.
    render(<LabelChip labels={[unread]} activeLabel={unread} />);
    fireEvent.keyDown(document, { key: 'g' });
    await waitFor(() => expect(guideOpen()).toBe(true));

    const panel = screen.getByTestId('annotate-label-guide');
    expect(panel).not.toHaveTextContent(/No guidance has been written/);
    expect(panel).toHaveTextContent(/could not be loaded/);
  });

  it('still says so plainly when the guide WAS read and is empty', async () => {
    // The control for the case above: the two differ only in `guideState`, so
    // without this the fix could just be the old sentence deleted.
    render(<LabelChip labels={[nucleus]} activeLabel={nucleus} />);
    fireEvent.keyDown(document, { key: 'g' });
    await waitFor(() => expect(guideOpen()).toBe(true));

    const panel = screen.getByTestId('annotate-label-guide');
    expect(panel).toHaveTextContent(/No guidance has been written for nucleus yet\./);
    expect(panel).not.toHaveTextContent(/could not be loaded/);
  });

  it('does NOT claim the guide failed while it is still loading', async () => {
    // Caught by a live run, not by review: the panel can be opened in the
    // moment between first paint and discovery answering, and a two-state
    // version told the user the guide could not be loaded while it was on its
    // way.
    render(<LabelChip labels={[pending]} activeLabel={pending} />);
    fireEvent.keyDown(document, { key: 'g' });
    await waitFor(() => expect(guideOpen()).toBe(true));

    const panel = screen.getByTestId('annotate-label-guide');
    expect(panel).not.toHaveTextContent(/could not be loaded/);
    expect(panel).not.toHaveTextContent(/No guidance has been written/);
    expect(panel).toHaveTextContent(/Loading guidance/);
  });

  it('ignores an auto-repeat, so holding g does not flicker the panel', async () => {
    render(<LabelChip labels={[mito]} activeLabel={mito} />);

    fireEvent.keyDown(document, { key: 'g' });
    await waitFor(() => expect(guideOpen()).toBe(true));

    // Held down: the browser sends repeats, which used to toggle every time.
    //
    // Deliberately an ODD number of them. With two, an unguarded handler
    // toggles closed and open again and ends in the state this asserts, so the
    // case passed with the guard removed. A single repeat has nowhere to hide.
    fireEvent.keyDown(document, { key: 'g', repeat: true });
    expect(guideOpen()).toBe(true);

    fireEvent.keyDown(document, { key: 'g', repeat: true });
    fireEvent.keyDown(document, { key: 'g', repeat: true });
    expect(guideOpen()).toBe(true);

    // Control: a fresh press still closes it, so the guard is about repeats
    // and not about a second press being swallowed.
    fireEvent.keyDown(document, { key: 'g' });
    await waitFor(() => expect(guideOpen()).toBe(false));
  });

  it('switches the label being annotated when another label is picked', async () => {
    const onSelect = jest.fn();
    render(<LabelChip labels={[mito, nucleus]} activeLabel={mito} onSelectLabel={onSelect} />);
    fireEvent.click(chip());
    await waitFor(() => expect(guideOpen()).toBe(true));
    // With switching available the panel no longer says labels cannot be switched.
    expect(screen.getByTestId('annotate-label-guide')).not.toHaveTextContent(/One image holds one label for now/);
    fireEvent.click(screen.getByTestId(`switch-label-${nucleus.id}`));
    expect(onSelect).toHaveBeenCalledWith(nucleus.id);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('offers "none in this image" only while the active label has no masks', async () => {
    const onToggle = jest.fn();
    const { rerender } = render(
      <LabelChip labels={[mito]} activeLabel={mito} onSelectLabel={jest.fn()} onToggleNone={onToggle} activeHasMasks />,
    );
    fireEvent.click(chip());
    await waitFor(() => expect(guideOpen()).toBe(true));
    expect(screen.getByTestId('label-none-in-image')).toBeDisabled();
    rerender(
      <LabelChip labels={[mito]} activeLabel={mito} onSelectLabel={jest.fn()} onToggleNone={onToggle} activeHasMasks={false} />,
    );
    fireEvent.click(screen.getByTestId('label-none-in-image'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('shows the examples of the active label', async () => {
    const examples = {
      status: 'ready' as const,
      examples: [
        { key: 'u/a/1', stem: 'a', imageUrl: 'data:image/png;base64,AAAA', maskUrl: 'data:image/png;base64,BBBB' },
        { key: 'u/b/1', stem: 'b', imageUrl: null, maskUrl: 'data:image/png;base64,CCCC' },
      ],
    };
    render(<LabelChip labels={[mito, nucleus]} activeLabel={mito} onSelectLabel={jest.fn()} examples={examples} />);
    fireEvent.click(chip());
    await waitFor(() => expect(guideOpen()).toBe(true));
    expect(screen.getByTestId('label-examples')).toHaveTextContent('EXAMPLES');
    expect(screen.getAllByTestId('label-example')).toHaveLength(2);
  });

  it('closes on a switch, and reopens only once the new label\'s examples have arrived', async () => {
    const ready = (label: string, n: number) => ({
      status: 'ready' as const,
      label,
      examples: Array.from({ length: n }, (_, i) => ({ key: `k${i}`, stem: `s${i}`, imageUrl: null, maskUrl: null })),
    });
    const onSelect = jest.fn();
    const { rerender } = render(
      <LabelChip labels={[mito, nucleus]} activeLabel={mito} onSelectLabel={onSelect} examples={ready('mitochondria', 0)} />,
    );
    fireEvent.click(chip());
    await waitFor(() => expect(guideOpen()).toBe(true));
    fireEvent.click(screen.getByTestId(`switch-label-${nucleus.id}`));
    // The parent switches; for one render the examples are still the old label's.
    rerender(<LabelChip labels={[mito, nucleus]} activeLabel={nucleus} onSelectLabel={onSelect} examples={ready('mitochondria', 2)} />);
    await waitFor(() => expect(guideOpen()).toBe(false));
    rerender(<LabelChip labels={[mito, nucleus]} activeLabel={nucleus} onSelectLabel={onSelect} examples={{ status: 'loading' }} />);
    expect(guideOpen()).toBe(false);
    rerender(<LabelChip labels={[mito, nucleus]} activeLabel={nucleus} onSelectLabel={onSelect} examples={ready('nucleus', 1)} />);
    await waitFor(() => expect(guideOpen()).toBe(true));
    expect(screen.getAllByTestId('label-example')).toHaveLength(1);
  });

  it('stays closed after switching to a label without examples (control)', async () => {
    const onSelect = jest.fn();
    const { rerender } = render(<LabelChip labels={[mito, nucleus]} activeLabel={mito} onSelectLabel={onSelect} />);
    fireEvent.click(chip());
    await waitFor(() => expect(guideOpen()).toBe(true));
    fireEvent.click(screen.getByTestId(`switch-label-${nucleus.id}`));
    rerender(
      <LabelChip labels={[mito, nucleus]} activeLabel={nucleus} onSelectLabel={onSelect} examples={{ status: 'ready', label: 'nucleus', examples: [] }} />,
    );
    await waitFor(() => expect(guideOpen()).toBe(false));
  });

  it('shows no examples section when the label has none or they cannot be read (control)', async () => {
    const { rerender } = render(
      <LabelChip labels={[mito]} activeLabel={mito} examples={{ status: 'ready', examples: [] }} />,
    );
    fireEvent.click(chip());
    await waitFor(() => expect(guideOpen()).toBe(true));
    expect(screen.queryByTestId('label-examples')).toBeNull();
    rerender(<LabelChip labels={[mito]} activeLabel={mito} examples={{ status: 'unavailable' }} />);
    expect(screen.queryByTestId('label-examples')).toBeNull();
    expect(screen.getByTestId('annotate-label-guide')).not.toHaveTextContent(/could not|failed/i);
  });

  it('offers no other label while they are loading', () => {
    render(<LabelChip labels={[mito, nucleus]} activeLabel={mito} onSelectLabel={() => {}} loading />);
    fireEvent.click(screen.getByTestId('annotate-label-chip'));
    expect(screen.getByTestId('label-chip-loading')).toHaveTextContent('Loading labels...');
    expect(screen.queryByTestId(`switch-label-${nucleus.id}`)).toBeNull();
  });
});
