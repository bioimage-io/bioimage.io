import { useEffect, useState } from 'react';

// The start script for SLURM reads the same line of the same file. A browser may
// not read the image registry itself: ghcr.io sends no Access-Control-Allow-Origin.
export const WORKER_VERSION_URL =
  'https://raw.githubusercontent.com/aicell-lab/bioengine/main/pyproject.toml';

/** The `version` of a pyproject.toml, or null when it is not a plain release such as 1.2.3. */
export const parseWorkerVersion = (toml: string): string | null =>
  toml.match(/^version\s*=\s*"(\d+\.\d+\.\d+)"\s*$/m)?.[1] ?? null;

const isNewer = (a: string, b: string): boolean => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
};

/**
 * The newest worker release, so that the setup page does not grow old with each one.
 *
 * `fallback` is shown until the answer is there, and stays when GitHub cannot be
 * reached, answers with something else, or names an older release.
 */
export const useNewestWorkerVersion = (fallback: string): string => {
  const [version, setVersion] = useState(fallback);
  useEffect(() => {
    const abort = new AbortController();
    (async () => {
      try {
        const reply = await fetch(WORKER_VERSION_URL, { signal: abort.signal });
        const newest = reply.ok ? parseWorkerVersion(await reply.text()) : null;
        if (newest && isNewer(newest, fallback) && !abort.signal.aborted) setVersion(newest);
      } catch {
        // The fallback stays: a release that was the newest when the page was built.
      }
    })();
    return () => abort.abort();
  }, [fallback]);
  return version;
};
