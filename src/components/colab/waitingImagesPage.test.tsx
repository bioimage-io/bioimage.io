import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { Link } from 'react-router-dom';
import ColabPage from './ColabPage';
import { folderOf, holdFolder, setWaiting } from '../../store/mountedFolder';

/** The mounted folder is shared from every page under /colab, and let go on leaving them. */

const ID = 'bioimage-io/annotation-abc';
const mockPending = jest.fn();
jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  syncPendingImages: (...a: unknown[]) => mockPending(...a),
}));
jest.mock('../../store/hyphaStore', () => {
  const state = { server: {}, user: { id: 'u' }, artifactManager: {}, isConnected: true, isConnecting: false };
  return { useHyphaStore: () => state };
});
jest.mock('../../pages/AnnotatePage', () => ({ __esModule: true, default: () => <p>annotate page</p> }));
// Holds what it was opened for, as the real page holds its list of images.
jest.mock('./DatasetOverview', () => {
  const { useState } = jest.requireActual('react');
  return {
    __esModule: true,
    default: ({ artifactId }: { artifactId: string }) => {
      const [first] = useState(artifactId);
      return <p>state of {first}</p>;
    },
  };
});
jest.mock('./DatasetList', () => ({ __esModule: true, default: () => <p>list of datasets</p> }));

const images = [{ stem: 'a', format: 'png' }];

it('shares while the provider annotates, and ends it on leaving', async () => {
  mockPending.mockResolvedValue({ requested: [], resend: false });
  render(
    <MemoryRouter initialEntries={['/colab/annotation-abc']}>
      <Link to="/colab/annotate?session=x">annotate</Link>
      <Link to="/models">models</Link>
      <Routes>
        <Route path="/colab/*" element={<ColabPage />} />
        <Route path="/models" element={<p>models page</p>} />
      </Routes>
    </MemoryRouter>,
  );
  act(() => {
    holdFolder({ artifactId: ID, name: 'plate', service: {}, images });
    setWaiting(ID, images);
  });
  await waitFor(() => expect(mockPending).toHaveBeenCalledWith(expect.anything(), ID, expect.any(String), ['a']));

  await userEvent.click(screen.getByText('annotate'));
  expect(await screen.findByText('annotate page')).toBeInTheDocument();
  expect(folderOf(ID)).not.toBeNull();
  expect(mockPending).not.toHaveBeenCalledWith(expect.anything(), ID, expect.any(String), []);

  await userEvent.click(screen.getByText('models'));
  await screen.findByText('models page');
  expect(folderOf(ID)).toBeNull();
  await waitFor(() => expect(mockPending).toHaveBeenLastCalledWith(expect.anything(), ID, expect.any(String), []));
});

it('opens every dataset with a page of its own, also straight from another one', async () => {
  render(
    <MemoryRouter initialEntries={['/colab/annotation-abc']}>
      <Link to="/colab/annotation-other">other dataset</Link>
      <Routes>
        <Route path="/colab/*" element={<ColabPage />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByText('state of bioimage-io/annotation-abc')).toBeInTheDocument();
  await userEvent.click(screen.getByText('other dataset'));
  expect(await screen.findByText('state of bioimage-io/annotation-other')).toBeInTheDocument();
});
