import { act, renderHook } from '@testing-library/react';
import { useAnnotationStore } from '../../../store/annotationStore';
import { DatasetLabelsOptions, FOLDERS_TIMEOUT_MS, ORDER_TIMEOUT_MS, keepShownOrder, useDatasetLabels } from './useDatasetLabels';

/** The folder read, answered by hand: `folders.give([...])` or `folders.fail()`. */
let reads: { id: string; give: (names: string[], listed?: boolean) => Promise<void>; fail: () => Promise<void> }[];
jest.mock('../../colab/datasetApi', () => ({
  ...jest.requireActual('../../colab/datasetApi'),
  discoverLabelsWithStatus: (_manager: unknown, id: string) => mockRead(id),
}));
const mockRead = (id: string) => new Promise((resolve, reject) => {
  reads.push({
    id,
    give: (names, listed = true) => act(async () => { resolve({ labels: names.map((name) => ({ name, description: `about ${name}` })), listed }); }),
    fail: () => act(async () => { reject(new Error('storage is down')); }),
  });
});

const order = (...names: string[]) => names.map((name) => ({ name })) as any;
const shown = () => useAnnotationStore.getState().labels.map((l) => l.id);
const active = () => useAnnotationStore.getState().activeLabel?.id;
const manager = {};
const base: DatasetLabelsOptions = {
  connected: true, order: null, orderFailed: false, artifactManager: manager, artifactId: 'annotation-a', sessionLabel: 'nucleus',
};
const open = (more: Partial<DatasetLabelsOptions> = {}) => {
  let props = { ...base, ...more };
  const hook = renderHook((p: DatasetLabelsOptions) => useDatasetLabels(p), { initialProps: props });
  return { state: () => hook.result.current, set: (next: Partial<DatasetLabelsOptions>) => { props = { ...props, ...next }; hook.rerender(props); } };
};

