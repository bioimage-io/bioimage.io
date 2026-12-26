import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import ExportModelDialog, { authorNameFrom } from './ExportModelDialog';

/** What the form claims about the model, and what it would publish about its user. */
jest.mock('../../utils/trainingServicePin', () => ({ resolvePinnedTrainingService: jest.fn() }));

const mount = (user: any, modelType = 'cpsam') =>
  render(
    <MemoryRouter>
      <ExportModelDialog
        open
        onClose={() => {}}
        server={{}}
        artifactManager={{}}
        user={user}
        datasetArtifactId="bioimage-io/annotation-abc"
        annotationLabel="cells"
        session={{ session_id: 's1', model_type: modelType }}
        onExported={() => {}}
      />
    </MemoryRouter>,
  );
const author = () => screen.getByPlaceholderText('Author name');
const publish = () => screen.getByRole('button', { name: /^publish$/i });
const download = () => screen.getByRole('button', { name: /^download package$/i });

it('never fills an e-mail address in as the author, and needs a name to publish but not to download', async () => {
  mount({ id: 'github|1', email: 'someone@example.org' });
  expect(author()).toHaveValue('');
  expect(document.body.innerHTML).not.toContain('someone@example.org');
  expect(publish()).toBeDisabled();
  expect(download()).toBeEnabled();
  expect(screen.getByTestId('author-needed')).toHaveTextContent('You can download without an author. To publish, name one now or after the build.');
  await userEvent.type(author(), 'Ada Lovelace');
  expect(publish()).toBeEnabled();
  expect(screen.queryByTestId('author-needed')).toBeNull();
});

it('starts from the display name when the account has one', () => {
  mount({ id: 'github|1', email: 'someone@example.org', name: 'Ada Lovelace' });
  expect(author()).toHaveValue('Ada Lovelace');
  expect(publish()).toBeEnabled();
});

it('does not take an address stored as the display name either', () => {
  expect(authorNameFrom({ name: 'someone@example.org' })).toBe('');
  expect(authorNameFrom({ name: '  Ada ' })).toBe('Ada');
  expect(authorNameFrom(null)).toBe('');
});

it('describes the AIS maps for a micro-SAM run only', () => {
  const { unmount } = mount({ name: 'Ada' }, 'cpsam');
  expect(screen.queryByTestId('ais-note')).toBeNull();
  unmount();
  mount({ name: 'Ada' }, 'vit_b_lm');
  expect(screen.getByTestId('ais-note')).toBeInTheDocument();
});
