import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { filesFromDrop, isFileDrag, useFileDrop } from './fileDrop';

const file = (name: string) => new File(['x'], name);

const fileEntry = (name: string) => ({
  isFile: true,
  isDirectory: false,
  name,
  file: (ok: (f: File) => void) => ok(file(name)),
});

/** A folder whose reader answers in batches of `batch`, then an empty one. */
const dirEntry = (name: string, children: any[], batch = 2) => ({
  isFile: false,
  isDirectory: true,
  name,
  createReader: () => {
    let at = 0;
    return {
      readEntries: (ok: (es: any[]) => void) => {
        const next = children.slice(at, at + batch);
        at += batch;
        ok(next);
      },
    };
  },
});

const dropOf = (entries: any[] | null, files: File[] = []) =>
  ({
    types: ['Files'],
    files,
    items: (entries ?? files).map((e) => ({ kind: 'file', webkitGetAsEntry: entries ? () => e : undefined })),
  }) as unknown as DataTransfer;

describe('isFileDrag', () => {
  it('is true only for a drag that carries files', () => {
    expect(isFileDrag({ types: ['Files'] } as any)).toBe(true);
    expect(isFileDrag({ types: ['text/plain'] } as any)).toBe(false);
    expect(isFileDrag(null)).toBe(false);
  });
});

describe('filesFromDrop', () => {
  it('walks a folder, past the first batch, into subfolders, skipping hidden files', async () => {
    const tree = dirEntry('imgs', [
      fileEntry('a.png'),
      fileEntry('.DS_Store'),
      fileEntry('b.tif'),
      dirEntry('sub', [fileEntry('c.jpg')]),
      fileEntry('d.png'),
    ]);
    const names = (await filesFromDrop(dropOf([tree, fileEntry('e.png')]))).map((f) => f.name);
    expect(names).toEqual(['a.png', 'b.tif', 'c.jpg', 'd.png', 'e.png']);
  });

  it('falls back to the plain file list without the entry API', async () => {
    const names = (await filesFromDrop(dropOf(null, [file('a.png'), file('.hidden')]))).map((f) => f.name);
    expect(names).toEqual(['a.png']);
  });
});

function Probe({ enabled, onFiles, blocked }: { enabled: boolean; onFiles: (f: File[]) => void; blocked?: boolean }) {
  const dragging = useFileDrop(enabled, onFiles, blocked);
  return <p data-testid="state">{dragging ? 'dragging' : 'idle'}</p>;
}

const fire = (type: string, dt: any) => {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: dt });
  act(() => {
    window.dispatchEvent(e);
  });
  return e;
};

describe('useFileDrop', () => {
  it('shows while files are over the window, through child crossings, and hands over the drop', async () => {
    const onFiles = jest.fn();
    render(<Probe enabled onFiles={onFiles} />);
    const dt = dropOf([fileEntry('a.png')]);
    fire('dragenter', dt);
    fire('dragenter', dt); // into a child
    fire('dragleave', dt); // out of the child
    expect(screen.getByTestId('state')).toHaveTextContent('dragging');
    const over = fire('dragover', dt);
    expect(over.defaultPrevented).toBe(true);
    const drop = fire('drop', dt);
    expect(drop.defaultPrevented).toBe(true);
    expect(screen.getByTestId('state')).toHaveTextContent('idle');
    await waitFor(() => expect(onFiles).toHaveBeenCalledTimes(1));
    expect(onFiles.mock.calls[0][0].map((f: File) => f.name)).toEqual(['a.png']);
  });

  // Disabled (before the dataset has loaded, or for someone who may not add
  // images) the drop is still swallowed: one nobody prevents makes the
  // browser open the file in place of the page.
  it('ignores a drag of text, and swallows but ignores everything while disabled', async () => {
    const onFiles = jest.fn();
    const { rerender } = render(<Probe enabled onFiles={onFiles} />);
    fire('dragenter', { types: ['text/plain'] });
    expect(screen.getByTestId('state')).toHaveTextContent('idle');
    rerender(<Probe enabled={false} onFiles={onFiles} />);
    const dt = dropOf([fileEntry('a.png')]);
    fire('dragenter', dt);
    expect(screen.getByTestId('state')).toHaveTextContent('idle');
    expect(fire('drop', dt).defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('swallows a drop on a page that never enabled drops', async () => {
    const onFiles = jest.fn();
    render(<Probe enabled={false} onFiles={onFiles} />);
    const dt = dropOf([fileEntry('a.png')]);
    expect(fire('drop', dt).defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('takes drops again once enabled', async () => {
    const onFiles = jest.fn();
    const { rerender } = render(<Probe enabled={false} onFiles={onFiles} />);
    rerender(<Probe enabled onFiles={onFiles} />);
    fire('drop', dropOf([fileEntry('a.png')]));
    await waitFor(() => expect(onFiles).toHaveBeenCalledTimes(1));
  });

  // Files dropped on a dialog are not meant for the dataset behind it. The
  // drop is still swallowed, so the browser does not open the file instead.
  it('swallows but ignores a drop while the caller says a dialog is open', async () => {
    const onFiles = jest.fn();
    render(<Probe enabled blocked onFiles={onFiles} />);
    const dt = dropOf([fileEntry('a.png')]);
    fire('dragenter', dt);
    expect(screen.getByTestId('state')).toHaveTextContent('idle');
    expect(fire('drop', dt).defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('does the same for any dialog in the page', async () => {
    const onFiles = jest.fn();
    render(
      <>
        <Probe enabled onFiles={onFiles} />
        <div role="dialog" aria-label="Share" />
      </>,
    );
    const dt = dropOf([fileEntry('a.png')]);
    fire('dragenter', dt);
    expect(screen.getByTestId('state')).toHaveTextContent('idle');
    expect(fire('drop', dt).defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(onFiles).not.toHaveBeenCalled();
  });
});
