import { act, renderHook } from '@testing-library/react';
import { useStartFrom } from './useStartFrom';

const run = (session_id: string) => ({ session_id });
const NONE: { session_id: string }[] = [];
const ALL = [run('newest'), run('other'), run('of-split')];
type Props = Parameters<typeof useStartFrom>[0];
const start: Props = { splitRun: null, runs: NONE, hasBase: false };
const loaded: Props = { ...start, splitRun: 'of-split', runs: ALL };

const setup = (props: Props = start) => renderHook((p: Props) => useStartFrom(p), { initialProps: props });
const now = (h: ReturnType<typeof setup>) => [h.result.current.source, h.result.current.runId, h.result.current.picked];

it('starts from the run of the split once both have loaded', () => {
  const h = setup();
  expect(now(h)).toEqual(['base', null, false]);
  h.rerender({ ...loaded, runs: NONE });
  expect(now(h)).toEqual(['base', null, false]);
  h.rerender(loaded);
  expect(now(h)).toEqual(['session', 'of-split', false]);
});

it('keeps a run picked before the split has loaded', () => {
  const h = setup({ ...start, runs: ALL });
  act(() => h.result.current.pickSource('session'));
  expect(now(h)).toEqual(['session', 'newest', true]);
  act(() => h.result.current.pickRun('other'));
  h.rerender(loaded);
  expect(now(h)).toEqual(['session', 'other', true]);
});

it.each(['base', 'exported'] as const)('keeps "%s" picked before the split has loaded', (source) => {
  const h = setup({ ...start, runs: ALL });
  act(() => h.result.current.pickSource(source));
  h.rerender(loaded);
  expect(now(h)).toEqual([source, null, true]);
});

it('goes to the run of the split when the picked one leaves the list as that one arrives', () => {
  const h = setup({ ...loaded, runs: [run('newest'), run('other')] });
  act(() => h.result.current.pickRun('other'));
  h.rerender({ ...loaded, runs: [run('newest'), run('of-split')] });
  expect(now(h)).toEqual(['session', 'of-split', false]);
});

it('goes to the base model when the picked run leaves and the split has none', () => {
  const h = setup({ ...start, runs: ALL });
  act(() => h.result.current.pickSource('session'));
  h.rerender({ ...start, runs: [run('other')] });
  expect(now(h)).toEqual(['base', null, false]);
});

describe('when another split is opened', () => {
  it('a picked run ends, and the default of the new split is taken', () => {
    const h = setup(loaded);
    act(() => h.result.current.pickRun('other'));
    act(() => h.result.current.endRun());
    expect(now(h)).toEqual(['session', 'of-split', false]);
    h.rerender({ ...loaded, splitRun: null });
    expect(now(h)).toEqual(['base', null, false]);
  });

  it('a picked run ends, and a base model picked before is what is left, on every split', () => {
    const h = setup({ ...loaded, hasBase: true });
    act(() => h.result.current.pickRun('other'));
    act(() => h.result.current.endRun());
    expect(now(h)).toEqual(['base', null, true]);
    h.rerender({ ...loaded, hasBase: true, splitRun: null });
    expect(now(h)).toEqual(['base', null, true]);
  });

  it.each(['base', 'exported'] as const)('"%s" picked by hand stays', (source) => {
    const h = setup(loaded);
    act(() => h.result.current.pickSource(source));
    act(() => h.result.current.endRun());
    expect(now(h)).toEqual([source, null, true]);
  });
});

it('takes what the address asks for as picked', () => {
  const h = setup({ ...loaded, asked: { source: 'session', runId: 'other' } });
  expect(now(h)).toEqual(['session', 'other', true]);
});
