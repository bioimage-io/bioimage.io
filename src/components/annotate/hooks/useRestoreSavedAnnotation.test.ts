import { renderHook, act } from '@testing-library/react';
import VectorSource from 'ol/source/Vector';
import Feature from 'ol/Feature';
import GeoJSON from 'ol/format/GeoJSON';
import { Polygon as OlPolygon } from 'ol/geom';
import { useRestoreSavedAnnotation } from './useRestoreSavedAnnotation';
import { Label, useAnnotationStore } from '../../../store/annotationStore';
import * as savedMasks from '../savedMasks';
import { groupByLabel, planPerLabelSave } from '../perLabelSave';

/**
 * The guard a review asked for, and the one thing the round-2 verdict still
 * had open.
 *
 * THE REGRESSION. The restore callback is a dependency of the page's image
 * loader, which the no-deep-link effect depends on, and that effect only
 * marks itself done once an image has finished OPENING. So if the callback
 * gets a new identity while a large image is still loading, the effect fires
 * again, picks a different image at random and abandons the first fetch.
 * Before the dataset's label was wired up, `activeLabel` never changed and
 * none of this could happen; making it real is what exposed the chain.
 *
 * WHY THE STORE-SIDE IDENTITY TEST IS NOT THIS TEST, which the review was
 * right about and my first answer got wrong. `setLabels` keeping an identical
 * object does not save this path, because in the page's real sequence the two
 * calls are NOT identical: the first has no guide and `guideState: 'loading'`,
 * the second has the guide and `'loaded'`. A new `activeLabel` object is
 * correct there and must get through. The only thing that closes the race is
 * this callback not depending on the label, so that is what is asserted here,
 * with the real sequence as the input.
 *
 * The browser arm cannot see this: throttling slows the image fetch and the
 * label read equally, so their order never changes and the race does not
 * open. An A/B with the regression restored passed twice. Hence a unit test.
 */

const LOADING: Label = {
  id: 'cells', name: 'cells', color: '#16a34a', guide: '', guideState: 'loading',
};
/** The same label once discovery has answered: the page's real second call. */
const LOADED: Label = {
  id: 'cells', name: 'cells', color: '#16a34a', guide: 'Outline each cell.', guideState: 'loaded',
};
const OTHER: Label = {
  id: 'nuclei', name: 'nuclei', color: '#2563eb', guide: '', guideState: 'loaded',
};

const makeService = () => ({
  getMyAnnotationUrl: jest.fn(async () => ({ exists: true, geojson_read_url: 'https://example.invalid/a.geojson' })),
});

const setUp = (over: Partial<Parameters<typeof useRestoreSavedAnnotation>[0]> = {}) => {
  const service = makeService();
  const vectorSource = new VectorSource();
  const options = {
    service,
    waitForVectorSource: jest.fn(async () => vectorSource),
    addBanner: jest.fn(),
    activeLabel: LOADING as Label | null,
    imageLoadSeqRef: { current: 0 },
    hasUnsavedRef: { current: false },
    ...over,
  };
  const hook = renderHook((props: typeof options) => useRestoreSavedAnnotation(props), {
    initialProps: options,
  });
  return { hook, options, service, vectorSource };
};

describe('the restore callback does not depend on the active label', () => {
  it('keeps the SAME callback when the label arrives from discovery', () => {
    const { hook, options } = setUp();
    const before = hook.result.current;

    // Exactly what the page does: the second setLabels brings the guide, so
    // this is a genuinely different label object, not a copy.
    hook.rerender({ ...options, activeLabel: LOADED });

    expect(hook.result.current).toBe(before);
  });

  it('keeps the SAME callback even when the label is a different label', () => {
    const { hook, options } = setUp();
    const before = hook.result.current;

    hook.rerender({ ...options, activeLabel: OTHER });

    expect(hook.result.current).toBe(before);
  });

  it('DOES rebuild the callback when the service changes', () => {
    // The control. Without it, a callback built with an empty dependency list
    // would satisfy both cases above and would keep calling a dead service.
    const { hook, options } = setUp();
    const before = hook.result.current;

    hook.rerender({ ...options, service: makeService() });

    expect(hook.result.current).not.toBe(before);
  });

  it('DOES rebuild the callback when the banner sink changes', () => {
    const { hook, options } = setUp();
    const before = hook.result.current;

    hook.rerender({ ...options, addBanner: jest.fn() });

    expect(hook.result.current).not.toBe(before);
  });
});

