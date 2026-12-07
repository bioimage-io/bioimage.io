/**
 * What the loss chart actually renders.
 *
 * The geometry is asserted in `utils/lossChartGeometry.test.ts`. This file
 * asserts the part that only exists once it is DRAWN: that validation is
 * circles and not a path, that a run without a curve says so in words instead
 * of showing an empty box, and that the values table reports a gap as a gap.
 */

import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LossChart from './LossChart';
import { lossSeriesOf } from '../../utils/trainingRuns';

const SERIES = lossSeriesOf({
  n_epochs: 11,
  train_losses: [4.8, 4.4, 4.0, 3.6, 3.2, 2.8, 2.6, 2.4, 2.2, 2.1, 2.0],
  test_losses: [5.5, null, null, null, null, 3.2, null, null, null, null, 2.4],
});

describe('LossChart', () => {
  it('draws the training series as a single path', () => {
    const { container } = render(<LossChart series={SERIES} />);
    const paths = container.querySelectorAll('path');
    expect(paths).toHaveLength(1);
    expect((paths[0].getAttribute('d') || '').match(/[ML]/g)).toHaveLength(11);
  });

  it('draws validation as ONE CIRCLE PER MEASUREMENT and no second path', () => {
    const { container } = render(<LossChart series={SERIES} />);
    // Three validation measurements, three circles, and still only the one
    // training path. A second path would mean the gaps had been joined, which
    // would draw eight values nobody measured.
    expect(container.querySelectorAll('circle')).toHaveLength(3);
    expect(container.querySelectorAll('path')).toHaveLength(1);
  });

  it('says in words that the validation points are not joined', () => {
    render(<LossChart series={SERIES} />);
    expect(screen.getByText(/validation ran on 3 of 11 epochs/i)).toBeInTheDocument();
    expect(screen.getByText(/gaps are epochs where it was not measured/i)).toBeInTheDocument();
  });

  it('carries identity in the LEGEND, not only in colour', () => {
    // The orange sits at 2.88:1 on white, below the 3:1 bar, so the labels are
    // the relief rather than a nicety.
    render(<LossChart series={SERIES} />);
    // The legend NAMES the series rather than repeating the panel title. The
    // heading is "Loss", since the chart draws both of them, and these two
    // are what tells them apart.
    expect(screen.getByText('Training')).toBeInTheDocument();
    expect(screen.getByText('Validation')).toBeInTheDocument();
  });

  it('describes itself for a reader who cannot see it', () => {
    render(<LossChart series={SERIES} />);
    const img = screen.getByRole('img');
    const label = img.getAttribute('aria-label') || '';
    expect(label).toMatch(/11 training point\(s\) over 11 epoch\(s\)/);
    expect(label).toMatch(/from 4\.80 to 2\.00/);
    expect(label).toMatch(/3 validation measurement\(s\)/);
  });

  it('offers the numbers, and reports a gap as not measured', async () => {
    render(<LossChart series={SERIES} />);
    await userEvent.click(screen.getByRole('button', { name: /show values/i }));
    const table = screen.getByRole('table');
    expect(table).toBeInTheDocument();
    // Epoch 6 has a training loss and no validation. The cell must not borrow
    // epoch 5's number and must not read 0.
    expect(screen.getAllByText('not measured').length).toBe(8);
    expect(screen.getByText('2.60')).toBeInTheDocument();
  });

  it('explains a run with NO curve instead of drawing an empty chart', () => {
    // A micro-SAM run reports no loss arrays at all. That is a property of the
    // backend, so an empty plot would read as a broken run.
    const { container } = render(<LossChart series={lossSeriesOf({ n_epochs: 2 })} />);
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.getByText(/reported no loss values/i)).toBeInTheDocument();
    expect(screen.getByText(/not a run that went wrong/i)).toBeInTheDocument();
  });

  it('draws a single-epoch run as a visible point rather than a zero-length line', () => {
    const { container } = render(
      <LossChart series={lossSeriesOf({ n_epochs: 1, train_losses: [3.3] })} />,
    );
    // A one-point path renders nothing at all, which is why the marker exists.
    expect(container.querySelectorAll('circle')).toHaveLength(1);
  });
});
