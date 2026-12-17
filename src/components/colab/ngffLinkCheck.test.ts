import { checkLinkInBrowser, isTranslated, toStoreUrl } from './ngffLinkCheck';

describe('toStoreUrl', () => {
  it('maps s3:// to the virtual-hosted address', () => {
    expect(toStoreUrl('s3://my-bucket/a/b.zarr')).toBe('https://my-bucket.s3.amazonaws.com/a/b.zarr/');
  });
  it('maps a dotted bucket to the path-style address', () => {
    expect(toStoreUrl('s3://my.bucket/x.zarr/')).toBe('https://s3.amazonaws.com/my.bucket/x.zarr/');
  });
  it('maps gs://', () => {
    expect(toStoreUrl('gs://b/x.zarr')).toBe('https://storage.googleapis.com/b/x.zarr/');
  });
  it('trims a pasted metadata file to its group', () => {
    expect(toStoreUrl('https://h/x.zarr/.zattrs')).toBe('https://h/x.zarr/');
    expect(toStoreUrl('https://h/x.zarr/zarr.json')).toBe('https://h/x.zarr/');
  });
  it('gives exactly one trailing slash, and leaves a query string for the broker to refuse', () => {
    expect(toStoreUrl('  https://h/x.zarr///  ')).toBe('https://h/x.zarr/');
    expect(toStoreUrl('https://h/x.zarr?token=1')).toBe('https://h/x.zarr?token=1');
    expect(toStoreUrl('ftp://h/x')).toBe('ftp://h/x');
  });
  it('says when it translated', () => {
    expect(isTranslated('s3://b/k')).toBe(true);
    expect(isTranslated('https://h/k')).toBe(false);
    expect(isTranslated('https://s3.amazonaws.com/b/k')).toBe(true);
    expect(isTranslated('https://s3.amazonaws.com/my.bucket/k')).toBe(false);
  });
  // The path-style host answers only for us-east-1 buckets. Any other region
  // gets a 301 without CORS headers, which no page can read or explain.
  it('moves a path-style S3 address to the virtual-hosted one, which every region answers', () => {
    expect(toStoreUrl('https://s3.amazonaws.com/esa-worldcover/a.zarr')).toBe('https://esa-worldcover.s3.amazonaws.com/a.zarr/');
    expect(toStoreUrl('http://S3.amazonaws.com/b/x.zarr/zarr.json')).toBe('https://b.s3.amazonaws.com/x.zarr/');
  });
  it('leaves a dotted bucket, and a regional path-style host, as they are', () => {
    expect(toStoreUrl('https://s3.amazonaws.com/my.bucket/x.zarr')).toBe('https://s3.amazonaws.com/my.bucket/x.zarr/');
    expect(toStoreUrl('https://s3.eu-central-1.amazonaws.com/b/x.zarr')).toBe('https://s3.eu-central-1.amazonaws.com/b/x.zarr/');
  });
});

type Answer = number | { json: any } | 'throw';

function fakeFetch(answers: Record<string, Answer>) {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(url);
    const a = answers[url] ?? 404;
    if (a === 'throw') throw new TypeError('Failed to fetch');
    if (typeof a === 'number') return { ok: a >= 200 && a < 300, status: a, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => a.json };
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const R = 'https://h/x.zarr/';

describe('checkLinkInBrowser', () => {
  it('accepts a v2 image from one read', async () => {
    const f = fakeFetch({ [`${R}.zattrs`]: { json: { multiscales: [{}] } } });
    expect(await checkLinkInBrowser(R, f.impl)).toEqual({ ok: true, format: 'zarr-v2' });
    expect(f.calls).toHaveLength(1);
  });

  it('accepts a v3 (NGFF 0.5) image', async () => {
    const f = fakeFetch({ [`${R}zarr.json`]: { json: { node_type: 'group', attributes: { ome: { multiscales: [{}] } } } } });
    expect(await checkLinkInBrowser(R, f.impl)).toEqual({ ok: true, format: 'zarr-v3' });
  });

  it('hands a detail-less failure to the broker', async () => {
    const f = fakeFetch({ [`${R}.zattrs`]: 'throw' });
    expect(await checkLinkInBrowser(R, f.impl)).toEqual({ ok: false, cause: 'opaque' });
  });

  it('names a refusal, and says S3 answers 403 for a missing key', async () => {
    const f = fakeFetch({ [`${R}.zattrs`]: 403, [`${R}zarr.json`]: 403 });
    const r = await checkLinkInBrowser(R, f.impl);
    expect(r).toMatchObject({ ok: false, cause: 'denied' });
    expect((r as any).message).toMatch(/403/);
    expect((r as any).message).toMatch(/S3/);
  });

  it('points from an array to the folder above it', async () => {
    const lvl = `${R}s0/`;
    const f = fakeFetch({ [`${lvl}.zarray`]: { json: {} } });
    expect(await checkLinkInBrowser(lvl, f.impl)).toMatchObject({ cause: 'array_not_group', suggestion: R });
  });

  it('points from a v3 array to the folder above it', async () => {
    const lvl = `${R}0/`;
    const f = fakeFetch({ [`${lvl}zarr.json`]: { json: { node_type: 'array' } } });
    expect(await checkLinkInBrowser(lvl, f.impl)).toMatchObject({ cause: 'array_not_group', suggestion: R });
  });

  it('points from a bioformats2raw container to its first image', async () => {
    const f = fakeFetch({ [`${R}.zattrs`]: { json: { 'bioformats2raw.layout': 3 } } });
    expect(await checkLinkInBrowser(R, f.impl)).toMatchObject({ cause: 'container', suggestion: `${R}0/` });
  });

  it('names a plate', async () => {
    const f = fakeFetch({ [`${R}.zattrs`]: { json: { plate: {} } } });
    expect(await checkLinkInBrowser(R, f.impl)).toMatchObject({ cause: 'container' });
  });

  it('names a plain Zarr group', async () => {
    const f = fakeFetch({ [`${R}.zattrs`]: { json: { foo: 1 } } });
    expect(await checkLinkInBrowser(R, f.impl)).toMatchObject({ cause: 'not_multiscale' });
  });

  it('says 404 when nothing is there', async () => {
    const f = fakeFetch({});
    expect(await checkLinkInBrowser(R, f.impl)).toMatchObject({ cause: 'not_found' });
    expect(f.calls).toEqual([`${R}.zattrs`, `${R}zarr.json`, `${R}.zarray`]);
  });

  // A status that is not a 404 says nothing about the path: a 503 SlowDown,
  // a 500, a 429, or the 301 S3 sends for a bucket in another region.
  it.each([503, 500, 429, 301])('does not call a %i a 404, and hands it to the broker', async (status) => {
    const f = fakeFetch({ [`${R}.zattrs`]: status, [`${R}zarr.json`]: status });
    expect(await checkLinkInBrowser(R, f.impl)).toEqual({ ok: false, cause: 'opaque', status });
  });

  it('names the status that was not a 404 when only one read answered it', async () => {
    const f = fakeFetch({ [`${R}zarr.json`]: 503 });
    expect(await checkLinkInBrowser(R, f.impl)).toEqual({ ok: false, cause: 'opaque', status: 503 });
  });
});
