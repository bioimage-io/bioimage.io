// Uploading one file: the URL is re-signed when it expires, the body is handed over unchanged,
// and a failure that cannot succeed is not retried.
//
// WHAT THIS CANNOT SEE: the XHR itself. `putBlobWithProgress` needs a real XMLHttpRequest, and
// jsdom's is not the browser's. The send function is injectable for exactly that reason, so what
// is covered here is the decision-making around the request. The request's own correctness, that
// it streams a File from disk rather than buffering it and that it attaches its handlers before
// sending, is covered by reading it, and is recorded as such on the row rather than claimed here.
import {
  uploadOneFile,
  describeAttemptFailure,
  ArtifactPutter,
} from './uploadFileToArtifact';
import { UploadHttpError, UploadAbortedError, AttemptFailure } from './uploadRetry';

/** An artifact manager that hands out a different URL each time it is asked. */
const putter = () => {
  const urls: string[] = [];
  const manager: ArtifactPutter = {
    put_file: async (config) => {
      const url = `https://s3.example/signed/${urls.length}?path=${config.file_path}`;
      urls.push(url);
      return url;
    },
  };
  return { manager, urls };
};

const body = new Blob(['weights'], { type: 'application/octet-stream' });
const putConfig = { artifact_id: 'ws/model', file_path: 'weights.pt', _rkwargs: true };

// No real waiting anywhere: the retry helper takes its sleep as a parameter.
const noSleep = async () => {};

describe('uploadOneFile', () => {
  it('sends the body to the signed url and stops when it succeeds', async () => {
    const { manager, urls } = putter();
    const sent: Array<{ url: string; body: Blob }> = [];

    await uploadOneFile({
      artifactManager: manager,
      putConfig,
      body,
      send: async (url, sentBody) => { sent.push({ url, body: sentBody }); return {}; },
      retry: { sleep: noSleep },
    });

    expect(urls).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(urls[0]);
    // The SAME object, not a copy. Copying a 1 GB File into a Blob would read it into the tab.
    expect(sent[0].body).toBe(body);
  });

  it('signs a fresh url when the old one has expired, and sends to the new one', async () => {
    // 403 is how S3 reports an expired presigned URL, and retrying the dead URL cannot work.
    const { manager, urls } = putter();
    const sentTo: string[] = [];
    let attempt = 0;

    await uploadOneFile({
      artifactManager: manager,
      putConfig,
      body,
      send: async (url) => {
        sentTo.push(url);
        attempt += 1;
        if (attempt === 1) throw new UploadHttpError(403);
        return {};
      },
      retry: { sleep: noSleep },
    });

    expect(urls).toHaveLength(2);
    expect(sentTo).toEqual([urls[0], urls[1]]);
    expect(sentTo[0]).not.toBe(sentTo[1]);
  });

  it('retries a dropped connection without asking for a new url', async () => {
    const { manager, urls } = putter();
    let attempt = 0;

    await uploadOneFile({
      artifactManager: manager,
      putConfig,
      body,
      send: async () => {
        attempt += 1;
        if (attempt < 3) throw new UploadHttpError(0, 'network error during upload');
        return {};
      },
      retry: { sleep: noSleep },
    });

    expect(attempt).toBe(3);
    // One signature, reused: a transient failure has not invalidated it.
    expect(urls).toHaveLength(1);
  });

  it('gives up at once on a failure that can never succeed', async () => {
    const { manager } = putter();
    let attempt = 0;

    await expect(uploadOneFile({
      artifactManager: manager,
      putConfig,
      body,
      send: async () => { attempt += 1; throw new UploadHttpError(404); },
      retry: { sleep: noSleep },
    })).rejects.toBeInstanceOf(UploadHttpError);

    // 404 is NoSuchUpload. Spending the budget on it is time taken from a failure that could
    // have recovered.
    expect(attempt).toBe(1);
  });

  it('reports a cancellation as a cancellation, not as a failure', async () => {
    const { manager } = putter();
    const controller = new AbortController();

    await expect(uploadOneFile({
      artifactManager: manager,
      putConfig,
      body,
      signal: controller.signal,
      send: async () => {
        controller.abort();
        throw new DOMException('upload cancelled', 'AbortError');
      },
      retry: { sleep: noSleep },
    })).rejects.toBeInstanceOf(UploadAbortedError);
  });

  it('tells the caller about every attempt, retried or not', async () => {
    const { manager } = putter();
    const failures: AttemptFailure[] = [];
    let attempt = 0;

    await uploadOneFile({
      artifactManager: manager,
      putConfig,
      body,
      onFailure: (failure) => failures.push(failure),
      send: async () => {
        attempt += 1;
        if (attempt === 1) throw new UploadHttpError(500);
        return {};
      },
      retry: { sleep: noSleep },
    });

    expect(failures).toHaveLength(1);
    expect(failures[0].kind).toBe('retryable');
    expect(failures[0].willRetry).toBe(true);
    expect(failures[0].delayMs).toBeGreaterThan(0);
  });

  it('runs out of attempts rather than retrying for ever', async () => {
    const { manager } = putter();
    let attempt = 0;

    await expect(uploadOneFile({
      artifactManager: manager,
      putConfig,
      body,
      send: async () => { attempt += 1; throw new UploadHttpError(500); },
      retry: { maxAttempts: 3, sleep: noSleep },
    })).rejects.toBeInstanceOf(UploadHttpError);

    expect(attempt).toBe(3);
  });

  // The ETag is unreadable in a browser today, so these two cases are the only thing standing
  // between the checksum path and code nobody has ever executed.
  it('hands the server checksum back to the caller when the response carried one', async () => {
    const { manager } = putter();

    const result = await uploadOneFile({
      artifactManager: manager,
      putConfig,
      body,
      send: async () => ({ etag: '"f99b39aa4f4d46fda749b96b88ec410f"' }),
      retry: { sleep: noSleep },
    });

    expect(result.etag).toBe('"f99b39aa4f4d46fda749b96b88ec410f"');
  });

  it('reports the checksum of the attempt that succeeded, not of one that failed', async () => {
    const { manager } = putter();
    let attempt = 0;

    const result = await uploadOneFile({
      artifactManager: manager,
      putConfig,
      body,
      send: async () => {
        attempt += 1;
        if (attempt === 1) throw new UploadHttpError(500);
        return { etag: `"etag-from-attempt-${attempt}"` };
      },
      retry: { sleep: noSleep },
    });

    expect(attempt).toBe(2);
    expect(result.etag).toBe('"etag-from-attempt-2"');
  });

  it('says nothing about a checksum when the response had none', async () => {
    const { manager } = putter();

    const result = await uploadOneFile({
      artifactManager: manager,
      putConfig,
      body,
      send: async () => ({}),
      retry: { sleep: noSleep },
    });

    expect(result.etag).toBeUndefined();
  });
});