describe('and still stamps the CURRENT label, not the one it was built with', () => {
  it('uses the label as it is when the restore runs', async () => {
    // The other way this fix can go wrong, and the reason the label is read
    // through a ref rather than simply dropped: a callback that captured the
    // label at build time would be stable AND would stamp a stale label onto
    // every restored feature. Both halves have to hold at once.
    const polygon = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] },
          properties: {},
        },
      ],
    };
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => polygon })) as any;

    const { hook, options, vectorSource } = setUp();
    // The label changes AFTER the callback exists, which is the real order.
    hook.rerender({ ...options, activeLabel: OTHER });

    await act(async () => {
      await hook.result.current('stem-1', 512, 0);
    });

    const features = vectorSource.getFeatures() as Feature<OlPolygon>[];
    expect(features).toHaveLength(1);
    expect(features[0].get('label')).toBe('nuclei');
    // And not the one it was built with, said explicitly: asserting only the
    // new value would pass if the property were absent and `get` returned
    // undefined on both sides of a typo.
    expect(features[0].get('label')).not.toBe('cells');
    expect(features[0].get('edge_color')).toBe(OTHER.color);
  });

  it('restores EVERY label of the image, even when the image opens before label discovery answers', async () => {
    // Measured on the live preview before this was fixed: the image opened,
    // the restore ran with only the URL's label known, and the other label's
    // saved mask never came back.
    const poly = (x: number) => ({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[x, 0], [x + 5, 0], [x + 5, 5], [x, 5], [x, 0]]] } }],
    });
    const files: Record<string, any> = { cells: poly(0), nuclei: poly(20) };
    global.fetch = jest.fn(async (url: string) => ({ ok: true, json: async () => files[url] })) as any;
    const service = {
      getMyAnnotationUrl: jest.fn(async (_stem: string, label?: string) => ({ exists: true, geojson_read_url: label as string })),
    };
    let release: (labels: Label[]) => void = () => {};
    const discovery = new Promise<Label[]>((r) => { release = r; });
    // Props still hold only the URL's label, as on a first render.
    const { hook, vectorSource } = setUp({ service, activeLabel: LOADED, labels: [LOADED], waitForLabels: () => discovery } as any);

    await act(async () => {
      const running = hook.result.current('stem-1', 512, 0);
      release([LOADED, OTHER]);
      await running;
    });

    const labels = (vectorSource.getFeatures() as Feature<OlPolygon>[]).map((f) => f.get('label')).sort();
    expect(labels).toEqual(['cells', 'nuclei']);
    expect(service.getMyAnnotationUrl).toHaveBeenCalledWith('stem-1', 'nuclei');
  });
});

describe('when the saved annotation cannot be read', () => {
  const run = async (message: string) => {
    const logged: string[] = [];
    const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation((...a: unknown[]) => { logged.push(`${level}: ${a.join(' ')}`); }));
    const service = { getMyAnnotationUrl: jest.fn(async () => { throw new Error(message); }) };
    const { hook, options } = setUp({ service, activeLabel: LOADED } as any);
    await act(async () => { await hook.result.current('stem-1', 512, 0); });
    spies.forEach((spy) => spy.mockRestore());
    return { said: (options.addBanner as jest.Mock).mock.calls, logged: logged.join('\n') };
  };
  const refusal = (user: string) =>
    `RemoteError: Traceback (most recent call last):\n  File "/srv/broker.py", line 282\nPermissionError: User '${user}' has role 'public' on 'x/annotation-a'; 'annotator' or higher is required.`;

  it.each([
    ['anonymous', 'You can look at this dataset. Log in to save annotations.'],
    ['github|7', 'You can look at this dataset, but your account cannot save annotations to it.'],
  ])('tells %s what they can do here, and logs no traceback', async (user, sentence) => {
    const { said, logged } = await run(refusal(user));
    expect(said).toEqual([[sentence, 'info', 8000]]);
    expect(logged).not.toMatch(/Traceback/);
  });

  it('says it once, not again on every image', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => {});
    const service = { getMyAnnotationUrl: jest.fn(async () => { throw new Error(refusal('anonymous')); }) };
    const { hook, options } = setUp({ service, activeLabel: LOADED } as any);
    await act(async () => { await hook.result.current('stem-1', 512, 0); });
    await act(async () => { await hook.result.current('stem-2', 512, 0); });
    expect(service.getMyAnnotationUrl).toHaveBeenCalledTimes(2);
    expect(options.addBanner).toHaveBeenCalledTimes(1);
  });

  it('still warns, and logs the whole error, when it is a real failure', async () => {
    const { said, logged } = await run('RemoteError: Traceback (most recent call last):\nOSError: storage is down');
    expect(said[0][0]).toBe('Could not load saved masks for cells on this image. Anything you saved before is still stored.');
    expect(logged).toMatch(/^error: .*Traceback[\s\S]*storage is down/);
  });
});

