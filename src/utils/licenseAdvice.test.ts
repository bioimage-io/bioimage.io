// `license: MY-OWN-LICENSE` validated as "Validation Passed" with a warning row that
// stated a fact and not its consequence, and Upload enabled. The decision is to
// warn clearly rather than to block, so these cases pin the wording and, more importantly, the
// cases where it must say NOTHING.
import { licenseAdvice } from './licenseAdvice';

const SPDX = ['MIT', 'CC-BY-4.0', 'Apache-2.0', 'BSD-3-Clause'];

describe('when it warns', () => {
  test('a license that is not in the list names the consequence and what to do', () => {
    const text = licenseAdvice('MY-OWN-LICENSE', SPDX) as string;
    expect(text).toContain('MY-OWN-LICENSE');
    expect(text).toContain('not an SPDX identifier');
    expect(text).toMatch(/reviewers are likely/i);
    expect(text).toMatch(/CC-BY-4\.0|MIT/);
  });

  test('wrong capitalisation is called out specifically, because it is a one-character fix', () => {
    const text = licenseAdvice('mit', SPDX) as string;
    expect(text).toContain('capitalisation');
    expect(text).toContain('"MIT"');
    expect(text).not.toContain('not an SPDX identifier');
  });
});

describe('when it must say nothing', () => {
  test('a valid license', () => {
    SPDX.forEach((id) => expect(licenseAdvice(id, SPDX)).toBeNull());
  });

  test('CONTROL an unloaded SPDX list means unknown, NOT wrong', () => {
    // On a failed fetch the list is empty. Warning here would accuse every correct file.
    expect(licenseAdvice('MIT', [])).toBeNull();
    expect(licenseAdvice('MY-OWN-LICENSE', [])).toBeNull();
    expect(licenseAdvice('MY-OWN-LICENSE', null)).toBeNull();
    expect(licenseAdvice('MY-OWN-LICENSE', undefined)).toBeNull();
  });

  test('a missing license is the validator job, not this one', () => {
    [undefined, null, '', '   ', 42, {}].forEach((v) => {
      expect(licenseAdvice(v, SPDX)).toBeNull();
    });
  });

  test('surrounding whitespace is not a licensing problem', () => {
    expect(licenseAdvice('  MIT  ', SPDX)).toBeNull();
  });
});

describe('the sentence itself', () => {
  test('no em dash, en dash or stray semicolon, since a user reads it', () => {
    for (const v of ['MY-OWN-LICENSE', 'mit']) {
      const text = licenseAdvice(v, SPDX) as string;
      expect(text).not.toContain('—');
      expect(text).not.toContain('–');
      expect(text).not.toContain(';');
    }
  });
});
