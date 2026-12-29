import { putBlobWithProgress, SendResult } from './uploadFileToArtifact';
import { UploadHttpError } from './uploadRetry';

let remoteFiles = 0;

/** A stretch of a file on the server, read only when it is sent. */
class Stretch {
  readonly size: number;

  constructor(readonly start: number, readonly end: number) {
    this.size = end - start;
  }

  slice(from: number, to: number): Stretch {
    return new Stretch(this.start + from, this.start + to);
  }
}

/** The most that is asked for in one request. */
const PIECE = 16 * 1024 * 1024;

/**
 * A published file as something `uploadFile` can send, for carrying it into a new version.
 *
 * Read in pieces, one after the other. EVERY request names both ends and no more than `PIECE` bytes. The
 * server that stands before some storages loads the whole answer to such a request into its memory. One
 * without an end, or over a file of 2.5 GB, takes it down for everybody. A plain request for the whole
 * file is streamed there, and cut off after a minute.
 */
export function remoteFile(size: number, address: () => Promise<string>, send = putBlobWithProgress) {
  // Never the same twice, so that a later upload does not go on with parts of this one. The published
  // file may have changed in between, at the same size.
  remoteFiles += 1;
  const body = Object.assign(new Stretch(0, size), { lastModified: `remote ${remoteFiles}` });

  const read = async ({ start, end }: Stretch, signal?: AbortSignal): Promise<Uint8Array> => {
    // Filled in place. As many small blobs the browser would keep them all, long after they were sent.
    const bytes = new Uint8Array(end - start);
    for (let at = start; at < end; at += PIECE) {
      const last = Math.min(end, at + PIECE) - 1;
      const response = await fetch(await address(), { headers: { Range: `bytes=${at}-${last}` }, signal });
      if (!response.ok) throw new UploadHttpError(response.status, 'the published file could not be read');
      // A storage that does not know ranges answers with the file from its start.
      const isPiece = response.status === 206 || (at === 0 && last === size - 1);
      const piece = isPiece ? new Uint8Array(await response.arrayBuffer()) : null;
      if (piece?.length !== last - at + 1) throw new Error(`the published file could not be read from byte ${at} on`);
      bytes.set(piece, at - start);
    }
    return bytes;
  };

  // Parts are sent side by side, but read in turn: one request at a time.
  let turn: Promise<unknown> = Promise.resolve();
  const readAndSend = async (
    url: string,
    part: Blob,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<SendResult> => {
    const mine = turn.then(() => read(part as unknown as Stretch, signal));
    turn = mine.catch(() => undefined);
    return send(url, new Blob([await mine]), onProgress, signal);
  };
  return { body: body as unknown as Blob, send: readAndSend };
}