/**
 * Seen on the live page: one failed request, and the page went on as if the
 * image had no masks. The next save then replaced the four that were stored.
 */
describe('a read that fails', () => {
  const square = (x: number, size = 5) => [[[x, 0], [x + size, 0], [x + size, size], [x, size], [x, 0]]];
  const file = (...xs: number[]) => ({
    type: 'FeatureCollection',
    features: xs.map((x) => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: square(x) } })),
  });
  const HEIGHT = 512;
  /** A mask drawn on the canvas, whose y axis is flipped against the file's. */
  const drawn = (x: number, label: string, size = 5) => {
    const geometry = new OlPolygon(square(x, size));
    geometry.scale(1, -1, [0, 0]);
    geometry.translate(0, HEIGHT);
    return new Feature({ geometry, label });
  };
  const areas = (vs: VectorSource, label: string) => (vs.getFeatures() as Feature<OlPolygon>[])
    .filter((f) => f.get('label') === label).map((f) => f.getGeometry()!.getArea()).sort((a, b) => a - b);

  /** `fails[url]`: how many more downloads of that file fail. */
  const page = (files: Record<string, any>, fails: Record<string, number>) => {
    jest.useFakeTimers();
    (['log', 'error'] as const).forEach((level) => jest.spyOn(console, level).mockImplementation(() => {}));
    global.fetch = jest.fn(async (url: string) => {
      if (fails[url] > 0) { fails[url] -= 1; throw new TypeError('Failed to fetch'); }
      return { ok: true, json: async () => files[url] };
    }) as any;
    useAnnotationStore.setState({ undoStack: [], canUndo: false });
    const restoredRef = { current: new Map<string, string>() };
    const failureBannerRef = { current: null as number | null };
    const retryRef = { current: jest.fn() };
    const service = {
      getMyAnnotationUrl: jest.fn(async (_stem: string, label?: string) => ({ exists: !!files[label!], geojson_read_url: label! })),
    };
    const all = setUp({
      service, activeLabel: LOADED, labels: [LOADED, OTHER], restoredRef, failureBannerRef, retryRef, addBanner: jest.fn(() => 7),
    } as any);
    const read = async (missingOnly = false) => {
      await act(async () => {
        const running = all.hook.result.current('stem-1', HEIGHT, 0, missingOnly);
        for (let i = 0; i < 6; i += 1) {
          for (let k = 0; k < 20; k += 1) await Promise.resolve();
          jest.advanceTimersByTime(1000);
        }
        await running;
      });
    };
    const said = () => (all.options.addBanner as jest.Mock).mock.calls.map(([message]) => message as string);
    const wouldWrite = () => Array.from(planPerLabelSave({
      current: groupByLabel(all.vectorSource.getFeatures(), ''), restored: restoredRef.current, markedEmpty: new Set(),
    }).keys());
    return { ...all, restoredRef, failureBannerRef, retryRef, read, said, wouldWrite, vs: all.vectorSource };
  };
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  it('is tried two more times before the page says anything', async () => {
    const t = page({ cells: file(0, 20) }, { cells: 2 });
    await t.read();
    expect(areas(t.vs, 'cells')).toEqual([25, 25]);
    expect(t.said().join()).not.toMatch(/Could not load/);
  });

  it('hides the masks of its own label only, and offers to try again', async () => {
    const t = page({ cells: file(0), nuclei: file(20) }, { cells: 99 });
    await t.read();
    expect(global.fetch).toHaveBeenCalledTimes(4);
    expect([areas(t.vs, 'cells'), areas(t.vs, 'nuclei')]).toEqual([[], [25]]);
    expect(Array.from(t.restoredRef.current.keys())).toEqual(['nuclei']);
    const call = (t.options.addBanner as jest.Mock).mock.calls.find(([m]) => /Could not load/.test(m))!;
    expect(call[0]).toBe('Could not load saved masks for cells on this image. Anything you saved before is still stored.');
    expect(call[4].label).toBe('Try again');
    call[4].onClick();
    expect(t.retryRef.current).toHaveBeenCalledTimes(1);
    expect(t.failureBannerRef.current).toBe(7);
  });

  it('counts a label with nothing saved as read', async () => {
    const t = page({ cells: file(0) }, {});
    await t.read();
    expect(Array.from(t.restoredRef.current.keys()).sort()).toEqual(['cells', 'nuclei']);
  });

  it('keeps what was drawn when the masks come later, on the canvas and through an undo', async () => {
    const t = page({ cells: file(0, 20), nuclei: file(40) }, { cells: 3 });
    await t.read();
    const format = new GeoJSON();
    useAnnotationStore.getState().pushUndo({ geojson: format.writeFeatures(t.vs.getFeatures()) });
    // Over 3 of the first stored mask's 5 columns: 15 of its own 100.
    t.vs.addFeature(drawn(2, 'cells', 10));
    t.options.hasUnsavedRef.current = true;

    await t.read(true);
    expect(t.options.service!.getMyAnnotationUrl).toHaveBeenCalledTimes(3);
    expect(areas(t.vs, 'cells')).toEqual([25, 25, 85]);
    expect(t.said()).toContain('1 of the masks you added since overlapped your saved ones and was cut or removed. Press Ctrl+Z to keep yours instead.');
    expect(areas(t.vs, 'nuclei')).toEqual([25]);
    expect(t.options.hasUnsavedRef.current).toBe(true);
    expect(t.wouldWrite()).toEqual(['cells']);

    const undo = () => {
      t.vs.clear();
      t.vs.addFeatures(format.readFeatures(useAnnotationStore.getState().popUndo()!.geojson));
    };
    // First the drawn mask whole. The stored one it lay on, of which 10 of 25
    // are left, gives way.
    undo();
    expect(areas(t.vs, 'cells')).toEqual([25, 100]);
    // Then the step from before the drawing. It holds the stored masks too, so
    // there is nothing to save, instead of an empty label.
    undo();
    expect(areas(t.vs, 'cells')).toEqual([25, 25]);
    expect(t.wouldWrite()).toEqual([]);
  });

  it('leaves nothing to save after a second try with nothing drawn', async () => {
    const t = page({ cells: file(0, 3) }, { cells: 3 });
    await t.read();
    await t.read(true);
    // These two overlap, and are shown as they were stored.
    expect(areas(t.vs, 'cells')).toEqual([25, 25]);
    expect(t.options.hasUnsavedRef.current).toBe(false);
    expect(t.wouldWrite()).toEqual([]);
  });

  it('counts no label as read when the masks could not be placed', async () => {
    const t = page({ cells: file(0), nuclei: file(20) }, {});
    jest.spyOn(savedMasks, 'addStoredMasks').mockImplementation(() => { throw new Error('no room'); });
    await t.read();
    expect(Array.from(t.restoredRef.current.keys())).toEqual([]);
    expect(t.said().join()).toMatch(/Could not load saved masks/);
  });

  it('brings the masks back around a broken shape from an imported file', async () => {
    const t = page({ cells: file(0, 20), nuclei: file(40) }, { cells: 3, nuclei: 3 });
    await t.read();
    const [a, b] = drawn(0, 'cells').getGeometry()!.getCoordinates()[0];
    t.vs.addFeature(new Feature({ geometry: new OlPolygon([[a, b, a]]), label: 'cells' }));
    await t.read(true);
    expect(areas(t.vs, 'cells')).toEqual([0, 25, 25]);
    expect(areas(t.vs, 'nuclei')).toEqual([25]);
    expect(t.wouldWrite()).toEqual(['cells']);
  });

  it('takes a stored file that is no annotation as a failed read, not as an empty one', async () => {
    const t = page({ cells: file(0) }, {});
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => null })) as any;
    await t.read();
    expect(t.restoredRef.current.has('cells')).toBe(false);
    expect(t.said().join()).toMatch(/Could not load saved masks for cells/);
  });

  it('puts nothing on the canvas once a save has replaced what it was reading', async () => {
    const t = page({ cells: file(0) }, {});
    await act(async () => {
      const running = t.hook.result.current('stem-1', HEIGHT, 0);
      t.restoredRef.current = new Map();
      await running;
    });
    expect(t.vs.getFeatures()).toHaveLength(0);
    expect(t.said()).toEqual([]);
  });
});
