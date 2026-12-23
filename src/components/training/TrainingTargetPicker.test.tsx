import React from 'react';
import { render, screen } from '@testing-library/react';
import TrainingTargetPicker from './TrainingTargetPicker';
import { TRAINING_SITES } from './trainingAllowList';

/** The three things the picker may say about sites, which must not be mixed up. */
const denbi = TRAINING_SITES.find((s) => s.id === 'denbi')!;
const worker = { serviceId: 'bioimage-io/bioengine-worker-denbi-x-1:model-finetune', site: denbi, status: 'RUNNING' };
const mount = (props: object) =>
  render(
    <TrainingTargetPicker
      trainers={[]}
      selectedTrainerId={null}
      onSelectTrainer={() => {}}
      trainersLoading={false}
      workers={[]}
      workersLoading={false}
      workersError={null}
      {...props}
    />,
  );

it('says when the service only has trainers this page cannot name, and not that it has none', () => {
  mount({ unknownTrainersOnly: true });
  expect(screen.getByText('This service has no trainer that this page can start. Pick another service under Advanced.')).toBeInTheDocument();
  expect(screen.queryByText(/did not report any training method/)).toBeNull();
});

it('says no site accepts runs only when that is known', () => {
  mount({});
  expect(screen.getByText(/No site is accepting training runs/)).toBeInTheDocument();
});

it('says it could not read the sites when some worker did not answer', () => {
  mount({ workersError: '1 of 2 compute workers did not answer.' });
  expect(screen.getByText(/Could not read which sites accept training runs/)).toHaveTextContent('1 of 2 compute workers');
  expect(screen.queryByText(/No site is accepting/)).toBeNull();
});

it('offers the site it found and says another may be missing', () => {
  mount({ workers: [worker], workersIncomplete: true });
  expect(screen.getByRole('button', { name: denbi.name })).toBeInTheDocument();
  expect(screen.getByTestId('sites-incomplete')).toHaveTextContent('Not every site could be checked');
});

it('says nothing of the sort when every worker answered', () => {
  mount({ workers: [worker] });
  expect(screen.queryByTestId('sites-incomplete')).toBeNull();
});
