import { isRuntimeStartingError } from './runnerErrors';

/**
 * The words for "nobody answers just now". This is never shown as an error: it says nothing about the model,
 * and it passes by itself.
 */
export const FORMAT_VALIDATION_AWAY =
  'Format validation is temporarily unavailable and will be back soon. Please check again later.';
export const MODEL_TESTING_AWAY =
  'Model testing is temporarily unavailable and will be back soon. Please check again later.';
/** The service answers and has no such run, after a restart for example. */
export const TEST_RUN_GONE = 'This test run is no longer there, so it has no result. Please start a new one.';
/** The run could not be asked about, for a reason that says nothing of the run. */
export const TEST_RUN_OUT_OF_SIGHT =
  'This test run cannot be followed right now. It may still be running, and you can pick it up again with Resume test.';
export const MODEL_RUN_AWAY =
  'Running models is temporarily unavailable and will be back soon. Please check again later.';

/** Thrown where there is no service to send the request to. */
export class ServiceAwayError extends Error {
  constructor() {
    super('No service answers.');
    this.name = 'ServiceAwayError';
    // Lost otherwise for a class that extends a built-in one, compiled to ES5.
    Object.setPrototypeOf(this, ServiceAwayError.prototype);
  }
}

/** An error that came inside an answer. Somebody was there, so whatever it says is about the run. */
export class AnsweredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnsweredError';
    Object.setPrototypeOf(this, AnsweredError.prototype);
  }
}

/** What went wrong, without the class of the error. From a traceback that is its last line. */
const reasonOf = (text: string): string => {
  const lines = text.trim().split('\n').filter((line) => line.trim());
  const line = /^traceback/i.test(lines[0] ?? '') ? lines[lines.length - 1] : lines[0] ?? '';
  return line.trim().replace(/^[\w.]*(error|exception):\s*/i, '').replace(/^['"]/, '');
};

// An error of the other side begins like this. That is the service, or the server in between, which says one of
// these when the service is not there. The words of a service may be alike, so nothing looser counts.
const FROM_THE_OTHER_SIDE = /^RemoteError:?\s*/i;
const NONE_THERE = [
  /^service not (found|available)\b/i,
  /^(target )?peer \S+ is not connected/i,
  /^client (\S+ )?(not connected|not found|is not connected|disconnected)/i,
  // It was started anew, and what the page holds of it is worth nothing. Looking for it again gives a new one.
  /^(method expired or not found|method not found|session not found)/i,
];
// What this side of the connection says. Matched from its beginning: a model may well fail with
// "Graph disconnected" or with a refused download.
const NOBODY = [
  ...NONE_THERE,
  /^(method call|request|connection|websocket)\b.{0,40}time(d)?[ -]?out/i,
  /^(the )?(webrtc |websocket )?connection (is |was |has been )?(closed|lost|reset|failed)/i,
  /^websocket\b/i,
  /^(the )?(client|connection|websocket)\b.{0,40}(not |dis)connected/i,
  /^session does not exist/i,
  /^(failed to fetch|load failed|networkerror)/i,
];

const textOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** True when the request met nobody, so there is no verdict on the model. */
export const isServiceAway = (error: unknown): boolean => {
  if (error instanceof ServiceAwayError || isRuntimeStartingError(error)) return true;
  if (error instanceof AnsweredError) return false;
  const text = textOf(error);
  return FROM_THE_OTHER_SIDE.test(text)
    ? NONE_THERE.some((pattern) => pattern.test(reasonOf(text.replace(FROM_THE_OTHER_SIDE, ''))))
    : NOBODY.some((pattern) => pattern.test(text));
};

/** True when the service says that it does not have this run. Only then is there nothing to come back to. */
export const isUnknownRun = (error: unknown): boolean => /unknown (test_run_id|request_id)/i.test(textOf(error));
