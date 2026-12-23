import fs from 'fs';
import path from 'path';
import { classifyBrokerError, isPermissionRefusal, logBrokerFailure } from './brokerApi';
import { imageLoadBanner } from './imageLoadBanner';

/**
 * ONE answer in the tree to "is this broker error a refusal".
 *
 * The messages below were measured against the live broker (annotation-broker
 * 0.14.0) and are quoted verbatim, wrapped the way hypha-rpc delivers them: a
 * RemoteError whose text is the server traceback, ending in the exception.
 */
const remote = (last: string) =>
  `RemoteError: Traceback (most recent call last):\n  File "/tmp/ray/session_x/runtime_resources/broker.py", line 282, in _require_role\n${last}`;

// Measured: anonymous, get_dataset_index and get_image_url on a private dataset.
const ROLE_REFUSAL = remote(
  "PermissionError: User 'anonymous' has role 'none' on 'bioimage-io/annotation-1a00ef36b34-2824'; 'public' or higher is required.",
);
// Measured: get_image_url with a screening token the broker does not know.
const SCREENING_REFUSAL = remote(
  'PermissionError: screening_unknown: This screening link is not recognised. It may have been mistyped, or it may never have existed.',
);

describe('the one refusal predicate', () => {
  it('recognises the role-check refusal', () => {
    expect(isPermissionRefusal(ROLE_REFUSAL)).toBe(true);
    expect(classifyBrokerError(new Error(ROLE_REFUSAL))).toBe('permission-denied');
  });

  it('recognises a screening-link refusal, which has no "or higher is required"', () => {
    // The shape the old shared classifier missed: it called this `unknown`.
    expect(isPermissionRefusal(SCREENING_REFUSAL)).toBe(true);
    expect(classifyBrokerError(new Error(SCREENING_REFUSAL))).toBe('permission-denied');
  });

  it('is not case-sensitive about the role-check sentence', () => {
    expect(isPermissionRefusal("PermissionError: ... 'annotator' Or Higher Is Required.")).toBe(true);
  });

  it('does not call every PermissionError a refusal (control)', () => {
    // A server-side filesystem error says PermissionError too, and is not about the visitor.
    const fsError = remote("PermissionError: [Errno 13] Permission denied: '/tmp/ray/cache/x.npz'");
    expect(isPermissionRefusal(fsError)).toBe(false);
    expect(classifyBrokerError(new Error(fsError))).toBe('unknown');
    // A screening code that refuses an ACTION, not access.
    expect(isPermissionRefusal('PermissionError: screening_no_label: ...')).toBe(false);
    expect(isPermissionRefusal('Something else went wrong')).toBe(false);
  });

  it('makes a refused image load raise the access card for both shapes', () => {
    expect(imageLoadBanner(new Error(ROLE_REFUSAL)).deniesAccess).toBe(true);
    expect(imageLoadBanner(new Error(SCREENING_REFUSAL)).deniesAccess).toBe(true);
  });

  it('leaves the annotate page with no predicate of its own', () => {
    // A source check on purpose: the defect was a SECOND predicate existing,
    // which no render can see.
    const page = fs.readFileSync(path.join(__dirname, '../../pages/AnnotatePage.tsx'), 'utf8');
    expect(page).not.toMatch(/\/PermissionError\/i\.test/);
    expect(page).not.toMatch(/\/or higher is required\/i?\.test/);
    expect(page).not.toMatch(/includes\('or higher is required'\)/);
    expect((page.match(/isPermissionRefusal\(/g) || []).length).toBe(3);
  });
});

describe('logging a failed broker call', () => {
  const capture = (err: unknown, level?: 'warn') => {
    const lines: unknown[][] = [];
    const spies = (['info', 'warn', 'error'] as const).map((l) =>
      jest.spyOn(console, l).mockImplementation((...a: unknown[]) => { lines.push([l, ...a]); }));
    logBrokerFailure('[Page] read failed', err, level);
    spies.forEach((s) => s.mockRestore());
    return lines;
  };

  it('gives a refusal one short line, without the traceback in it', () => {
    const err = new Error("RemoteError: Traceback (most recent call last):\nPermissionError: User 'anonymous' has role 'none' on 'x'; 'public' or higher is required.");
    expect(capture(err)).toEqual([['info', '[Page] read failed: refused, this visitor may not do this here']]);
  });

  it('logs anything else whole, at the level asked for', () => {
    const err = new Error('Traceback: storage is down');
    expect(capture(err)).toEqual([['error', '[Page] read failed:', err]]);
    expect(capture(err, 'warn')).toEqual([['warn', '[Page] read failed:', err]]);
  });
});

describe('the annotate page', () => {
  const page = fs.readFileSync(path.join(__dirname, '../../pages/AnnotatePage.tsx'), 'utf8');

  it('logs both later reads of a refused visitor that way: the linked image, and the return to the tab', () => {
    expect(page).toMatch(/logBrokerFailure\('\[AnnotatePage\] loadImageByStem failed', err\)/);
    expect(page).toMatch(/logBrokerFailure\('\[AnnotatePage\] Silent index refetch[^']*', err, 'warn'\)/);
  });
});
