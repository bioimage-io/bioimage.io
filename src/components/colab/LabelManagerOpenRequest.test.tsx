import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import LabelManager from './LabelManager';

/**
 * `openNewLabelForm` opens the new-label form on an INCREASE, which is what
 * the prop documents. It used to open on any positive value, which is not the
 * same thing once the component is unmounted and remounted.
 *
 * That happens on this page: the host unmounts LabelManager whenever it opens
 * the finetune view. So "open the form, cancel it, go to training, come back"
 * remounted with the counter still at its old value and reopened an empty form
 * the user had just dismissed, for the life of the page.
 *
 * The second case is the one that stops a lazy fix. "Never open" would satisfy
 * the first case perfectly.
 */

const base = {
  server: {},
  artifactId: 'bioimage-io/test',
  role: 'owner' as const,
  labels: [],
  labelTotals: {},
  totalImages: 0,
  selectedLabel: '',
  shownLabels: [] as string[],
  onToggleShown: () => {},
  colours: {},
  onLabelsChanged: () => {},
  onDeleteLabel: () => {},
};

const formIsOpen = () => screen.queryByPlaceholderText('Label name') !== null;

describe('LabelManager, opening the new-label form from outside', () => {
  it('does NOT reopen a dismissed form when it is remounted at the same count', () => {
    // Driven the way the host drives it. DatasetOverview holds the counter at
    // 0 and only ever increments it, and it does not unmount itself when the
    // finetune view opens, so the counter survives at whatever value it
    // reached. Mounting straight at 1 is NOT a state this host can produce,
    // and a test that did so would be asserting against a situation that
    // cannot arise.
    const { unmount, rerender } = render(<LabelManager {...base} openNewLabelForm={0} />);
    expect(formIsOpen()).toBe(false);

    // "Next: add labels"
    rerender(<LabelManager {...base} openNewLabelForm={1} />);
    expect(formIsOpen()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(formIsOpen()).toBe(false);

    // The host opens its finetune view, which unmounts this component, and the
    // user comes back. The counter has not moved.
    unmount();
    render(<LabelManager {...base} openNewLabelForm={1} />);

    expect(formIsOpen()).toBe(false);
  });

  it('DOES open when the count actually increases after a remount', () => {
    // The half that stops a lazy fix. "Never open" would satisfy the case
    // above perfectly, and this is what catches it.
    const { unmount, rerender } = render(<LabelManager {...base} openNewLabelForm={0} />);
    rerender(<LabelManager {...base} openNewLabelForm={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    unmount();

    // Back from training. The form stays shut at 1 (the case above), and then
    // the user clicks "Next: add labels" again.
    const back = render(<LabelManager {...base} openNewLabelForm={1} />);
    expect(formIsOpen()).toBe(false);
    back.rerender(<LabelManager {...base} openNewLabelForm={2} />);
    expect(formIsOpen()).toBe(true);
  });

  it('still opens on an increase within one mount', () => {
    const { rerender } = render(<LabelManager {...base} openNewLabelForm={0} />);
    expect(formIsOpen()).toBe(false);

    rerender(<LabelManager {...base} openNewLabelForm={1} />);
    expect(formIsOpen()).toBe(true);
  });

  it('opens nothing at the resting value, so a host that omits it is unaffected', () => {
    render(<LabelManager {...base} />);
    expect(formIsOpen()).toBe(false);
  });
});
