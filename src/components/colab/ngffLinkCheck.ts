// What the browser can find out about a pasted OME-Zarr link before the broker
// is asked.
//
// The broker's probe stays the authority: it checks CORS against this page's
// origin, which browser code cannot observe (a CORS rejection reaches JS as a
// bare TypeError), and it reads a chunk. What the browser CAN tell apart is
// the answer to one metadata read, and every case below is one a person
// pasting a link gets wrong in a way worth naming: the address of an array
// instead of its group, a bioformats2raw container instead of the image in
// it, a private bucket, a typo. Saying which one costs one to three small
// requests, and needs no login.
//
// When the browser's read fails with no detail, the result is `opaque` and the
// caller asks the broker, whose message says whether it was CORS or an
// unreachable host.

export type LinkCheck =
  | { ok: true; format: 'zarr-v2' | 'zarr-v3' }
  /**
   * The browser could not judge the address: CORS hid the answer, or the
   * server answered something other than 200, 401, 403 or 404 (`status`), a
   * 5xx or an S3 redirect, say. The broker is asked instead.
   */
  | { ok: false; cause: 'opaque'; status?: number }
  | {
      ok: false;
      cause: 'denied' | 'not_found' | 'array_not_group' | 'container' | 'not_multiscale';
      message: string;
      /** A better address to try, when there is one. */
      suggestion?: string;
    };

/** Path segments a pasted link may end in that name a file, not the group. */
const METADATA_FILE = /\/(\.zattrs|\.zgroup|\.zarray|zarr\.json)$/;

/**
 * The http(s) store root for what was pasted, with exactly one trailing slash.
 *
 * `s3://bucket/key` becomes the bucket's virtual-hosted address, which S3
 * routes to the bucket's own region, so no region has to be known. A bucket
 * whose name holds a dot cannot use it (the wildcard TLS certificate covers
 * one label), so that one takes the path-style address. `gs://` maps to the
 * public Google Cloud Storage host. A link to a metadata FILE is trimmed to
 * the group that holds it. Anything else is returned trimmed, so the broker
 * still gives its own reason for a value this does not understand.
 *
 * A path-style `https://s3.amazonaws.com/<bucket>/...` address is moved to the
 * same virtual-hosted address. The path-style host answers only for buckets
 * in us-east-1: for any other region it sends a 301 with no CORS headers,
 * which a browser cannot read and the broker reports as a body that "is not
 * JSON", neither of which says what to fix. A dotted bucket keeps the
 * path-style address, for the certificate reason above.
 */
const PATH_STYLE_S3 = /^https?:\/\/s3\.amazonaws\.com\/([^/.]+)(?:\/(.*))?$/i;

export function toStoreUrl(input: string): string {
  let url = input.trim();
  if (!url) return '';
  const s3 = /^s3:\/\/([^/]+)\/?(.*)$/i.exec(url);
  const gs = /^gs:\/\/([^/]+)\/?(.*)$/i.exec(url);
  if (s3) {
    const [, bucket, key] = s3;
    url = bucket.includes('.')
      ? `https://s3.amazonaws.com/${bucket}/${key}`
      : `https://${bucket}.s3.amazonaws.com/${key}`;
  } else if (gs) {
    url = `https://storage.googleapis.com/${gs[1]}/${gs[2]}`;
  } else {
    const pathStyle = PATH_STYLE_S3.exec(url);
    if (pathStyle) url = `https://${pathStyle[1]}.s3.amazonaws.com/${pathStyle[2] ?? ''}`;
  }
  if (!/^https?:\/\//i.test(url) || /[?#]/.test(url)) return url;
  url = url.replace(/\/+$/, '').replace(METADATA_FILE, '');
  return `${url}/`;
}

/** True when `toStoreUrl` turned the input into a different address. */
export function isTranslated(input: string): boolean {
  const t = input.trim();
  return /^(s3|gs):\/\//i.test(t) || PATH_STYLE_S3.test(t);
}

function parentOf(root: string): string {
  return root.replace(/[^/]+\/$/, '');
}

function hasMultiscales(attrs: any): boolean {
  return Array.isArray(attrs?.multiscales) || Array.isArray(attrs?.ome?.multiscales);
}

type Read = { status: number; json: any } | 'opaque';

async function read(fetchImpl: typeof fetch, url: string, signal?: AbortSignal): Promise<Read> {
  let res: Response;
  try {
    res = await fetchImpl(url, { signal, credentials: 'omit' });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    return 'opaque';
  }
  if (!res.ok) return { status: res.status, json: null };
  try {
    return { status: res.status, json: await res.json() };
  } catch {
    return { status: res.status, json: null };
  }
}

const DENIED =
  'The server refused to read this address (403). The data may be private, or, on S3, the path may not exist. Check the path.';

/**
 * Read the group's metadata the way a viewer will, and name what is wrong.
 * `root` is the value `toStoreUrl` returned.
 */
export async function checkLinkInBrowser(
  root: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<LinkCheck> {
  const v2 = await read(fetchImpl, `${root}.zattrs`, signal);
  if (v2 === 'opaque') return { ok: false, cause: 'opaque' };
  if (v2.status === 200) return judgeAttrs(root, v2.json, 'zarr-v2');

  const v3 = await read(fetchImpl, `${root}zarr.json`, signal);
  if (v3 === 'opaque') return { ok: false, cause: 'opaque' };
  if (v3.status === 200) {
    if (v3.json?.node_type === 'array') return arrayNotGroup(root);
    return judgeAttrs(root, v3.json?.attributes, 'zarr-v3');
  }

  if (v2.status === 401 || v2.status === 403 || v3.status === 401 || v3.status === 403) {
    return { ok: false, cause: 'denied', message: DENIED };
  }

  // Only a real 404 on both group files means nothing is there. Any other
  // status (a 503 SlowDown, a 301 for a bucket in another region) says
  // nothing about the path, so it is not named as one.
  if (v2.status !== 404 || v3.status !== 404) {
    return { ok: false, cause: 'opaque', status: v2.status !== 404 ? v2.status : v3.status };
  }

  // Neither group file exists. One more read tells "this is an array" apart
  // from "nothing is here", which is the commonest wrong paste.
  const arr = await read(fetchImpl, `${root}.zarray`, signal);
  if (arr !== 'opaque' && arr.status === 200) return arrayNotGroup(root);
  return {
    ok: false,
    cause: 'not_found',
    message: 'Nothing found at this address (404). Check the path.',
  };
}

function arrayNotGroup(root: string): LinkCheck {
  const parent = parentOf(root);
  return {
    ok: false,
    cause: 'array_not_group',
    message: 'This is one resolution level, not the image.',
    suggestion: parent,
  };
}

function judgeAttrs(root: string, attrs: any, format: 'zarr-v2' | 'zarr-v3'): LinkCheck {
  if (hasMultiscales(attrs)) return { ok: true, format };
  if (attrs?.['bioformats2raw.layout'] !== undefined || attrs?.ome?.['bioformats2raw.layout'] !== undefined) {
    return {
      ok: false,
      cause: 'container',
      message: 'This folder holds several images, not one.',
      suggestion: `${root}0/`,
    };
  }
  if (attrs?.plate || attrs?.ome?.plate || attrs?.well || attrs?.ome?.well) {
    return {
      ok: false,
      cause: 'container',
      message: 'This is a plate or well. Link one field of view inside it.',
    };
  }
  return {
    ok: false,
    cause: 'not_multiscale',
    message: 'This is a Zarr group, but not an OME-Zarr image (no multiscales).',
  };
}
