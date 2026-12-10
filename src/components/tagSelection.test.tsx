import React, { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';

import TagSelection, { tagCategories } from './TagSelection';

/**
 * The panel is two different controls depending on who renders it.
 *
 * In the search row it is a MULTI-SELECT: the selection is a set that narrows together, so
 * picking several tags is the ordinary case. It used to close on the first pick, which cost one
 * reopen per tag, and nothing cleared the selection, so undoing a filter meant clicking each
 * chosen tag again while remembering which ones they were.
 *
 * In the model editor it is a ONE-SHOT PICKER that adds a tag to the model being edited. It
 * passes no `selectedTags`, so nothing in the panel changes when a tag is added, and leaving it
 * open there would show an unchanged panel after a click. That is why `closeOnSelect` defaults
 * to true and the search row opts out, rather than the behaviour simply changing for everyone.
 */

const A_TAG = tagCategories.modality[0];   // electron-microscopy
const B_TAG = tagCategories.dims[0];       // 2d
const C_TAG = tagCategories.task[0];       // semantic-segmentation

/** The search row's wiring, small enough to assert against and real enough to be worth it. */
const Filtering: React.FC<{ initial?: string[] }> = ({ initial = [] }) => {
  const [tags, setTags] = useState<string[]>(initial);
  return (
    <>
      <div data-testid="selection">{tags.join(',')}</div>
      <TagSelection
        selectedTags={tags}
        closeOnSelect={false}
        onTagSelect={(t) => setTags(prev => (prev.includes(t) ? prev.filter(x => x !== t) : [...prev, t]))}
        onClearTags={() => setTags([])}
      />
    </>
  );
};

// The trigger's accessible name changes with the selection ("Filter by tags" when empty,
// "Filter by tags, 2 active: ..." otherwise), so match the common prefix rather than the empty
// form. Matching only the empty form made every case that starts with tags fail on the opener
// instead of on its own assertion.
const openPanel = async () => {
  await userEvent.click(screen.getByRole('button', { name: /^Filter by tags/i }));
  return screen.getByText('Filter by Tags');
};

describe('TagSelection, as the search row uses it', () => {
  it('stays open across several picks, instead of closing on the first', async () => {
    // The complaint this fixes, and the assertion is on three picks rather than one: a single
    // pick would also pass against a panel that closed on the second.
    render(<Filtering />);
    await openPanel();

    await userEvent.click(screen.getByRole('button', { name: A_TAG }));
    expect(screen.getByText('Filter by Tags')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: B_TAG }));
    expect(screen.getByText('Filter by Tags')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: C_TAG }));
    expect(screen.getByText('Filter by Tags')).toBeInTheDocument();

    // And all three landed, so staying open is not hiding a dropped write.
    expect(screen.getByTestId('selection')).toHaveTextContent(`${A_TAG},${B_TAG},${C_TAG}`);
  });

  it('CONTROL: the picker form still closes on a pick, so the editor is unchanged', async () => {
    // Without this, the case above would also pass against a component that had simply stopped
    // closing for everyone, which would change the model editing page.
    const onTagSelect = jest.fn();
    render(<TagSelection onTagSelect={onTagSelect} />);
    await openPanel();

    await userEvent.click(screen.getByRole('button', { name: A_TAG }));

    expect(onTagSelect).toHaveBeenCalledWith(A_TAG);
    await waitFor(() => expect(screen.queryByText('Filter by Tags')).not.toBeInTheDocument());
  });

  it('offers no clear control until something is selected', async () => {
    render(<Filtering />);
    await openPanel();

    expect(screen.queryByTestId('tag-filter-clear-all')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: A_TAG }));

    expect(screen.getByTestId('tag-filter-clear-all')).toBeInTheDocument();
  });

  it('empties the whole selection in one activation', async () => {
    // Three tags, one click. The old way out was three clicks, on tags the closed trigger did
    // not name.
    render(<Filtering initial={[A_TAG, B_TAG, C_TAG]} />);
    await openPanel();
    expect(screen.getByTestId('selection')).toHaveTextContent(`${A_TAG},${B_TAG},${C_TAG}`);

    await userEvent.click(screen.getByTestId('tag-filter-clear-all'));

    expect(screen.getByTestId('selection')).toHaveTextContent('');
    // The control goes away with the selection it cleared, and the panel stays open so the next
    // choice does not need a reopen.
    expect(screen.queryByTestId('tag-filter-clear-all')).not.toBeInTheDocument();
    expect(screen.getByText('Filter by Tags')).toBeInTheDocument();
  });

  it('clears in ONE call, not one per selected tag', async () => {
    // This is the bug a loop over onTagSelect would have: each call builds its next list from
    // the selection captured at render, so three calls would all start from the same list and
    // only the last would survive. Asserting the call count is what rules that implementation
    // out, since the end state alone can look right in a toy harness and fail against the URL.
    const onTagSelect = jest.fn();
    const onClearTags = jest.fn();
    render(
      <TagSelection
        selectedTags={[A_TAG, B_TAG, C_TAG]}
        closeOnSelect={false}
        onTagSelect={onTagSelect}
        onClearTags={onClearTags}
      />,
    );
    await openPanel();

    await userEvent.click(screen.getByTestId('tag-filter-clear-all'));

    expect(onClearTags).toHaveBeenCalledTimes(1);
    expect(onTagSelect).not.toHaveBeenCalled();
  });

  it('hides the clear control when the caller cannot clear', async () => {
    // A control that calls nothing is worse than no control. A caller that does not pass
    // onClearTags gets no button rather than a dead one.
    render(<TagSelection selectedTags={[A_TAG]} closeOnSelect={false} onTagSelect={jest.fn()} />);
    await openPanel();

    expect(screen.getByText('Filter by Tags')).toBeInTheDocument();
    expect(screen.queryByTestId('tag-filter-clear-all')).not.toBeInTheDocument();
  });

  it('names how many tags it would clear, for a screen reader', async () => {
    render(<Filtering initial={[A_TAG, B_TAG]} />);
    await openPanel();

    expect(screen.getByTestId('tag-filter-clear-all'))
      .toHaveAccessibleName('Clear all 2 selected tags');
  });

  describe('and it can still be dismissed, three ways', () => {
    // A panel that no longer closes on a pick MUST still close somehow, so each route is
    // asserted rather than assumed. Losing all three at once would leave a panel covering the
    // page with no way out.
    it('by the Close control', async () => {
      render(<Filtering initial={[A_TAG]} />);
      await openPanel();

      await userEvent.click(screen.getByTestId('tag-filter-close'));

      await waitFor(() => expect(screen.queryByText('Filter by Tags')).not.toBeInTheDocument());
    });

    it('by the backdrop behind it', async () => {
      const { container } = render(<Filtering initial={[A_TAG]} />);
      await openPanel();

      const backdrop = container.querySelector('.fixed.inset-0');
      expect(backdrop).not.toBeNull();
      // `fireEvent.click`, NOT `userEvent.click`, and the distinction is the whole case.
      // userEvent sends a mousedown first, which the document-level outside-mousedown listener
      // acts on, so the panel is already shut before the click reaches the backdrop: the case
      // then passes with the backdrop's own onClick deleted and is just a second copy of the
      // mousedown case below. A bare click event reaches the handler being asserted and nothing
      // else, and it goes red when that handler is removed.
      fireEvent.click(backdrop as Element);

      await waitFor(() => expect(screen.queryByText('Filter by Tags')).not.toBeInTheDocument());
    });

    it('by a mousedown outside it', async () => {
      render(<Filtering initial={[A_TAG]} />);
      await openPanel();

      // The outside handler listens for mousedown on the document, so that is the event to
      // send. A click on document.body would not reach it.
      await userEvent.pointer({ keys: '[MouseLeft>]', target: document.body });

      await waitFor(() => expect(screen.queryByText('Filter by Tags')).not.toBeInTheDocument());
    });
  });
});
