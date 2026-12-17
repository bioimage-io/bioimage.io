import { hyphaErrorText } from './hyphaErrorText';

const tb = (last: string) =>
  `Traceback (most recent call last):\n  File "x.py", line 1, in f\n    g()\n${last}\n`;

describe('hyphaErrorText', () => {
  it('keeps a service message, without its traceback or exception name', () => {
    expect(hyphaErrorText(new Error(tb('NgffSourceError: Store root is required.')))).toBe('Store root is required.');
  });
  it('maps a service that is not running', () => {
    expect(hyphaErrorText(new Error(tb("KeyError: 'Service not found'")))).toMatch(/not running/);
  });
  it('maps the login gate', () => {
    expect(hyphaErrorText(new Error(tb('PermissionError: This requires a logged-in user.')))).toBe('Log in to do this.');
  });
  it('maps a call timeout, and not a service message that mentions one', () => {
    expect(hyphaErrorText(new Error('Method call time out: probe_ngff_source'))).toMatch(/did not answer in time/);
    expect(hyphaErrorText(new Error('The store timed out after 10 s.'))).toBe('The store timed out after 10 s.');
  });
  it('maps a dropped connection', () => {
    expect(hyphaErrorText(new Error('Connection is closed'))).toMatch(/dropped/);
  });
  it('falls back on an empty error', () => {
    expect(hyphaErrorText(undefined, 'The import failed.')).toBe('The import failed.');
  });
});
