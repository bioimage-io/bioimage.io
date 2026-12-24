import { isMissingFileError } from './Comments';

/**
 * `isMissingFileError` decides whether a comment thread that failed to load is simply not there
 * yet or could not be read, and the two outcomes are very different: an absence shows an empty
 * thread with a working composer, a failure shows neither.
 *
 * It has to decide from the message, because the artifact manager raises one error type for
 * everything. The absent-file string below is the real one, measured against the live service
 * on 2026-12-15 by calling get_file for a path the artifact does not hold.
 *
 * The cases that matter most are the NEGATIVE ones. Answering "missing" for a failure is what
 * produces an empty thread with a live Post button, and the next comment saved over everyone
 * else's. Answering "failure" for a real absence only asks the first commenter to reload.
 */

/** Verbatim shape of what the live artifact manager raises for a file it does not hold. */
const REAL_ABSENT_MESSAGE =
  "RemoteError:Traceback (most recent call last):\n" +
  '  File "/opt/venv/lib/python3.11/site-packages/aiobotocore/client.py", line 412\n' +
  'botocore.exceptions.ClientError: An error occurred (404) when calling the HeadObject ' +
  'operation: Not Found\n' +
  'During handling of the above exception, another exception occurred:\n' +
  '  File "/home/hypha/artifact.py", line 8200, in get_file\n' +
  "FileNotFoundError: File 'comments.json' does not exist in the artifact.";

describe('isMissingFileError', () => {
  it('recognises the real absent-file error from the artifact manager', () => {
    expect(isMissingFileError(new Error(REAL_ABSENT_MESSAGE))).toBe(true);
  });

  it('refuses the final line on its own, because without the status line it proves nothing', () => {
    // This case asserted TRUE in the first version of this suite, and that was the defect a
    // reviewer caught. The server raises that FileNotFoundError from inside a bare
    // `except ClientError:` around its HeadObject probe, so the tail appears for a 403 and a
    // 5xx exactly as it does for a real absence. On its own it cannot tell them apart, and
    // guessing "absent" is the guess that loses other people's comments.
    expect(
      isMissingFileError(
        new Error("FileNotFoundError: File 'comments.json' does not exist in the artifact."),
      ),
    ).toBe(false);
  });

  it('is case-insensitive, since the message is matched lowercased', () => {
    // Both halves shouted, because both halves are now required.
    expect(
      isMissingFileError(
        new Error(
          'AN ERROR OCCURRED (404) WHEN CALLING THE HEADOBJECT OPERATION: NOT FOUND. ' +
            "FILE 'COMMENTS.JSON' DOES NOT EXIST IN THE ARTIFACT.",
        ),
      ),
    ).toBe(true);
  });

  it('accepts a bare string as well as an Error', () => {
    expect(
      isMissingFileError(
        'An error occurred (404) when calling the HeadObject operation: Not Found. ' +
          "File 'x' does not exist in the artifact.",
      ),
    ).toBe(true);
  });

  // --- the cases that matter most: a NON-404 ClientError wearing the same tail ---
  //
  // The server's HeadObject probe sits in a bare `except ClientError:` that re-raises every
  // botocore client error as the same FileNotFoundError. So these messages are byte-identical
  // to a real absence apart from the status line, and reading them as "no comments yet" is
  // what would draw an empty thread with a live Post button over a thread that still exists.

  /** The real message shape with the botocore status line swapped. */
  const withStatus = (status: string, text: string) =>
    "RemoteError:Traceback (most recent call last):\n" +
    `botocore.exceptions.ClientError: An error occurred (${status}) when calling the ` +
    `HeadObject operation: ${text}\n` +
    'During handling of the above exception, another exception occurred:\n' +
    "FileNotFoundError: File 'comments.json' does not exist in the artifact.";

  it('does NOT treat a 403 from expired object-store credentials as an absence', () => {
    expect(isMissingFileError(new Error(withStatus('403', 'Forbidden')))).toBe(false);
  });

  it('does NOT treat a 500 InternalError as an absence', () => {
    expect(isMissingFileError(new Error(withStatus('500', 'Internal Server Error')))).toBe(false);
  });

  it('does NOT treat a 503 SlowDown as an absence', () => {
    expect(isMissingFileError(new Error(withStatus('503', 'Slow Down')))).toBe(false);
  });

  it('CONTROL still accepts the same shape when the status really is a 404', () => {
    // Without this, the three cases above would also pass if the matcher simply returned
    // false for everything, and the suite would say nothing about the absent path.
    expect(isMissingFileError(new Error(withStatus('404', 'Not Found')))).toBe(true);
  });

  it('accepts an explicit NoSuchKey, which is the other way S3 says not-found', () => {
    expect(isMissingFileError(new Error(withStatus('NoSuchKey', 'The key does not exist')))).toBe(
      true,
    );
  });

  // --- the negative cases, which are the ones that protect other people's comments ---

  it('does NOT treat a dropped connection as an absence', () => {
    expect(isMissingFileError(new Error('RemoteError: connection closed'))).toBe(false);
  });

  it('does NOT treat a permission error as an absence', () => {
    expect(
      isMissingFileError(new Error('PermissionError: you are not allowed to read this artifact')),
    ).toBe(false);
  });

  it('does NOT treat an RPC timeout as an absence', () => {
    expect(isMissingFileError(new Error('Timeout: the service did not respond in 30s'))).toBe(
      false,
    );
  });

  it('does NOT treat a bare 404 from somewhere else as an absence', () => {
    // A 404 alone is not enough: the artifact manager's absent-file error says so in words,
    // and a 404 can equally come from a dead endpoint, which is a failure.
    expect(isMissingFileError(new Error('Request failed with status 404'))).toBe(false);
  });

  it('does NOT treat a missing ARTIFACT as a missing file', () => {
    // A whole artifact that is gone is not "this thread has no comments yet".
    expect(
      isMissingFileError(new Error("KeyError: artifact 'bioimage-io/gone' does not exist")),
    ).toBe(false);
  });

  it('treats an empty or absent error as a failure rather than an absence', () => {
    expect(isMissingFileError(new Error(''))).toBe(false);
    expect(isMissingFileError(undefined)).toBe(false);
    expect(isMissingFileError(null)).toBe(false);
  });
});
