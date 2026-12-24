// The site rewrote the contributor's descriptor to add the uploader email. The file was
// marked EDITED before any user edit, the whole thing was reformatted, and `data_range: [0.0, 1.0]`
// came back as a block list of 0 and 1. The first case
// here measures the loss of comments against that old approach.
import yaml from 'js-yaml';
import { injectUploaderEmail, UPLOADER_ADDED_NOTICE } from './injectUploader';

const CONTRIBUTOR_FILE = [
  '# A model I made. Please keep this comment.',
  'name: my model',
  'inputs:',
  '  - axes: bcyx',
  '    data_range: [0.0, 1.0]',
  'license: MIT  # chosen deliberately',
  '',
].join('\n');

const EMAIL = 'me@example.com';

describe('the old approach, kept here as the thing being fixed', () => {
  test('a parse and dump round trip loses comments and rewrites values', () => {
    const round = yaml.dump({ ...(yaml.load(CONTRIBUTOR_FILE) as object), uploader: { email: EMAIL } });
    expect(round).not.toContain('keep this comment');
    expect(round).not.toContain('chosen deliberately');
    expect(round).not.toContain('[0.0, 1.0]');
    expect(round).toMatch(/- 0\b/);
  });
});

describe('adding the email without touching anything else', () => {
  test('every original line survives byte for byte', () => {
    const { text, changed, reason } = injectUploaderEmail(CONTRIBUTOR_FILE, EMAIL);
    expect(changed).toBe(true);
    expect(reason).toBe('added-block');
    CONTRIBUTOR_FILE.split('\n').filter((l) => l !== '').forEach((line) => {
      expect(text.split('\n')).toContain(line);
    });
    expect(text).toContain('keep this comment');
    expect(text).toContain('chosen deliberately');
    expect(text).toContain('data_range: [0.0, 1.0]');
  });

  test('the result parses, and carries the email', () => {
    const { text } = injectUploaderEmail(CONTRIBUTOR_FILE, EMAIL);
    const parsed = yaml.load(text) as any;
    expect(parsed.uploader.email).toBe(EMAIL);
    expect(parsed.name).toBe('my model');
    expect(parsed.inputs[0].data_range).toEqual([0.0, 1.0]);
  });

  test('the added text is only the two lines it needs', () => {
    const { text } = injectUploaderEmail(CONTRIBUTOR_FILE, EMAIL);
    const added = text.split('\n').filter((l) => !CONTRIBUTOR_FILE.split('\n').includes(l));
    expect(added).toEqual(['uploader:', `  email: ${EMAIL}`]);
  });

  test('a file with no trailing newline gets one, and not two', () => {
    const { text } = injectUploaderEmail('name: x', EMAIL);
    expect(text).toBe(`name: x\nuploader:\n  email: ${EMAIL}\n`);
  });
});

describe('an uploader block that already exists', () => {
  test('an existing email is left alone', () => {
    const src = ['name: x', 'uploader:', '  email: someone-else@example.com', ''].join('\n');
    const { text, changed, reason } = injectUploaderEmail(src, EMAIL);
    expect(changed).toBe(false);
    expect(reason).toBe('already-present');
    expect(text).toBe(src);
  });

  test('a block with other fields gains only the email, at its own indentation', () => {
    const src = ['name: x', 'uploader:', '    github_user: someone', 'license: MIT', ''].join('\n');
    const { text, changed, reason } = injectUploaderEmail(src, EMAIL);
    expect(changed).toBe(true);
    expect(reason).toBe('added-field');
    expect(text.split('\n')).toEqual([
      'name: x', 'uploader:', `    email: ${EMAIL}`, '    github_user: someone', 'license: MIT', '',
    ]);
  });

  test('a flow-style uploader is REFUSED rather than guessed at', () => {
    const src = ['name: x', 'uploader: {github_user: someone}', ''].join('\n');
    const { text, changed, reason } = injectUploaderEmail(src, EMAIL);
    expect(changed).toBe(false);
    expect(reason).toBe('unrecognised');
    expect(text).toBe(src);
  });

  test('a nested uploader key is not mistaken for the top-level one', () => {
    const src = ['name: x', 'config:', '  uploader:', '    email: nested@example.com', ''].join('\n');
    const { text, changed, reason } = injectUploaderEmail(src, EMAIL);
    expect(changed).toBe(true);
    expect(reason).toBe('added-block');
    expect(text).toContain('nested@example.com');
    expect((yaml.load(text) as any).uploader.email).toBe(EMAIL);
  });
});

