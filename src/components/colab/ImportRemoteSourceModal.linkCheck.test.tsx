/**
 * The address is checked as soon as it is pasted: the browser reads the
 * group's metadata, names a wrong paste on the spot, and asks the broker only
 * when there is something worth asking about.
 */

import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ImportRemoteSourceModal from './ImportRemoteSourceModal';

jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  probeNgffSource: jest.fn(),
  importNgffImage: jest.fn(),
}));
jest.mock('./imageSource', () => ({
  ...jest.requireActual('./imageSource'),
  openImageSource: jest.fn().mockRejectedValue(new Error('no preview in jsdom')),
}));

const { probeNgffSource } = jest.requireMock('./brokerApi');

const PROBE = {
  store_root: 'https://bkt.s3.amazonaws.com/a/img.zarr/',
  multiscale_path: null,
  width: 2048,
  height: 1024,
  dtype: '|u1',
  channels: null,
  levels: 3,
  content_hint: null,
  stem: 'img',
  max_materialise_bytes: 67108864,
  axes: ['z', 'y', 'x'],
  axis_roles: { y: 1, x: 2, c: null },
  level0_shape: [40, 1024, 2048],
};

type Answer = number | { json: any } | 'throw';
let answers: Record<string, Answer> = {};
const realFetch = global.fetch;

beforeEach(() => {
  jest.clearAllMocks();
  answers = {};
  probeNgffSource.mockResolvedValue(PROBE);
  global.fetch = jest.fn(async (url: string) => {
    const a = answers[url] ?? 404;
    if (a === 'throw') throw new TypeError('Failed to fetch');
    if (typeof a === 'number') return { ok: a < 300, status: a, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => a.json };
  }) as unknown as typeof fetch;
});
afterAll(() => {
  global.fetch = realFetch;
});

const paste = (value: string) => {
  render(
    <ImportRemoteSourceModal server={{}} artifactId="bioimage-io/annotation-abc" onClose={jest.fn()} onImported={jest.fn()} />,
  );
  fireEvent.change(screen.getByLabelText(/store url/i), { target: { value } });
};

describe('ImportRemoteSourceModal, checked on paste', () => {
  it('reads an s3:// link over https, then opens step two with its axes and shape', async () => {
    answers['https://bkt.s3.amazonaws.com/a/img.zarr/.zattrs'] = { json: { multiscales: [{}] } };
    paste('s3://bkt/a/img.zarr');
    expect(screen.getByTestId('ngff-translated')).toHaveTextContent('https://bkt.s3.amazonaws.com/a/img.zarr/');
    await waitFor(() => expect(probeNgffSource).toHaveBeenCalledWith({}, 'https://bkt.s3.amazonaws.com/a/img.zarr/', undefined));
    await waitFor(() => expect(screen.getByTestId('ngff-axes')).toHaveTextContent('z 40 · y 1024 · x 2048'));
  });

  it('names an array paste without asking the broker, and offers the folder above', async () => {
    answers['https://h/img.zarr/s0/.zarray'] = { json: {} };
    paste('https://h/img.zarr/s0');
    const line = await screen.findByTestId('ngff-link-check');
    expect(line).toHaveAttribute('data-cause', 'array_not_group');
    expect(probeNgffSource).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /use the folder above/i }));
    expect(screen.getByLabelText(/store url/i)).toHaveValue('https://h/img.zarr/');
  });

  it('leaves a detail-less failure to the broker, and shows its words', async () => {
    answers['https://h/img.zarr/.zattrs'] = 'throw';
    probeNgffSource.mockRejectedValue(new Error('The store does not allow cross-origin reads from this site.'));
    paste('https://h/img.zarr/');
    expect(await screen.findByText(/does not allow cross-origin reads/)).toBeInTheDocument();
    expect(screen.queryByTestId('ngff-link-check')).toBeNull();
  });

  // Review finding A: an edit to an address the browser then refuses starts
  // no probe of its own, so only the edit itself can retire the old one.
  it('drops a probe of an address since edited, even when the new one gets no probe', async () => {
    answers['https://h/a.zarr/.zattrs'] = { json: { multiscales: [{}] } };
    let answerA: (v: unknown) => void = () => {};
    probeNgffSource.mockReturnValue(new Promise((r) => { answerA = r; }));
    paste('https://h/a.zarr/');
    await waitFor(() => expect(probeNgffSource).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText(/store url/i), { target: { value: 'https://h/b.zarr/' } });
    expect(await screen.findByTestId('ngff-link-check')).toHaveAttribute('data-cause', 'not_found');
    await act(async () => {
      answerA(PROBE);
    });
    expect(probeNgffSource).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('ngff-axes')).toBeNull();
  });

  // Review finding B: a 503 is not a wrong path. The broker is asked.
  it('asks the broker about a server error rather than calling it a 404', async () => {
    answers['https://h/img.zarr/.zattrs'] = 503;
    answers['https://h/img.zarr/zarr.json'] = 503;
    paste('https://h/img.zarr/');
    await waitFor(() => expect(probeNgffSource).toHaveBeenCalledWith({}, 'https://h/img.zarr/', undefined));
    expect(screen.queryByText(/\(404\)/)).toBeNull();
  });

  it('maps a service that is down to a sentence', async () => {
    answers['https://h/img.zarr/.zattrs'] = { json: { multiscales: [{}] } };
    probeNgffSource.mockRejectedValue(new Error("Traceback (most recent call last):\nKeyError: 'Service not found'"));
    paste('https://h/img.zarr/');
    expect(await screen.findByText(/not running right now/)).toBeInTheDocument();
  });
});
