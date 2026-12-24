import {
  IMAGEJ_VIEWER_URL,
  connectionDiscouragesPrefetch,
  shouldPrefetchImageJ,
} from './imagejPrefetch';

/** A Navigator with only the field under test on it. */
const navWith = (connection: unknown): Navigator =>
  ({ connection } as unknown as Navigator);

const eligible = {
  isModel: true,
  canRun: true,
  isLoggedIn: true,
  runnerAlreadyOpen: false,
  nav: navWith(undefined),
};

describe('shouldPrefetchImageJ', () => {
  it('prefetches for a signed-in reader of a runnable model', () => {
    expect(shouldPrefetchImageJ(eligible)).toBe(true);
  });

  it('refuses every case where the reader could not press Run anyway', () => {
    expect(shouldPrefetchImageJ({ ...eligible, isModel: false })).toBe(false);
    expect(shouldPrefetchImageJ({ ...eligible, canRun: false })).toBe(false);
    expect(shouldPrefetchImageJ({ ...eligible, isLoggedIn: false })).toBe(false);
  });

  it('refuses once the real runner window is open', () => {
    // Two copies of the same page would compete for the same bandwidth, and the real one is the
    // one the user is waiting on.
    expect(shouldPrefetchImageJ({ ...eligible, runnerAlreadyOpen: true })).toBe(false);
  });

  it('refuses on a metered or very slow connection', () => {
    expect(shouldPrefetchImageJ({ ...eligible, nav: navWith({ saveData: true }) })).toBe(false);
    expect(shouldPrefetchImageJ({ ...eligible, nav: navWith({ effectiveType: '2g' }) })).toBe(false);
    expect(shouldPrefetchImageJ({ ...eligible, nav: navWith({ effectiveType: 'slow-2g' }) }))
      .toBe(false);
  });

  it('prefetches on a connection that reports itself as fine', () => {
    expect(shouldPrefetchImageJ({ ...eligible, nav: navWith({ effectiveType: '4g' }) })).toBe(true);
    expect(shouldPrefetchImageJ({ ...eligible, nav: navWith({ saveData: false }) })).toBe(true);
  });
});

describe('connectionDiscouragesPrefetch', () => {
  it('treats an absent Network Information API as no reason to hold back', () => {
    // Safari and Firefox do not ship navigator.connection. Reading an absent API as "metered"
    // would switch the prefetch off for most of the browsers that visit this site.
    expect(connectionDiscouragesPrefetch(navWith(undefined))).toBe(false);
  });

  it('reads saveData and effectiveType independently', () => {
    expect(connectionDiscouragesPrefetch(navWith({ saveData: true, effectiveType: '4g' })))
      .toBe(true);
    expect(connectionDiscouragesPrefetch(navWith({ saveData: false, effectiveType: 'slow-2g' })))
      .toBe(true);
    expect(connectionDiscouragesPrefetch(navWith({ saveData: false, effectiveType: '3g' })))
      .toBe(false);
  });
});

describe('IMAGEJ_VIEWER_URL', () => {
  it('is the page the runner opens, so the prefetch cannot warm the wrong one', () => {
    expect(IMAGEJ_VIEWER_URL).toBe('https://ij.imjoy.io/');
  });
});
