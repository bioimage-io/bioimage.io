/**
 * Pressing "Run segmentation" on a linked region while it is still being
 * copied into the dataset.
 *
 * The fake broker does what the live one does: it refuses embedding URLs for
 * an image whose manifest entry is still remote, and the entry only flips in
 * `finishMaterialiseImage`. The copy itself runs through the real
 * `materialiseImage`.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { materialiseImage } from './materialise';
import { CopyGate, noCopyText, NotInDatasetError, storeEmbedding, untilAborted } from './storedEmbedding';

const STEM = 'region-1';

function setup() {
  const log: string[] = [];
  let local = false;
  let letFinish: () => void = () => {};
  const finishing = new Promise<void>((resolve) => { letFinish = resolve; });
  const service = {
    getEmbeddingUrls: jest.fn(async () => {
      if (!local) throw new Error(`'${STEM}' is a remote image and has no stored copy`);
      return { exists: false as const, image_read_url: 'https://read', embedding_put_url: 'https://put' };
    }),
    computeMicroSamEmbeddingToArtifact: jest.fn(async () => { log.push('encode'); }),
    startMaterialiseImage: async () => ({ already: false, put_url: 'https://copy', max_bytes: 1e6 } as any),
    finishMaterialiseImage: async () => { await finishing; local = true; log.push('copied'); return { already: false }; },
  };
  const gate = new CopyGate();
  let active: string | null = STEM;
  const press = () => storeEmbedding({
    service, gate, stem: STEM, modelType: 'vit_l_lm',
    activeStem: () => active, size: { width: 2, height: 2 },
  });
  const copy = () => materialiseImage({
    service,
    stem: STEM,
    handle: { readLevelNative: async () => ({ width: 2, height: 2, dtype: 'uint8', bands: [new Uint8Array(4)] }) } as any,
    executeCode: async (_code, callbacks) => callbacks?.onOutput?.({ type: 'stdout', content: 'MATERIALISE_LEVELS=1\n' }),
    publicUrl: '',
  }).then(() => gate.settle(STEM, null));
  return { service, gate, log, press, copy, letFinish: () => letFinish(), leave: () => { active = 'region-2'; } };
}

const ticks = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => { (global as any).fetch = jest.fn(async () => ({ text: async () => '' })); });

describe('a press during the copy', () => {
  it('fails at the broker without the wait, which is the bug', async () => {
    const t = setup();
    await expect(t.press()).rejects.toThrow(/remote image/);
  });

  it('waits for the copy, then runs', async () => {
    const t = setup();
    t.gate.expect(STEM);
    const pressed = t.press();
    const copying = t.copy();
    await ticks();
    expect(t.service.getEmbeddingUrls).not.toHaveBeenCalled();
    t.letFinish();
    await Promise.all([pressed, copying]);
    expect(t.log).toEqual(['copied', 'encode']);
    expect(t.service.computeMicroSamEmbeddingToArtifact)
      .toHaveBeenCalledWith('https://read', 2, 2, 'https://put', 'vit_l_lm');
  });

  it('says why when the copy fails, and asks the broker nothing', async () => {
    const t = setup();
    t.gate.expect(STEM);
    const pressed = t.press();
    t.gate.settle(STEM, 'It is too large.');
    await expect(pressed).rejects.toThrow(noCopyText('It is too large.'));
    await expect(pressed).rejects.toBeInstanceOf(NotInDatasetError);
    expect(t.service.getEmbeddingUrls).not.toHaveBeenCalled();
  });

  it('lets go at once when it is cancelled, and leaves the copy and the encode running', async () => {
    const t = setup();
    t.gate.expect(STEM);
    const shared = t.press();
    const cancel = new AbortController();
    const run = untilAborted(shared, cancel.signal);
    const copying = t.copy();
    cancel.abort();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(t.log).toEqual([]); // released while the copy was still going
    t.letFinish();
    await Promise.all([shared, copying]);
    expect(t.log).toEqual(['copied', 'encode']);
  });

  it('encodes nothing when another image was opened during the wait', async () => {
    const t = setup();
    t.gate.expect(STEM);
    const pressed = t.press();
    const copying = t.copy();
    t.leave();
    t.letFinish();
    await expect(pressed).rejects.toThrow(/Active image changed/);
    await copying;
    expect(t.service.computeMicroSamEmbeddingToArtifact).not.toHaveBeenCalled();
  });
});

describe('CopyGate', () => {
  it('does not hold back an image that is already in the dataset', async () => {
    await expect(new CopyGate().wait(STEM)).resolves.toBeUndefined();
  });

  it('keeps the answer when the image is opened again', async () => {
    const gate = new CopyGate();
    gate.expect(STEM);
    gate.settle(STEM, null);
    gate.expect(STEM);
    await expect(gate.wait(STEM)).resolves.toBeUndefined();
  });

  it('ends the wait when Python does not start, before or after the image opened', async () => {
    const gate = new CopyGate();
    gate.expect(STEM);
    const waiting = gate.wait(STEM);
    gate.setKernelFailed(true);
    await expect(waiting).rejects.toThrow(/Python did not start/);
    gate.expect('region-2');
    await expect(gate.wait('region-2')).rejects.toThrow(/Python did not start/);
  });

  it('waits again when a copy starts after an earlier failure', async () => {
    const gate = new CopyGate();
    gate.expect(STEM);
    expect(gate.isPending(STEM)).toBe(true);
    gate.setKernelFailed(true);
    expect(gate.isPending(STEM)).toBe(false);
    gate.setKernelFailed(false);
    gate.begin(STEM);
    expect(gate.isPending(STEM)).toBe(true);
    const waiting = gate.wait(STEM);
    gate.settle(STEM, null);
    await expect(waiting).resolves.toBeUndefined();
  });

  it('lets a later copy replace an earlier failure', async () => {
    const gate = new CopyGate();
    gate.expect(STEM);
    gate.setKernelFailed(true);
    gate.setKernelFailed(false);
    gate.settle(STEM, null);
    await expect(gate.wait(STEM)).resolves.toBeUndefined();
  });
});

describe('the annotate page', () => {
  const page = readFileSync(join(__dirname, '../../pages/AnnotatePage.tsx'), 'utf8');

  it('arms the wait before a remote image becomes usable', () => {
    expect(page).toMatch(/if \(source\.readLevelNative\) copyGate\.expect\(stem\);\s*imageSizes\.set\(stem, \{ width: source\.width, height: source\.height \}\);\s*setLoadedSource\(/);
  });

  it('ends the wait for every outcome of the copy, before the cancelled check', () => {
    expect(page).toMatch(/copyGate\.settle\(stem, outcome\.status === 'skipped' \? outcome\.reason : null\);\s*if \(cancelled\) return;/);
    expect(page).toMatch(/copyGate\.settle\(stem, hyphaErrorText\(err, [^)]*\)\);\s*if \(cancelled\) return;/);
    expect(page).toMatch(/copyGate\.setKernelFailed\(kernelFailed\)/);
  });

  it('shows the reason itself when there is no copy', () => {
    expect(page).toMatch(/if \(msErr instanceof NotInDatasetError\) addBanner\(msg, 'error'/);
  });

  it('lets Cancel end every micro-SAM call of a full-image run', () => {
    const start = page.indexOf("if (cfg.backend === 'microsam')");
    const run = page.slice(start, page.indexOf("if (cfg.backend === 'dino')"));
    const calls = run.match(/(await untilAborted\()?(service\.runMicroSam\w*|ensureStoredEmbedding)\(/g) ?? [];
    expect(calls).toHaveLength(4);
    calls.forEach((call) => expect(call).toMatch(/^await untilAborted\(/));
    // No message for a run the user ended.
    expect(run).toMatch(/catch \(msErr: any\) \{\s*removeBanner\(bannerId\);\s*if \(signal\.aborted\) return;/);
  });

  it('adds no masks when another image is open by then', () => {
    expect(page).toMatch(/if \(currentImageStemRef\.current !== currentImageStem\) \{\s*removeBanner\(bannerId\);\s*return;/);
  });

  it('stores embeddings only through the waiting path', () => {
    expect(page).toMatch(/stored = storeEmbedding\(\{/);
    expect(page).not.toMatch(/computeMicroSamEmbeddingToArtifact/);
  });
});