describe('describeAttemptFailure', () => {
  const failure = (over: Partial<AttemptFailure>): AttemptFailure => ({
    attempt: 1, kind: 'retryable', error: new Error('x'), willRetry: true, delayMs: 2000, ...over,
  });

  it('names the file and when the next attempt is', () => {
    const text = describeAttemptFailure('weights.pt', failure({}));
    expect(text).toContain('weights.pt');
    expect(text).toContain('Retrying in 2s');
    expect(text).toContain('attempt 2');
  });

  it('names the status the server gave, rather than blaming the network for it', () => {
    // A 503 is the service declining for now. Calling that a dropped connection sends a
    // contributor to check their wifi while the server is the thing that is busy.
    const text = describeAttemptFailure('weights.pt', {
      attempt: 1, kind: 'retryable', error: new UploadHttpError(503), willRetry: true, delayMs: 1000,
    });
    expect(text).toContain('the server answered 503');
    expect(text).not.toContain('the connection dropped');
  });

  it('still says the connection dropped when the browser really means that', () => {
    // Status 0 is how a browser reports a dropped connection, and it is the one case where the
    // old wording was right.
    const text = describeAttemptFailure('weights.pt', {
      attempt: 1, kind: 'retryable', error: new UploadHttpError(0, 'network error during upload'),
      willRetry: true, delayMs: 1000,
    });
    expect(text).toContain('the connection dropped');
  });

  it('does not guess at a cause it was not given', () => {
    const text = describeAttemptFailure('weights.pt', {
      attempt: 1, kind: 'retryable', error: new Error('something else'), willRetry: true, delayMs: 1000,
    });
    expect(text).toContain('the reason is not known');
  });

  it('says the link expired when that is what happened', () => {
    expect(describeAttemptFailure('weights.pt', failure({ kind: 'refresh' })))
      .toContain('the upload link expired');
  });

  it('does not promise a retry that is not coming', () => {
    const text = describeAttemptFailure('weights.pt', failure({ willRetry: false, delayMs: 0 }));
    expect(text).not.toMatch(/Retrying/i);
    expect(text).toContain('failed');
  });

  it('never says it will retry in 0s', () => {
    // A sub-second backoff rounds to zero, and "Retrying in 0s" reads as a bug.
    expect(describeAttemptFailure('weights.pt', failure({ delayMs: 250 })))
      .toContain('Retrying in 1s');
  });

  it('follows the punctuation rules for copy a contributor sees', () => {
    const texts = [
      describeAttemptFailure('weights.pt', failure({})),
      describeAttemptFailure('weights.pt', failure({ kind: 'refresh' })),
      describeAttemptFailure('weights.pt', failure({ willRetry: false })),
    ];
    for (const text of texts) {
      expect(text).not.toMatch(/[—–]/);
      expect(text).not.toContain(';');
    }
  });
});
