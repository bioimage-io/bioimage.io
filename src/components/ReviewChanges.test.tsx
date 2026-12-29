import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewChanges from './ReviewChanges';
import { publishDecision } from '../utils/publishDecision';
import { compareFiles } from '../utils/compareFiles';
import { ReviewFile } from '../utils/publishReview';

const row = (path: string, more: Partial<ReviewFile> = {}): ReviewFile => ({
  path, status: 'changed', isText: true, sizeBefore: 10, sizeAfter: 12, after: 'one\n2\nthree\n', ...more,
});
/** Compared before it opens, as the page does. */
const show = async (files: ReviewFile[], more: Partial<React.ComponentProps<typeof ReviewChanges>> = {}) => {
  const loadBefore = more.loadBefore ?? jest.fn(async () => 'one\ntwo\nthree\n');
  const props = {
    files, compared: await compareFiles(files, loadBefore, () => {}), decision: publishDecision({ publishedVersion: '1', draftVersion: '1', weightChanged: false }), target: 'Into version 1.',
    onCancel: jest.fn(), onGoToVersion: jest.fn(), onConfirm: jest.fn(), ...more, loadBefore,
  };
  render(<ReviewChanges {...props} />);
  return props;
};
const fileRow = (path: string) => within(document.querySelector(`[data-path="${path}"]`) as HTMLElement);

it('counts files and lines, and shows the lines of a file when it is opened', async () => {
  await show([row('a.txt'), row('b.png', { isText: false, after: null, sizeBefore: 1500, sizeAfter: 2_000_000 })]);
  // All of it is there in the first picture.
  expect(screen.getByTestId('review-summary')).toHaveTextContent('2 files changed, 1 line added, 1 removed');
  expect(document.querySelector('[data-line]')).toBeNull();
  await userEvent.click(fileRow('a.txt').getByRole('button'));
  expect(document.querySelector('[data-line="removed"]')).toHaveTextContent('two');
  expect(document.querySelector('[data-line="added"]')).toHaveTextContent('2');
  expect(fileRow('b.png').getByRole('button')).toHaveTextContent(/1\.5 KB.*2\.0 MB/);
});

it('says when a text cannot be loaded, goes on with the others, and can still publish', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const { onConfirm } = await show([row('a.txt'), row('b.txt')], {
    loadBefore: jest.fn(async (path) => { if (path === 'a.txt') throw new Error('gone'); return 'one\n'; }),
  });
  expect(fileRow('b.txt').getByText('+2')).toBeInTheDocument();
  expect(fileRow('a.txt').getByRole('button')).toHaveTextContent('The lines could not be compared');
  await userEvent.click(fileRow('a.txt').getByRole('button'));
  expect(fileRow('a.txt').getByText(/could not be loaded/)).toBeInTheDocument();
  expect(screen.getByTestId('review-uncounted')).toHaveTextContent('The lines of 1 file are not counted.');
  await userEvent.click(fileRow('a.txt').getByRole('button', { name: 'Try again' }));
  await userEvent.click(screen.getByTestId('publish-version-confirm'));
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

it('fetches a large text only when somebody asks for its lines', async () => {
  const { loadBefore } = await show([row('big.txt', { sizeAfter: 900 * 1024 })]);
  expect(fileRow('big.txt').getByRole('button')).toHaveTextContent('Large file, the lines are not compared yet');
  await userEvent.click(fileRow('big.txt').getByRole('button'));
  expect(loadBefore).not.toHaveBeenCalled();
  expect(fileRow('big.txt').getByText(/larger than 500 KB/)).toBeInTheDocument();
  expect(screen.getByTestId('review-summary')).toHaveTextContent('1 file changed. The lines of 1 file are not counted.');
  await userEvent.click(fileRow('big.txt').getByRole('button', { name: 'Show changes' }));
  await waitFor(() => expect(fileRow('big.txt').getByText('+1')).toBeInTheDocument());
  expect(screen.queryByTestId('review-uncounted')).toBeNull();
});

it('fetches nothing for a new file', async () => {
  const { loadBefore } = await show([row('new.txt', { status: 'added', sizeBefore: null })]);
  await waitFor(() => expect(fileRow('new.txt').getByText('+3')).toBeInTheDocument());
  expect(loadBefore).not.toHaveBeenCalled();
});

it('shows the same review for new weights with the old version, with Publish off and the way to the field', async () => {
  const { onGoToVersion, onConfirm } = await show([row('w.onnx', { isText: false }), row('a.txt')], { decision: publishDecision({ publishedVersion: '1.0.0', draftVersion: '1.0.0', weightChanged: true }) });
  expect(screen.getByTestId('review-summary')).toHaveTextContent('2 files changed, 1 line added, 1 removed');
  const publish = screen.getByTestId('publish-version-confirm');
  expect(publish).toBeDisabled();
  expect(publish).toHaveAccessibleDescription(/weights have changed.*for example 2\.0\.0\./);
  expect(screen.getByRole('alert')).toHaveTextContent(/weights have changed/);
  expect(screen.queryByText('This cannot be undone from this page.')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Go to the version field' }));
  expect(onGoToVersion).toHaveBeenCalledTimes(1);
  expect(onConfirm).not.toHaveBeenCalled();
});

it('lists the files that stay the same at the end of a new version, with nothing to open', async () => {
  await show([row('a.txt'), row('keep.txt', { status: 'unchanged', after: null, sizeAfter: 10 })], {
    decision: publishDecision({ publishedVersion: '1.0.0', draftVersion: '2.0.0', weightChanged: true }),
  });
  expect(screen.getByTestId('review-summary')).toHaveTextContent('1 file changed, 1 line added, 1 removed, 1 unchanged');
  expect(screen.getByTestId('publish-version-body')).toHaveTextContent('Version 2.0.0 is published as a new version. Version 1.0.0 stays as it is.');
  const rows = within(screen.getByTestId('publish-changes-list')).getAllByRole('listitem');
  expect(rows.map((one) => one.getAttribute('data-path'))).toEqual(['a.txt', 'keep.txt']);
  expect(rows[1]).toHaveTextContent('Unchanged');
  expect(within(rows[1]).queryByRole('button')).toBeNull();
});

it('closes with Escape', async () => {
  const { onCancel } = await show([row('a.txt')]);
  await userEvent.keyboard('{Escape}');
  expect(onCancel).toHaveBeenCalled();
});
