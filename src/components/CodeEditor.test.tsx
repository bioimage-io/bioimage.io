import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CodeEditor from './CodeEditor';
import { loadMonaco } from '../utils/loadMonaco';

jest.mock('../utils/loadMonaco', () => ({ loadMonaco: jest.fn() }));
jest.mock('@monaco-editor/react', () => ({
  __esModule: true,
  default: ({ value }: { value?: string }) => <textarea readOnly value={value} />,
}));
const loading = loadMonaco as jest.Mock;

it('says that the editor could not be loaded, and shows the text after another try', async () => {
  loading.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(undefined);
  render(<CodeEditor value="name: a model" />);
  expect(screen.getByText('Loading...')).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
  userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByDisplayValue('name: a model')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});
