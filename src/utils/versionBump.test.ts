import { isBumpable, nextMajorVersion, withVersion } from './versionBump';

/**
 * These are the cases that decide whether a user's published version number survives a publish,
 * so each one asserts what the function RETURNS and, where it matters, that it does not return
 * something plausible instead. The refusals are tested as carefully as the successes: a wrong
 * bump renames a published identifier, and nothing downstream can tell that happened.
 */
describe('isBumpable', () => {
  it.each(['1', '1.2', '1.0.0', '0.1.0', '10.20.30'])('accepts %s', (v) => {
    expect(isBumpable(v)).toBe(true);
  });

  it.each(['', '   ', 'v1', '1.0-beta', '2024.03rc1', '1.', '.1', '1..2', 'latest'])(
    'refuses %p', (v) => {
      expect(isBumpable(v)).toBe(false);
    },
  );

  it('refuses null and undefined rather than throwing', () => {
    expect(isBumpable(null)).toBe(false);
    expect(isBumpable(undefined)).toBe(false);
  });
});

describe('nextMajorVersion', () => {
  it.each([['1.4.2', '2.0.0'], ['0.1.0', '1.0.0'], ['1', '2.0.0'], ['1.2', '2.0.0'], ['10.0.1', '11.0.0']])('%s gives %s', (now, next) => {
    expect(nextMajorVersion(now)).toBe(next);
  });
  it('comes after every version the model has', () => {
    expect(nextMajorVersion('1.0.0', ['3.1.0', 'v7', '', null, undefined])).toBe('4.0.0');
  });
  it('makes none up when the version is no plain number', () => {
    ['v1', '1.0-beta', '', undefined].forEach((version) => expect(nextMajorVersion(version)).toBeNull());
  });
});

describe('withVersion', () => {
  it('replaces the version line and leaves every other byte alone', () => {
    const before = ['name: My Model', 'version: 1.0.0', 'description: hello'].join('\n');
    expect(withVersion(before, '1.0.1')).toBe(
      ['name: My Model', 'version: 1.0.1', 'description: hello'].join('\n'),
    );
  });

  it('keeps a trailing comment on the version line', () => {
    expect(withVersion('version: 1.0.0  # keep me', '1.0.1')).toBe('version: 1.0.1  # keep me');
  });

  it('leaves a NESTED version field alone', () => {
    // The thing this must not do: a `version` under weights is not the model's version, and
    // rewriting it would change what the descriptor says about the weights format.
    const before = [
      'name: My Model',
      'version: 1.0.0',
      'weights:',
      '  pytorch_state_dict:',
      '    version: 3',
    ].join('\n');
    const after = withVersion(before, '1.0.1');
    expect(after).toContain('version: 1.0.1');
    expect(after).toContain('    version: 3');
  });

  it('refuses a descriptor with no top-level version', () => {
    expect(withVersion('name: My Model\ndescription: hello', '1.0.1')).toBeNull();
  });

  it('refuses a descriptor with TWO top-level version lines', () => {
    // Ambiguous, so writing either one back would be a coin flip on the user's file.
    expect(withVersion('version: 1\nname: x\nversion: 2', '3')).toBeNull();
  });

  it('does not touch a line that merely mentions version', () => {
    const before = 'description: the version history is here\nversion: 1';
    expect(withVersion(before, '2')).toBe('description: the version history is here\nversion: 2');
  });
});
