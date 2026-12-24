// A package with a broken rdf.yaml reported "Successfully loaded 7 files", rendered an
// empty form, and put `Error parsing YAML: gL` in the console. The minified name is what a user got
// instead of a line number. These cases pin the message, using errors js-yaml really throws rather
// than hand-built objects, so a js-yaml change that moves the fields fails here.
import yaml from 'js-yaml';
import { describeYamlError } from './yamlError';

/** The reported input: an indentation error. Thrown by the real parser, not faked. */
function realError(text: string): unknown {
  try {
    yaml.load(text);
  } catch (e) {
    return e;
  }
  throw new Error('fixture did not fail to parse, so it cannot test an error path');
}

const BAD_INDENT = ['name: a model', 'inputs:', '  - axes: bcyx', ' - axes: bad', 'license: MIT'].join('\n');

describe('describing a real YAML failure', () => {
  test('it names the file, the line, and the reason', () => {
    const p = describeYamlError(realError(BAD_INDENT), 'rdf.yaml');
    expect(p.summary).toContain('rdf.yaml');
    expect(p.summary).toMatch(/at line \d+/);
    expect(p.summary).toContain('could not be read');
    // the reason from js-yaml, not a class name
    expect(p.summary).not.toMatch(/YAMLException|^gL/);
  });

  test('the line is one-based, because that is what an editor gutter shows', () => {
    const err = realError(BAD_INDENT) as { mark?: { line?: number } };
    const zeroBased = err.mark?.line;
    expect(typeof zeroBased).toBe('number');
    expect(describeYamlError(err, 'rdf.yaml').line).toBe((zeroBased as number) + 1);
  });

  test('the snippet keeps its line breaks, so the caret still points at something', () => {
    const p = describeYamlError(realError(BAD_INDENT), 'rdf.yaml');
    expect(p.snippet.length).toBeGreaterThan(0);
    expect(p.snippet).toContain('\n');
    expect(p.snippet).toContain('^');
  });

  test('an error with no position says so rather than inventing line 1', () => {
    const p = describeYamlError(new Error('something else went wrong'), 'rdf.yaml');
    expect(p.line).toBeNull();
    expect(p.summary).not.toContain('line');
    expect(p.summary).toContain('something else went wrong');
  });

  test('a thrown value with nothing useful still produces a sentence', () => {
    const p = describeYamlError({}, 'rdf.yaml');
    expect(p.summary).toContain('rdf.yaml');
    expect(p.summary).toContain('could not be read as YAML');
    expect(p.snippet).toBe('');
  });

  test('the default file name is used when none is given', () => {
    expect(describeYamlError(realError(BAD_INDENT)).summary).toContain('the descriptor');
  });

  test('the sentence carries no em dash, en dash or stray semicolon, since a user reads it', () => {
    for (const p of [
      describeYamlError(realError(BAD_INDENT), 'rdf.yaml'),
      describeYamlError(new Error('x'), 'rdf.yaml'),
      describeYamlError({}, 'rdf.yaml'),
    ]) {
      expect(p.summary).not.toContain('—');
      expect(p.summary).not.toContain('–');
      expect(p.summary.replace(/:/g, '')).not.toContain(';');
    }
  });
});
