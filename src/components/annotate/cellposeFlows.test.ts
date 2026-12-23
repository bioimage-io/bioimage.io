import { readFileSync } from 'fs';
import { join } from 'path';
import { flowKey, flowsFor, KeptFlows, needsNewRun, shownRun } from './cellposeFlows';

const kept = { cacheKey: flowKey({ diameter: null, two_pass: false }, 'a', false), stem: 'a', scaledH: 1 } as unknown as KeptFlows;
const fresh = { scaledH: 2 } as any;

describe('which flow field is used', () => {
  it.each([
    ['diameter', { diameter: 31, two_pass: false }, false],
    ['2nd pass', { diameter: null, two_pass: true }, false],
    ['contrast enhanced image', { diameter: null, two_pass: false }, true],
  ])('asks no server for Done or Show Preview when the %s was changed', async (_name, cfg, enhanced) => {
    const fetchFlows = jest.fn(async () => fresh);
    const key = flowKey(cfg, 'a', enhanced);
    expect(key).not.toBe(kept.cacheKey);
    expect(await flowsFor({ kept, stem: 'a', key, keptOnly: true, fetchFlows })).toBe(kept);
    expect(fetchFlows).not.toHaveBeenCalled();
    // A run the user starts does ask for it.
    expect(await flowsFor({ kept, stem: 'a', key, keptOnly: false, fetchFlows })).toEqual({ cacheKey: key, stem: 'a', scaledH: 2 });
    expect(fetchFlows).toHaveBeenCalledTimes(1);
  });

  it('has nothing for Done when nothing is kept, and still asks no server', async () => {
    const fetchFlows = jest.fn(async () => fresh);
    expect(await flowsFor({ kept: null, stem: 'a', key: 'k', keptOnly: true, fetchFlows })).toBeNull();
    expect(fetchFlows).not.toHaveBeenCalled();
  });

  it('has nothing for Done when the kept one belongs to another image', async () => {
    const fetchFlows = jest.fn(async () => fresh);
    expect(await flowsFor({ kept, stem: 'b', key: kept.cacheKey, keptOnly: true, fetchFlows })).toBeNull();
  });

  it('uses the kept one for a run with the same settings', async () => {
    const fetchFlows = jest.fn(async () => fresh);
    expect(await flowsFor({ kept, stem: 'a', key: kept.cacheKey, keptOnly: false, fetchFlows })).toBe(kept);
    expect(fetchFlows).not.toHaveBeenCalled();
  });
});

describe('which settings wait for a new run', () => {
  const cfg = { diameter: null, two_pass: false, flow_threshold: 0.4, cellprob_threshold: 0, niter: null, min_mask_area: 30 };
  const key = (c: typeof cfg | { diameter: number; two_pass: boolean }, enhanced = false) => flowKey(c, 'a', enhanced);

  it.each([['in the browser', false], ['on the server', true]])('names a changed diameter, 2nd pass or image after a result made %s', (_where, onServer) => {
    const shown = shownRun(key(cfg), cfg, onServer);
    expect(needsNewRun(shown, key(cfg), cfg)).toBe(false);
    expect(needsNewRun(shown, key({ ...cfg, diameter: 31 as any }), cfg)).toBe(true);
    expect(needsNewRun(shown, key({ ...cfg, two_pass: true }), cfg)).toBe(true);
    expect(needsNewRun(shown, key(cfg, true), cfg)).toBe(true);
  });

  it('names changed thresholds only when the server applied them', () => {
    const changed = { ...cfg, flow_threshold: 1 };
    expect(needsNewRun(shownRun(key(cfg), cfg, false), key(cfg), changed)).toBe(false);
    expect(needsNewRun(shownRun(key(cfg), cfg, true), key(cfg), changed)).toBe(true);
  });

  it('names nothing when no Cellpose masks are shown', () => {
    expect(needsNewRun(null, key(cfg), cfg)).toBe(false);
  });
});

describe('the annotate page', () => {
  const page = readFileSync(join(__dirname, '../../pages/AnnotatePage.tsx'), 'utf8');

  it('works on the kept result only for Done and Show Preview', () => {
    const preview = page.slice(page.indexOf('const handleShowPreview = '), page.indexOf('runCellposeRef.current = handleRunCellpose'));
    expect(preview).toMatch(/runCellposeFlowsPipeline\(cfg, \{ keptOnly: true \}\)/);
    expect(page.match(/service\.runCellposeFlows\(/g)).toHaveLength(1);
    expect(page).toMatch(/fetchFlows: \(\) => service\.runCellposeFlows\(/);
  });

  it('keeps a new flow field only once its masks are on screen', () => {
    expect(page).toMatch(/const n = applyPolygonsAsPreview\(vs \?\? null, polygons\);\s*flowsCacheRef\.current = flows;\s*shownRunRef\.current = shownRun\(flows\.cacheKey, cfg, false\);/);
  });

  it('forgets it when another run put other masks on screen', () => {
    // micro-SAM, CellposeDINO, and Cellpose on the server without flows.
    expect(page.match(/n = applyPolygonsAsPreview\(vs, masks\);\s*forgetFlows\(\);/g)).toHaveLength(3);
    expect(page.match(/applyPolygonsAsPreview\(vs, masks\)/g)).toHaveLength(3);
    expect(page).toMatch(/forgetFlows\(\);\s*shownRunRef\.current = shownRun\(flowKey\(cfg, currentImageStem, useEnhanced\), cfg, true\);/);
  });

  it('lets a result without masks be refined, which is said before the run is reported empty', () => {
    expect(page).toMatch(
      /if \(usedLocalPath && n !== undefined\) \{\s*setLivePreviewReady\(true\);\s*setHasCellposeResult\(true\);\s*\}\s*if \(n === undefined \|\| n === 0\) \{/,
    );
  });

  it('tells the dialog which settings wait', () => {
    expect(page).toMatch(/needsRerun: \(config\) => needsRerunRef\.current\(config\)/);
    expect(page).toMatch(/needsRerunRef\.current = \(cfg\) => needsNewRun\(\s*shownRunRef\.current,/);
  });
});
