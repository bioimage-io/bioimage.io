import React from 'react';
import { render, screen } from '@testing-library/react';
import LabelManager from './LabelManager';
import { DatasetLabelRef, LabelTotals } from './datasetApi';
import type { LabelExample } from './brokerApi';

/**
 * The sidebar half of the one-definition change, asserted by RENDERING.
 *
 * The unit suite beside this pins what the sentence says. What it cannot pin
 * is that the sidebar stopped printing the OTHER number, and that is the half
 * that matters: the defect was two figures shown together, so removing one is
 * the fix and a test that only checks the new text would pass with both still
 * on screen.
 */

jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  createLabel: jest.fn(),
}));

const LABELS: DatasetLabelRef[] = [{ name: 'cells', description: 'every cell body' } as DatasetLabelRef];

const totals = (over: Partial<LabelTotals>): Record<string, LabelTotals> => ({
  cells: { totalAnnotations: 0, annotatedStems: new Set(), perStemCounts: {}, ...over } as LabelTotals,
});

const mount = (
  labelTotals: Record<string, LabelTotals>,
  totalImages = 15,
  examples: Record<string, LabelExample[]> = {},
) =>
  render(
    <LabelManager
      server={{}}
      artifactId="bioimage-io/annotation-abc"
      role="owner"
      labels={LABELS}
      labelTotals={labelTotals}
      totalImages={totalImages}
      selectedLabel="cells"
      shownLabels={['cells']}
      onToggleShown={jest.fn()}
      colours={{ cells: '#e69f00' }}
      onLabelsChanged={jest.fn()}
      onDeleteLabel={jest.fn()}
      examples={examples}
    />,
  );

describe('the labels sidebar states progress once', () => {
  it('names the count, the denominator and the unit', () => {
    mount(totals({ totalAnnotations: 3, annotatedStems: new Set(['a', 'b', 'c']) }));
    expect(screen.getByText('3 of 15 images annotated')).toBeInTheDocument();
  });

  it('no longer prints the annotation-FILE count beside a percentage', () => {
    // Six files over three images. The old row read "6 · 20%": the 6 counted
    // files and the 20% counted images, with no unit on either.
    //
    // Anchored on the row being rendered, so this cannot pass against an
    // empty document.
    mount(totals({ totalAnnotations: 6, annotatedStems: new Set(['a', 'b', 'c']) }));
    expect(screen.getByText('cells')).toBeInTheDocument();
    expect(screen.getByText('3 of 15 images annotated')).toBeInTheDocument();
    expect(screen.queryByText(/6\s*·/)).toBeNull();
    expect(screen.queryByText(/·\s*\d+%/)).toBeNull();
    expect(document.body.textContent).not.toContain('·');
  });

  it('says nothing about progress while the totals have not arrived', () => {
    // The control: the same mount WITH totals does render the block, so this
    // is the absent-totals case and not "the block never renders".
    const { unmount } = mount({});
    expect(screen.getByText('cells')).toBeInTheDocument();
    expect(screen.queryByTestId('label-progress-cells')).toBeNull();
    unmount();

    mount(totals({ annotatedStems: new Set(['a']) }));
    expect(screen.getByTestId('label-progress-cells')).toBeInTheDocument();
  });

  it('says 0 of n rather than going quiet when nothing is annotated yet', () => {
    mount(totals({ annotatedStems: new Set() }));
    expect(screen.getByText('0 of 15 images annotated')).toBeInTheDocument();
  });

  it('draws the bar from the same figure as the sentence', () => {
    // Not a second derivation: 3 of 15 is 20%, so the fill is scaled to 0.2.
    mount(totals({ totalAnnotations: 9, annotatedStems: new Set(['a', 'b', 'c']) }));
    const block = screen.getByTestId('label-progress-cells');
    const fill = block.querySelector('[style*="scaleX"]') as HTMLElement | null;
    expect(fill).not.toBeNull();
    expect(fill!.style.transform).toBe('scaleX(0.2)');
  });

  it('leaves example images out of the progress and says so', () => {
    mount(totals({ annotatedStems: new Set(['a', 'b', 'c']) }), 15, {
      cells: [{ stem: 'a', timestamp: '20261208-101010', user_folder: 'user-x' }],
    });
    const row = screen.getByTestId('label-progress-cells');
    expect(row).toHaveTextContent('2 of 14 images annotated');
    expect(screen.getByTestId('label-examples-cells')).toHaveTextContent('1 example image, not counted');
  });

  it('counts example IMAGES: two marked saves of one image are one image, and one fewer in the total', () => {
    mount(totals({ annotatedStems: new Set(['a', 'b', 'c']) }), 15, {
      cells: [
        { stem: 'a', timestamp: '20261208-101010', user_folder: 'user-x' },
        { stem: 'a', timestamp: '20261208-111111', user_folder: 'user-y' },
      ],
    });
    expect(screen.getByTestId('label-progress-cells')).toHaveTextContent('2 of 14 images annotated');
    expect(screen.getByTestId('label-examples-cells')).toHaveTextContent('1 example image, not counted');
  });

  it('says nothing about examples when there are none (control)', () => {
    mount(totals({ annotatedStems: new Set(['a', 'b', 'c']) }), 15);
    expect(screen.getByTestId('label-progress-cells')).toHaveTextContent('3 of 15 images annotated');
    expect(screen.queryByTestId('label-examples-cells')).toBeNull();
  });
});