describe('refusing and quoting', () => {
  test('no email means no change', () => {
    for (const v of [null, undefined, '', '   ']) {
      const { text, changed, reason } = injectUploaderEmail(CONTRIBUTOR_FILE, v);
      expect(changed).toBe(false);
      expect(reason).toBe('no-email');
      expect(text).toBe(CONTRIBUTOR_FILE);
    }
  });

  test('an ordinary address is left unquoted, as a person would write it', () => {
    expect(injectUploaderEmail('name: x\n', EMAIL).text).toContain(`email: ${EMAIL}`);
  });

  test('an address with YAML specials is quoted, so the file still parses', () => {
    const odd = 'weird: name@example.com';
    const { text } = injectUploaderEmail('name: x\n', odd);
    expect(text).toContain('email: "weird: name@example.com"');
    expect((yaml.load(text) as any).uploader.email).toBe(odd);
  });

  test('applying it twice changes nothing the second time', () => {
    const once = injectUploaderEmail(CONTRIBUTOR_FILE, EMAIL).text;
    const twice = injectUploaderEmail(once, EMAIL);
    expect(twice.changed).toBe(false);
    expect(twice.text).toBe(once);
  });
});

describe('what the contributor is told', () => {
  test('it says what was added and that nothing else changed', () => {
    expect(UPLOADER_ADDED_NOTICE).toMatch(/added your email/i);
    expect(UPLOADER_ADDED_NOTICE).toMatch(/nothing else/i);
    expect(UPLOADER_ADDED_NOTICE).not.toContain('—');
    expect(UPLOADER_ADDED_NOTICE).not.toContain('–');
    expect(UPLOADER_ADDED_NOTICE).not.toContain(';');
  });
});

describe('a quoted uploader key, which the old version corrupted', () => {
  test('a "uploader": key is refused rather than given a second block', () => {
    const src = ['name: x', '"uploader":', '  github_user: someone', ''].join('\n');
    const { text, changed, reason } = injectUploaderEmail(src, EMAIL);
    expect(changed).toBe(false);
    expect(reason).toBe('unrecognised');
    expect(text).toBe(src);
  });

  test("a 'uploader': key is refused too", () => {
    const src = ["name: x", "'uploader':", '  github_user: someone', ''].join('\n');
    expect(injectUploaderEmail(src, EMAIL).changed).toBe(false);
  });

  test('the result still parses, which it did NOT before: a second block is a duplicated key', () => {
    const src = ['name: x', '"uploader":', '  github_user: someone', ''].join('\n');
    const after = injectUploaderEmail(src, EMAIL).text;
    expect(() => yaml.load(after)).not.toThrow();
    // and the old behaviour is what we are avoiding
    expect(() => yaml.load(`${src}uploader:\n  email: ${EMAIL}\n`)).toThrow(/duplicated mapping key/);
  });
});

describe('a descriptor that can be read is never made unreadable', () => {
  const shapes: Array<[string, string]> = [
    ['a blank line under uploader', 'name: x\nuploader:\n\n    name: P\n'],
    ['a comment under uploader', 'name: x\nuploader:\n  # who sent this\n    name: P\n'],
    ['a comment beside uploader', 'name: x\nuploader: # who sent this\n    name: P\n'],
    ['a flow-style root', '{"name": "x"}\n'],
    ['an indented root', '  name: x\n  license: MIT\n'],
    ['an end-of-document marker', 'name: x\n...\n'],
    ['a quoted key', 'name: x\n"uploader":\n  name: P\n'],
    ['a flow-style uploader', 'name: x\nuploader: {name: P}\n'],
    ['a list under uploader', 'name: x\nuploader:\n  - name: P\n'],
    ['Windows line ends', 'name: x\r\nuploader:\r\n    name: P\r\n'],
  ];

  it.each(shapes)('%s', (_name, text) => {
    const before = yaml.load(text) as any;
    const result = injectUploaderEmail(text, 'me@example.org');
    const after = yaml.load(result.text) as any;
    expect(after.name).toEqual(before.name);
    if (result.changed) expect(after.uploader.email).toBe('me@example.org');
    else expect(result.text).toBe(text);
  });

  it('matches the indentation of the block, past blank lines and comments', () => {
    for (const [, text] of shapes.slice(0, 3)) {
      const result = injectUploaderEmail(text, 'me@example.org');
      expect(result.changed).toBe(true);
      expect(yaml.load(result.text)).toEqual({ name: 'x', uploader: { name: 'P', email: 'me@example.org' } });
    }
  });

  it('leaves a file that cannot be read alone, so the error is about the file as it was written', () => {
    const broken = 'name: x\n  license: MIT\n';
    expect(injectUploaderEmail(broken, 'me@example.org')).toEqual({ text: broken, changed: false, reason: 'unrecognised' });
  });

  it('fills an email that is there and empty', () => {
    const result = injectUploaderEmail('name: x\nuploader:\n  name: P\n  email:\n', 'me@example.org');
    expect(yaml.load(result.text)).toEqual({ name: 'x', uploader: { name: 'P', email: 'me@example.org' } });
  });

  it("does not take an author's email for the uploader's", () => {
    const text = 'uploader:\n  name: P\n"authors":\n  - name: A\n    email: a@example.org\n';
    expect((yaml.load(injectUploaderEmail(text, 'me@example.org').text) as any).uploader.email).toBe('me@example.org');
  });
});
