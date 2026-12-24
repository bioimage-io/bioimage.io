/**
 * A real HTTP server that accepts the uploads the page sends, so the browser evidence exercises a
 * real XMLHttpRequest over a real socket.
 *
 * WHY NOT page.route. Intercepting the PUT in Playwright would mean the request body never leaves
 * the browser, and the two things most worth proving are exactly the things that would disappear:
 * that a gigabyte is streamed from disk instead of being read into the tab, and that progress
 * events arrive as the bytes go out. A route handler also has to buffer the body to inspect it,
 * which on a gigabyte is its own problem. So the page talks to this instead, and every byte is
 * really sent and really counted.
 *
 * It is told how to behave by the URL it is asked for, because the page chooses the URL through
 * the artifact manager's put_file and that is the one knob a test has over it:
 *
 *   PUT /ok/<path>          take everything, report the byte count
 *   PUT /flaky/<n>/<path>   destroy the connection mid-body on the first n attempts, then succeed
 *   PUT /fail/<path>        refuse every attempt with a 500
 *   PUT /truncate/<path>    take everything but record only half of it, which is what an upload
 *                           that was cut off looks like from the outside: a 200 and a short object
 *   GET /__record           what the server currently holds, as the artifact listing would say it
 *
 * The record is keyed by <path>, so the fake list_files can answer from it without the test having
 * to pass sizes around.
 */
import { createServer, IncomingMessage, ServerResponse, Server } from 'http';
import { createHash } from 'crypto';
import { AddressInfo } from 'net';

export interface SinkEntry {
  name: string;
  size: number;
  type: 'file';
  /** The md5 of what was actually received. Not served as a header, see below. */
  md5: string;
  sha256: string;
  /** The bytes, for a file of up to a megabyte. */
  bytes?: Buffer;
}

export interface UploadSink {
  url: string;
  /** Every request the server saw, in order, including the ones it refused. */
  attempts: Array<{ method: string; path: string; outcome: string; bytes: number }>;
  record(): SinkEntry[];
  reset(): void;
  close(): Promise<void>;
}

/**
 * The ETag is not among them, so the page sends every file as one request. Uploads in parts have
 * unit tests of their own.
 */
const EXPOSED_HEADERS = 'Inference-Header-Content-Length, Accept-Encoding, Range, Origin, Content-Type';

function cors(res: ServerResponse, origin: string | undefined) {
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, PUT, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Expose-Headers', EXPOSED_HEADERS);
}

export async function startUploadSink(): Promise<UploadSink> {
  const stored = new Map<string, SinkEntry>();
  const attempts: UploadSink['attempts'] = [];
  const flakyCount = new Map<string, number>();

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const origin = req.headers.origin;
    const url = req.url || '/';

    if (req.method === 'OPTIONS') {
      cors(res, origin);
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method === 'GET' && url.startsWith('/__record')) {
      cors(res, origin);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify([...stored.values()].map(({ bytes, ...entry }) => entry)));
      return;
    }

    if (req.method !== 'PUT') {
      cors(res, origin);
      res.statusCode = 405;
      res.end();
      return;
    }

    // /mode/rest-of-path, with /flaky taking a count as its own segment.
    const segments = url.replace(/^\//, '').split('/');
    const mode = segments[0];
    const failuresWanted = mode === 'flaky' ? Number(segments[1]) : 0;
    const path = decodeURIComponent(
      (mode === 'flaky' ? segments.slice(2) : segments.slice(1)).join('/'),
    );

    if (mode === 'fail') {
      // Read and discard, then refuse. Answering before the body is sent would make the browser
      // report a different error than a server that failed after accepting the upload.
      let bytes = 0;
      req.on('data', (chunk) => { bytes += chunk.length; });
      req.on('end', () => {
        attempts.push({ method: 'PUT', path, outcome: '500', bytes });
        cors(res, origin);
        res.statusCode = 500;
        res.end('refused on purpose');
      });
      return;
    }

    if (mode === 'flaky') {
      const seen = flakyCount.get(path) || 0;
      if (seen < failuresWanted) {
        flakyCount.set(path, seen + 1);
        // A 503, NOT a destroyed socket.
        //
        // Destroying the socket part way through the body was the obvious way to simulate an
        // interrupted upload, and it is useless here: Chromium retries a PUT whose connection
        // dropped before any response, all by itself, at the network layer. Measured on this
        // sink, that produced exactly what a working application retry produces, two PUTs with
        // the second succeeding, while the page itself never saw an error and never said a word.
        // A test built on it would have passed without the application's retry existing at all.
        //
        // A 503 after the body has been read is a failure XHR actually reports, so the retry it
        // provokes is the one in this repository.
        let bytes = 0;
        req.on('data', (chunk) => { bytes += chunk.length; });
        req.on('end', () => {
          attempts.push({ method: 'PUT', path, outcome: '503', bytes });
          cors(res, origin);
          res.statusCode = 503;
          res.end('transient');
        });
        req.on('error', () => { /* a client that went away mid-upload */ });
        return;
      }
    }

    const hash = createHash('md5');
    const sha = createHash('sha256');
    const chunks: Buffer[] = [];
    let received = 0;
    req.on('data', (chunk) => {
      received += chunk.length;
      hash.update(chunk);
      sha.update(chunk);
      if (received <= 1024 * 1024) chunks.push(chunk);
    });
    req.on('end', () => {
      // A truncated upload from the outside: the request succeeded and the object is short.
      const recorded = mode === 'truncate' ? Math.floor(received / 2) : received;
      stored.set(path, {
        name: path,
        size: recorded,
        type: 'file',
        md5: hash.digest('hex'),
        sha256: sha.digest('hex'),
        bytes: received <= 1024 * 1024 ? Buffer.concat(chunks) : undefined,
      });
      attempts.push({ method: 'PUT', path, outcome: '200', bytes: received });
      cors(res, origin);
      res.setHeader('ETag', `"${stored.get(path)!.md5}"`);
      res.statusCode = 200;
      res.end();
    });
    req.on('error', () => { /* a client that went away mid-upload */ });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}`,
    attempts,
    record: () => [...stored.values()],
    reset: () => {
      stored.clear();
      flakyCount.clear();
      attempts.length = 0;
    },
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); }),
  };
}
