// The status line said "Successfully loaded 7 files" for a package
// whose descriptor does not parse, with no warning anywhere the user could see.
import { loadedStatus } from './Upload';

const good = 'name: a model\nlicense: MIT\n';
const bad = 'name: a model\ninputs:\n  - axes: bcyx\n - axes: wrong\n';

const node = (name: string, content: string) =>
  ({ path: name, name, content, isDirectory: false, children: [] } as any);

describe('the status line after a package is read', () => {
  test('a descriptor that does not parse is reported, not called a success', () => {
    const s = loadedStatus(7, [node('rdf.yaml', bad)]);
    expect(s.severity).toBe('warning');
    expect(s.message).not.toContain('Successfully');
    expect(s.message).toContain('7 files');
    expect(s.message).toMatch(/at line \d+/);
    expect(s.message).toContain('rdf.yaml');
  });

  test('CONTROL a descriptor that parses still reports success, with the count', () => {
    const s = loadedStatus(7, [node('rdf.yaml', good)]);
    expect(s.severity).toBe('info');
    expect(s.message).toBe('Successfully loaded 7 files');
  });

  test('no descriptor at all is neither a success nor a parse failure', () => {
    const s = loadedStatus(3, [node('notes.txt', 'hello')]);
    expect(s.severity).toBe('info');
    expect(s.message).toBe('Loaded 3 files');
  });

  test('one file is singular, because the old text always said files', () => {
    expect(loadedStatus(1, [node('rdf.yaml', good)]).message).toBe('Successfully loaded 1 file');
  });

  test('the sentence carries no em dash, en dash or stray semicolon', () => {
    for (const s of [loadedStatus(7, [node('rdf.yaml', bad)]), loadedStatus(7, [node('rdf.yaml', good)])]) {
      expect(s.message).not.toContain('—');
      expect(s.message).not.toContain('–');
      expect(s.message.replace(/:/g, '')).not.toContain(';');
    }
  });
});
