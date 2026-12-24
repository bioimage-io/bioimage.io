import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import BioEngineAppManager from './BioEngineAppManager';

/**
 * A new version of an app holds exactly the files the editor uploads, so every
 * file it leaves out is lost from the app. These tests drive the real dialog
 * and look at what reaches the worker's `upload_app`.
 */

jest.mock('@monaco-editor/react', () => ({
  __esModule: true,
  default: ({ value, onChange, options }: any) => (
    <textarea aria-label="editor" value={value} readOnly={options?.readOnly} onChange={e => onChange?.(e.target.value)} />
  ),
}));

// jsdom has no TextDecoder; every browser the site supports does.
beforeAll(() => { global.TextDecoder = global.TextDecoder || require('util').TextDecoder; });

const APP = 'bioimage-io/my-app';
const bytes = (...n: number[]) => Uint8Array.from(n);
const text = (s: string) => Uint8Array.from(Array.from(s).map(c => c.charCodeAt(0)));
const MANIFEST = 'id: bioimage-io/my-app\nname: My App\ntype: ray-serve\nversion: 1.0.0\n';

type Files = Record<string, Uint8Array>;
const FILES: Files = {
  'manifest.yaml': text(MANIFEST),
  'main.py': text('class App: pass\n'),
  'config.toml': text('a = 1\n'),
  LICENSE: text('MIT\n'),
  // "café" in Latin-1: not valid UTF-8, so decoding and encoding it changes it.
  'notes.txt': bytes(0x63, 0x61, 0x66, 0xe9),
  'data/weights.npy': bytes(0x93, 0x4e, 0x55, 0x4d, 0, 255, 128),
  'data/deep/empty.dat': bytes(),
};

/** `fails[path]`: 'network' throws, 'http' answers 503, a number fails that many times only. */
function setup(files: Files = FILES, fails: Record<string, 'network' | 'http' | number> = {}) {
  const upload = jest.fn().mockResolvedValue(APP);
  const left: Record<string, number> = {};
  Object.entries(fails).forEach(([p, f]) => { left[p] = typeof f === 'number' ? f : Infinity; });

  const list_files = jest.fn(async ({ dir_path = '', limit = 1000, offset = 0 }: any) => {
    const prefix = dir_path ? `${dir_path}/` : '';
    const seen = new Map<string, any>();
    Object.keys(files).filter(p => p.startsWith(prefix)).forEach(p => {
      const [head, ...rest] = p.slice(prefix.length).split('/');
      seen.set(head, { name: head, type: rest.length ? 'directory' : 'file' });
    });
    return Array.from(seen.values()).slice(offset, offset + limit);
  });
  const am = { list_files, get_file: jest.fn(async ({ file_path }: any) => `https://files/${file_path}`) };
  global.fetch = jest.fn(async (url: string) => {
    const path = String(url).replace('https://files/', '');
    if (left[path] > 0) {
      left[path] -= 1;
      if (fails[path] === 'http') return { ok: false, status: 503, text: async () => 'busy', arrayBuffer: async () => new ArrayBuffer(0) };
      throw new TypeError('Failed to fetch');
    }
    const body = files[path];
    return {
      ok: true, status: 200,
      text: async () => new TextDecoder().decode(body),
      arrayBuffer: async () => body.slice().buffer,
    };
  }) as any;
  const server = {
    config: { workspace: 'ws-me' },
    generateToken: async () => 't',
    getService: async (id: string) => (id === 'public/artifact-manager' ? am : { check_access: async () => true, upload_app: upload }),
  };
  const ref = React.createRef<any>();
  render(<BioEngineAppManager ref={ref} serviceId="ws-me/w:bioengine-worker" server={server} isLoggedIn />);
  return { upload, ref };
}

async function openEditor(ref: React.RefObject<any>) {
  await act(async () => { await ref.current.openEditDialog({ id: APP, manifest: { name: 'My App' } }); });
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
  await screen.findByText('Edit Mode');
}

