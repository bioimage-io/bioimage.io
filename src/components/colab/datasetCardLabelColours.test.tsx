import React from 'react';
import { render, screen } from '@testing-library/react';
import DatasetCard from './DatasetCard';
import { LABEL_COLOUR_PALETTE } from './labelColours';

const mount = (labels: string[], labelOrderKnown?: boolean) =>
  render(
    <DatasetCard
      name="Demo"
      description=""
      labels={labels.map((name) => ({ name }))}
      labelOrderKnown={labelOrderKnown}
      onOpen={jest.fn()}
    />,
  );

describe('label chips on a dataset card', () => {
  it('use the colour each label has on the dataset page, from the stored order', () => {
    mount(['cells', 'background', 'nuclei']);
    expect(screen.getByTestId('dataset-label-chip-cells')).toHaveAttribute('data-colour', LABEL_COLOUR_PALETTE[0]);
    expect(screen.getByTestId('dataset-label-chip-background')).toHaveAttribute('data-colour', LABEL_COLOUR_PALETTE[1]);
    expect(screen.getByTestId('dataset-label-chip-nuclei')).toHaveAttribute('data-colour', LABEL_COLOUR_PALETTE[2]);
  });

  it('are grey while only the files, not the stored order, are known', () => {
    mount(['background', 'cells'], false);
    expect(screen.getByTestId('dataset-label-chip-cells')).toHaveAttribute('data-colour', '');
  });
});
