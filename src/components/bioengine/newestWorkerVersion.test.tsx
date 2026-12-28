import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { parseWorkerVersion, useNewestWorkerVersion, WORKER_VERSION_URL } from './newestWorkerVersion';

const Shown = () => <p data-testid="v">{useNewestWorkerVersion('0.16.207')}</p>;
const show = async (reply: () => Promise<unknown>) => {
  const fetchMock = jest.fn(reply);
  (global as any).fetch = fetchMock;
  await act(async () => { render(<Shown />); });
  expect(fetchMock.mock.calls[0]).toEqual([WORKER_VERSION_URL, expect.anything()]);
  return screen.getByTestId('v').textContent;
};
const file = (version: string) => async () => ({ ok: true, text: async () => `[project]\nname = "bioengine"\nversion = "${version}"\n` });

const realFetch = global.fetch;
afterEach(() => { (global as any).fetch = realFetch; });

it('shows a newer release, also when only the string order says otherwise', async () => {
  expect(await show(file('0.16.1000'))).toBe('0.16.1000');
});

it.each([
  ['an older release', file('0.16.99')],
  ['a development version', file('0.16.208-dev1')],
  ['something that is not a version', file('$(reboot)')],
  ['a page of an error', async () => ({ ok: false, text: async () => 'version = "9.9.9"' })],
  ['no network', async () => { throw new TypeError('Failed to fetch'); }],
])('keeps the built-in version for %s', async (_name, reply) => {
  expect(await show(reply)).toBe('0.16.207');
});

it('reads the version line only, not that of a dependency', () => {
  expect(parseWorkerVersion('dependencies = ["x"]\ntarget-version = "3.11.1"\n')).toBeNull();
});