/** What the worker stores for each uploaded file. */
const stored = (upload: jest.Mock): Record<string, string> =>
  Object.fromEntries(upload.mock.calls[0][0].files.map((f: any) => [
    f.name,
    Buffer.from(f.content, f.type === 'base64' ? 'base64' : 'utf8').toString('hex'),
  ]));
const expected = (files: Files) =>
  Object.fromEntries(Object.entries(files).map(([p, b]) => [p, Buffer.from(b).toString('hex')]));

const update = () => userEvent.click(screen.getByRole('button', { name: 'Update App' }));
const add = async (name: string) => {
  await userEvent.type(screen.getByPlaceholderText('file.py'), `${name}{Enter}`);
};
const remove = (index: number) => userEvent.click(screen.getAllByTitle('Delete file')[index]);
const copy = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Create Copy' }));
  await userEvent.click(screen.getByRole('button', { name: 'Create Copy' }));
};

describe('Update App', () => {
  it('uploads every file unchanged, whatever its type', async () => {
    const { upload, ref } = setup();
    await openEditor(ref);
    await update();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(stored(upload)).toEqual(expected(FILES));
  });

  it('sends the edit, and leaves out only the file that was deleted', async () => {
    const { upload, ref } = setup();
    await openEditor(ref);
    await userEvent.type(screen.getByLabelText('editor'), '# edited');
    await userEvent.click(screen.getAllByTitle('Delete file')[0]); // sorted by name: config.toml comes first
    await update();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    const { 'config.toml': _deleted, ...rest } = FILES;
    expect(stored(upload)).toEqual(expected({ ...rest, 'manifest.yaml': text(`${MANIFEST}# edited`) }));
  });

  it.each(['network', 'http'] as const)('a file that cannot be read (%s) stops the save and is named', async (how) => {
    const { upload, ref } = setup(FILES, { 'main.py': how });
    await openEditor(ref);
    await update();
    expect(await screen.findByText(/main\.py/, { selector: 'pre' }, { timeout: 4000 })).toHaveTextContent(
      'Nothing was saved. This file could not be read: main.py.',
    );
    expect(upload).not.toHaveBeenCalled();
    expect(screen.getByText('Edit Mode')).toBeInTheDocument();
  });

  it('a short interruption is retried', async () => {
    const { upload, ref } = setup(FILES, { 'main.py': 2 });
    await openEditor(ref);
    await update();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1), { timeout: 4000 });
    expect(stored(upload)).toEqual(expected(FILES));
  });

  it('never saves an error text as the manifest', async () => {
    const { upload, ref } = setup(FILES, { 'manifest.yaml': 'http' });
    await openEditor(ref);
    expect(screen.getByLabelText('editor')).toHaveAttribute('readonly');
    await update();
    expect(await screen.findByText(/This file could not be read: manifest\.yaml/, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(upload).not.toHaveBeenCalled();
  });

  it('includes the files after the first 1000 of a folder', async () => {
    const many: Files = { 'manifest.yaml': text(MANIFEST) };
    for (let i = 0; i < 1005; i += 1) many[`data/${i}.txt`] = text(`${i}`);
    const { upload, ref } = setup(many);
    await openEditor(ref);
    await update();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1), { timeout: 4000 });
    expect(Object.keys(stored(upload))).toHaveLength(1006);
  });
});

