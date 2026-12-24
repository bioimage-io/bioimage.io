/**
 * Asking a service the same question until it answers, over connections that
 * come and go.
 *
 * A call on a connection that broke may never return, not even with an error.
 * So a question is put again as soon as there is another connection, and an
 * error that only says "not reachable" does not end anything.
 *
 * For questions: a call that changes something must not be made twice. The one
 * exception is an upload from a mounted folder. Asking for it again is safe,
 * because the folder's service looks up the image right before it sends it, and
 * answers with the stored one instead of replacing it.
 */

/** A failure that a new connection, or a moment, can plausibly fix. Anything else is an answer. */
export function isConnectionShapedError(err: unknown): boolean {
  const message = String((err as Error)?.message ?? err ?? '');
  return /connection is closed|websocket|not connected|timed?\s?out|timeout|service not found|not available/i.test(message);
}

export interface AskOptions {
  /** The connection of this moment. */
  server: () => unknown;
  /** True while the page is getting a new connection. That time does not count. */
  isDown: () => boolean;
  /** The one who asks is gone. The promise then never settles. */
  aborted: () => boolean;
  /** How long to go without an answer while the connection is up, the time of the questions included. */
  patienceMs?: number;
}

const LOOK_MS = 500;
const AGAIN_MS = 3000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function askUntilAnswered<T>(
  ask: (server: any) => Promise<T>,
  { server, isDown, aborted, patienceMs = 5 * 60 * 1000 }: AskOptions,
): Promise<T> {
  let silentMs = 0;
  let last: unknown = new Error('The service did not answer.');
  for (;;) {
    if (aborted()) return new Promise<T>(() => {});
    if (silentMs >= patienceMs) throw last;
    const asked = server();
    let done = false;
    const answer = ask(asked).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    // Another connection, or no patience left: either way this question is over.
    const over = (async () => {
      while (server() === asked && !aborted() && silentMs < patienceMs) {
        await sleep(LOOK_MS);
        if (done) break;
        if (!isDown()) silentMs += LOOK_MS;
      }
      return null;
    })();
    const outcome = await Promise.race([answer, over]);
    done = true;
    if (!outcome) continue;
    if ('value' in outcome) return outcome.value;
    last = outcome.error;
    // Only an error from a connection that is up is an answer.
    if (!isDown() && server() === asked && !isConnectionShapedError(last)) throw last;
    await sleep(AGAIN_MS);
    if (!isDown()) silentMs += AGAIN_MS;
  }
}