beforeEach(() => {
  reads = [];
  jest.useFakeTimers();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

describe('the order of the labels on the annotate page', () => {
  it('is not released until the dataset has given it', async () => {
    const page = open();
    await reads[0].give(['dividing', 'nucleus']);
    expect(page.state().loading).toBe(true);
    page.set({ order: order('nucleus', 'dividing') });
    expect(page.state()).toMatchObject({ loading: false, orderUnknown: false });
    expect(shown()).toEqual(['nucleus', 'dividing']);
  });

  it('is not released while only the label of the link is known', async () => {
    const page = open({ sessionLabel: 'dividing' });
    page.set({ order: order('nucleus', 'dividing') });
    expect(shown()).toEqual(['dividing']);
    expect(page.state().loading).toBe(true);
    await reads[0].give(['dividing', 'nucleus']);
    expect(page.state().loading).toBe(false);
    expect(shown()).toEqual(['nucleus', 'dividing']);
  });

  it('keeps the label of the link chosen when the order arrives', async () => {
    const page = open({ sessionLabel: 'dividing' });
    await reads[0].give(['dividing', 'nucleus']);
    page.set({ order: order('nucleus', 'dividing') });
    expect(active()).toBe('dividing');
  });

  it('goes on in the order at hand when the read failed, says so, and keeps it when a late answer comes', async () => {
    const page = open();
    await reads[0].give(['dividing', 'nucleus']);
    const grey = useAnnotationStore.getState().labels[0].color;
    page.set({ orderFailed: true });
    expect(page.state()).toMatchObject({ loading: false, orderUnknown: true });
    page.set({ orderFailed: false, order: order('nucleus', 'dividing') });
    expect(shown()).toEqual(['dividing', 'nucleus']);
    expect(page.state().orderUnknown).toBe(true);
    // The colours do follow, they are not what a number key goes by.
    expect(useAnnotationStore.getState().labels[0].color).not.toBe(grey);
  });

  it('stops saying so when the late answer agrees with what is shown', async () => {
    const page = open();
    await reads[0].give(['dividing', 'nucleus']);
    page.set({ orderFailed: true });
    page.set({ order: order('dividing', 'nucleus') });
    expect(page.state().orderUnknown).toBe(false);
  });

  it('does not wait for ever for an answer that never comes', async () => {
    const page = open();
    await reads[0].give(['dividing', 'nucleus']);
    act(() => { jest.advanceTimersByTime(ORDER_TIMEOUT_MS - 1); });
    expect(page.state().loading).toBe(true);
    act(() => { jest.advanceTimersByTime(1); });
    expect(page.state()).toMatchObject({ loading: false, orderUnknown: true });
  });

  it('does not wait for ever for the label folders, and adds late ones at the end', async () => {
    const page = open({ sessionLabel: 'dividing', order: order('nucleus', 'dividing') });
    act(() => { jest.advanceTimersByTime(FOLDERS_TIMEOUT_MS); });
    expect(page.state().loading).toBe(false);
    await reads[0].give(['dividing', 'nucleus']);
    expect(shown()).toEqual(['dividing', 'nucleus']);
    expect(page.state().orderUnknown).toBe(true);
  });

  it('goes on waiting while the visitor is refused, and takes the order once access was given', async () => {
    const page = open({ connected: false });
    await reads[0].give(['dividing', 'nucleus']);
    act(() => { jest.advanceTimersByTime(10 * ORDER_TIMEOUT_MS); });
    expect(page.state().loading).toBe(true);
    page.set({ connected: true, order: order('nucleus', 'dividing') });
    expect(shown()).toEqual(['nucleus', 'dividing']);
  });

  it('gives no label another number when the dataset is sorted again meanwhile', async () => {
    const page = open({ order: order('nucleus', 'dividing') });
    await reads[0].give(['dividing', 'nucleus']);
    page.set({ order: order('dividing', 'nucleus') });
    expect(shown()).toEqual(['nucleus', 'dividing']);
    expect(page.state().orderUnknown).toBe(false);
  });

  it('keeps the labels and the chosen one through a reconnect', async () => {
    const page = open({ order: order('nucleus', 'dividing') });
    await reads[0].give(['dividing', 'nucleus']);
    act(() => { useAnnotationStore.getState().setActiveLabel(useAnnotationStore.getState().labels[1]); });
    page.set({ artifactManager: {} });
    expect(reads).toHaveLength(1);
    expect(shown()).toEqual(['nucleus', 'dividing']);
    expect(active()).toBe('dividing');
    expect(page.state().loading).toBe(false);
  });

  it('starts again for another dataset, and does not take the order of the last one', async () => {
    const first = order('nucleus', 'dividing');
    const page = open({ order: first });
    await reads[0].give(['dividing', 'nucleus']);
    page.set({ artifactId: 'annotation-b', sessionLabel: 'cells' });
    expect(shown()).toEqual(['cells']);
    await reads[1].give(['cells', 'axon']);
    expect(page.state().loading).toBe(true);
    page.set({ order: order('cells', 'axon') });
    expect(page.state().loading).toBe(false);
    expect(shown()).toEqual(['cells', 'axon']);
  });

  it('works with the label of the link when the folders cannot be read', async () => {
    const page = open({ order: order('nucleus') });
    await reads[0].fail();
    expect(page.state()).toMatchObject({ loading: false, orderUnknown: false });
    expect(shown()).toEqual(['nucleus']);
    await expect(page.state().waitForLabels()).resolves.toBeUndefined();
  });

  it('leaves room for labels a refused listing could not show', async () => {
    // The colour is the one the dataset page gives it, before and after.
    const page = open({ sessionLabel: 'dividing', order: order('nucleus', 'dividing') });
    await reads[0].give([], false);
    const refused = useAnnotationStore.getState().labels[0].color;
    expect(page.state().loading).toBe(false);
    page.set({ artifactManager: {} });
    await reads[1].give(['dividing', 'nucleus']);
    expect(shown()).toEqual(['dividing', 'nucleus']);
    expect(useAnnotationStore.getState().labels[0].color).toBe(refused);
    // The dataset has them the other way round, and the page says so.
    expect(page.state().orderUnknown).toBe(true);
  });

  it('reads the folders under the full id of the dataset', () => {
    open();
    expect(reads.map((r) => r.id)).toEqual(['bioimage-io/annotation-a']);
  });

  it('chooses the label of a link that has a space around it', async () => {
    open({ sessionLabel: ' nucleus' });
    expect(active()).toBe('nucleus');
  });

  it('brings the description of a label that needs no other change', async () => {
    open({ order: order('nucleus') });
    await reads[0].give(['nucleus']);
    expect(useAnnotationStore.getState().labels[0].guide).toBe('about nucleus');
    expect(useAnnotationStore.getState().activeLabel?.guide).toBe('about nucleus');
  });
});

it('puts labels that are new after those that are shown', () => {
  const next = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  expect(keepShownOrder(next, ['c', 'a']).map((l) => l.id)).toEqual(['c', 'a', 'b', 'd']);
});
