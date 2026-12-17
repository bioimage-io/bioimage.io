// One sentence for a failed Hypha RPC call.
//
// A Hypha error carries the remote exception's text. For a service written to
// be read (the annotation broker's NgffSourceError, for example) that text is
// already the sentence to show, so it is kept. What is NOT written to be read
// is the transport's own vocabulary: a Python traceback in front of the
// message, `KeyError: 'Service not found'` when a service is down, a call
// timeout, a dropped websocket. Those are mapped to a sentence that says what
// happened and what to do. Anything not recognised passes through unchanged,
// so a specific message is never replaced by a generic one.

const TRACEBACK = 'Traceback (most recent call last)';

/** The last non-empty line of a traceback, or the whole text otherwise. */
function lastLine(raw: string): string {
  if (!raw.includes(TRACEBACK)) return raw;
  const lines = raw.split('\n').filter((line) => line.trim());
  return (lines[lines.length - 1] ?? raw).trim();
}

/** `ValueError: text` -> `text`. */
function withoutExceptionName(line: string): string {
  return line.replace(/^[A-Za-z_][A-Za-z0-9_.]*(Error|Exception):\s*/, '');
}

/**
 * Transport texts, matched on the line BEFORE its exception name is removed,
 * because the name is part of what identifies them. Anchored where possible,
 * so a service message that merely mentions a timeout keeps its own words.
 */
const KNOWN: { test: RegExp; text: string }[] = [
  { test: /Service not found/i, text: 'The service is not running right now. Try again in a minute.' },
  { test: /requires a logged-in user/i, text: 'Log in to do this.' },
  { test: /^(Method call time ?out|TimeoutError\b)/i, text: 'The server did not answer in time. Try again.' },
  {
    test: /^(Error:\s*)?(Connection (is )?closed|WebSocket is (not open|closed))/i,
    text: 'The connection to the server dropped. Try again.',
  },
];

export function hyphaErrorText(err: unknown, fallback = 'Something went wrong.'): string {
  const raw = String((err as Error)?.message ?? err ?? '').trim();
  if (!raw) return fallback;
  const line = lastLine(raw);
  const known = KNOWN.find((k) => k.test.test(line));
  if (known) return known.text;
  return withoutExceptionName(line) || fallback;
}
