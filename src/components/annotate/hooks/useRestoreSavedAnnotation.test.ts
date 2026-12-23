import { renderHook, act } from '@testing-library/react';
import VectorSource from 'ol/source/Vector';
import Feature from 'ol/Feature';
import { Polygon as OlPolygon } from 'ol/geom';
import { useRestoreSavedAnnotation } from './useRestoreSavedAnnotation';
import { Label } from '../../../store/annotationStore';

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
    expect(said[0][0]).toMatch(/^Could not load your saved annotation for this image\./);
    expect(logged).toMatch(/^error: .*Traceback[\s\S]*storage is down/);
  });
});