describe('Adding a file', () => {
  it('a new file is saved next to all the others', async () => {
    const { upload, ref } = setup();
    await openEditor(ref);
    await add('new.py');
    await userEvent.type(screen.getByLabelText('editor'), 'x = 1');
    await update();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(stored(upload)).toEqual(expected({ ...FILES, 'new.py': text('x = 1') }));
  });

  it('a file that was deleted and added again is saved with its new content', async () => {
    const { upload, ref } = setup();
    await openEditor(ref);
    await remove(0); // config.toml
    await add('config.toml');
    await userEvent.type(screen.getByLabelText('editor'), 'b = 2');
    await update();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(stored(upload)).toEqual(expected({ ...FILES, 'config.toml': text('b = 2') }));
  });

  it('discarding a file that was added again leaves the original deleted, and restorable', async () => {
    const { upload, ref } = setup();
    await openEditor(ref);
    await remove(0);
    await add('config.toml');
    await userEvent.click(screen.getByTitle('Discard new entry'));
    await userEvent.click(screen.getByTitle('Restore file'));
    await update();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(stored(upload)).toEqual(expected(FILES));
  });

  it('a name in the list is refused, and the existing file stays', async () => {
    const { upload, ref } = setup();
    await openEditor(ref);
    await add('main.py');
    expect(screen.getByText(/main\.py already exists\. Open it in the list/)).toBeInTheDocument();
    await update();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(stored(upload)).toEqual(expected(FILES));
  });

  it('a name inside a folder that was not opened stops the save', async () => {
    const { upload, ref } = setup();
    await openEditor(ref);
    await add('data/weights.npy');
    await update();
    expect(await screen.findByText(/Nothing was saved/)).toHaveTextContent('already in the app: data/weights.npy.');
    expect(upload).not.toHaveBeenCalled();
  });

  it.each(['Discard new entry', 'Discard Changes'])('after that, "%s" shows the existing file, which can be deleted', async (how) => {
    const { upload, ref } = setup();
    await openEditor(ref);
    await add('data/weights.npy');
    await update();
    await screen.findByText(/Nothing was saved/);
    await userEvent.click(screen.getByText('data/'));
    if (how === 'Discard Changes') {
      await userEvent.click(screen.getByRole('button', { name: how }));
      await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
      await screen.findByText('Edit Mode');
    } else {
      await userEvent.click(await screen.findByTitle(how));
    }
    expect(await screen.findByText('weights.npy')).toBeInTheDocument();
    await remove(0);
    await update();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    const { 'data/weights.npy': _deleted, ...rest } = FILES;
    expect(stored(upload)).toEqual(expected(rest));
  });

  it('a file added again after its deletion is not blanked by adding it once more', async () => {
    const { upload, ref } = setup();
    await openEditor(ref);
    await remove(0);
    await add('config.toml');
    await userEvent.type(screen.getByLabelText('editor'), 'b = 2');
    await add('config.toml');
    expect(screen.getByText(/config\.toml already exists/)).toBeInTheDocument();
    await update();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(stored(upload)).toEqual(expected({ ...FILES, 'config.toml': text('b = 2') }));
  });

  it('a new folder is saved with its placeholder', async () => {
    const { upload, ref } = setup();
    await openEditor(ref);
    await userEvent.click(screen.getByRole('button', { name: 'Folder' }));
    await userEvent.type(screen.getByPlaceholderText('folder-name'), 'extra{Enter}');
    await update();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(stored(upload)).toEqual(expected({ ...FILES, 'extra/.gitkeep': bytes() }));
  });
});

describe('Create Copy', () => {
  it('does not show the message of a failed save', async () => {
    const { ref } = setup(FILES, { 'main.py': 'http' });
    await openEditor(ref);
    await update();
    await screen.findByText(/Nothing was saved/, {}, { timeout: 4000 });
    await userEvent.click(screen.getByRole('button', { name: 'Create Copy' }));
    expect(screen.queryByText(/Nothing was saved/)).not.toBeInTheDocument();
  });

  it('copies every file, and only the id in the manifest changes', async () => {
    const { upload, ref } = setup();
    await openEditor(ref);
    await copy();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    const { 'manifest.yaml': manifest, ...rest } = stored(upload);
    const { 'manifest.yaml': _m, ...others } = FILES;
    expect(rest).toEqual(expected(others));
    expect(Buffer.from(manifest, 'hex').toString()).toContain('id: my-app\n');
  });

  it('a file that cannot be read stops the copy and is named', async () => {
    const { upload, ref } = setup(FILES, { 'data/weights.npy': 'http' });
    await openEditor(ref);
    await copy();
    expect(await screen.findByText(/weights\.npy/, {}, { timeout: 4000 })).toHaveTextContent(
      'No copy was made. This file could not be read: data/weights.npy.',
    );
    expect(upload).not.toHaveBeenCalled();
  });
});
