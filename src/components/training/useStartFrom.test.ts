import { act, renderHook } from '@testing-library/react';
import { useStartFrom } from './useStartFrom';

const run = (session_id: string) => ({ session_id });
const NONE: { session_id: string }[] = [];
const ALL = [run('newest'), run('other'), run('of-split')];
const start = { splitRun: null as string | null, split: null as unknown, runs: NONE, scope: 'cells' };
const loaded = { ...start, splitRun: 'of-split', split: { name: 'a' }, runs: ALL };

const setup = (props = start) => renderHook((p: typeof start) => useStartFrom(p), { initialProps: props });
const now = (h: ReturnType<typeof setup>) => [h.result.current.source, h.result.current.runId];

it('starts from the run of the split once both have loaded', () => {
  const h = setup();
  expect(now(h)).toEqual(['base', null]);
  h.rerender({ ...loaded, runs: NONE });
  expect(now(h)).toEqual(['base', null]);
  h.rerender(loaded);
  expect(now(h)).toEqual(['session', 'of-split']);
});

it('keeps a run picked before the split has loaded', () => {
  const h = setup({ ...start, runs: ALL });
  act(() => h.result.current.pickSource('session'));
  expect(now(h)).toEqual(['session', 'newest']);
  act(() => h.result.current.pickRun('other'));
  h.rerender(loaded);
  expect(now(h)).toEqual(['session', 'other']);
});

it.each(['base', 'exported'] as const)('keeps "%s" picked before the split has loaded', (source) => {
  const h = setup({ ...start, runs: ALL });
  act(() => h.result.current.pickSource(source));
  h.rerender(loaded);
  expect(h.result.current.source).toBe(source);
});

it('keeps the pick when the split is saved and read again', () => {
  const h = setup(loaded);
  act(() => h.result.current.pickRun('other'));
  h.rerender({ ...loaded, split: { name: 'a' } });
  expect(now(h)).toEqual(['session', 'other']);
});

it('goes to the run of the split when the picked one leaves the list as that one arrives', () => {
  const h = setup({ ...loaded, runs: [run('newest'), run('other')] });
  act(() => h.result.current.pickSource('session'));
  act(() => h.result.current.pickRun('other'));
  h.rerender({ ...loaded, runs: [run('newest'), run('of-split')] });
  expect(now(h)).toEqual(['session', 'of-split']);
});

it('goes to the base model when the picked run leaves and the split has none', () => {
  const h = setup({ ...start, runs: ALL });
  act(() => h.result.current.pickSource('session'));
  h.rerender({ ...start, runs: [run('other')] });
  expect(now(h)).toEqual(['base', null]);
});

it('takes the default of another split the user opens', () => {
  const h = setup(loaded);
  act(() => h.result.current.pickRun('other'));
  act(() => h.result.current.followSplit());
  h.rerender({ ...loaded, splitRun: null, split: { name: 'b' } });
  expect(now(h)).toEqual(['base', null]);
});

it('takes the default again for another label', () => {
  const h = setup(loaded);
  act(() => h.result.current.pickRun('other'));
  h.rerender({ ...loaded, scope: 'nuclei' });
  expect(now(h)).toEqual(['session', 'of-split']);
});

it.each(['base', 'exported'] as const)('keeps "%s" picked by hand when another split is opened', (source) => {
  const h = setup(loaded);
  act(() => h.result.current.pickSource(source));
  h.rerender({ ...loaded, scope: 'nuclei' });
  expect(h.result.current.source).toBe(source);
});
