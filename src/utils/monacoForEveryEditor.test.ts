import { loader } from '@monaco-editor/react';
import { loadMonaco } from './loadMonaco';
import { loadMonacoForEveryEditor } from './monacoForEveryEditor';

jest.mock('@monaco-editor/react', () => ({ loader: { init: jest.fn() } }));
jest.mock('./loadMonaco', () => ({ loadMonaco: jest.fn() }));

it('gives an editor its program although one before it failed', async () => {
  (loadMonaco as jest.Mock).mockRejectedValueOnce(new Error('lost')).mockResolvedValue(undefined);
  (window as any).monaco = { editor: {} };
  loadMonacoForEveryEditor();
  await expect(loader.init()).rejects.toThrow('lost');
  await expect(loader.init()).resolves.toBe((window as any).monaco);
});

it('says so when the editor has left the page meanwhile', async () => {
  (loadMonaco as jest.Mock).mockResolvedValue(undefined);
  loadMonacoForEveryEditor();
  const arriving = loader.init();
  arriving.cancel();
  await expect(arriving).rejects.toEqual({ type: 'cancelation' });
});
