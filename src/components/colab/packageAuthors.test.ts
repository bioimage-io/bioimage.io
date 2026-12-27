import yaml from 'js-yaml';
import { descriptionFileOf, withAuthors } from './packageAuthors';

const text = [
  'name: Nuclei', "description: 'A long text", "  over two lines: with a colon'", 'authors:', '- affiliation: Somewhere', '  name: BioEngine user',
  'cite:', '- text: A paper', 'inputs:', '- axes:', '  - {size: {min: 16, step: 1}, id: y}', '  scale: 1.0', "version: '0.1.0'", '',
].join('\n');

it('changes the authors and no other line', () => {
  const out = withAuthors(text, [{ name: 'Ada Lovelace', affiliation: 'KTH' }, { name: ' Grace Hopper ', affiliation: '' }]);
  expect((yaml.load(out) as any).authors).toEqual([{ name: 'Ada Lovelace', affiliation: 'KTH' }, { name: 'Grace Hopper' }]);
  const without = (t: string) => t.split('\n').filter((l) => !/BioEngine user|Somewhere|Ada|KTH|Grace/.test(l));
  expect(without(out)).toEqual(without(text));
});

it.each(['No', 'O\'Brien: "Ada" #1', '1e5', '- x', 'Zoë Müller', '李雷', '@ada'])('writes the name %s as it is', (name) => {
  expect((yaml.load(withAuthors(text, [{ name }])) as any).authors).toEqual([{ name }]);
});

it('takes an indented list and one on the same line', () => {
  expect(withAuthors('a: 1\nauthors:\n  - name: X\n\nb: 2\n', [{ name: 'Ada' }])).toBe('a: 1\nauthors:\n  - name: Ada\nb: 2\n');
  expect(withAuthors('authors: [{name: X}]\nb: 2', [{ name: 'Ada' }])).toBe('authors:\n  - name: Ada\nb: 2');
  expect(withAuthors('b: 2\nauthors:\n- name: X\n', [{ name: 'Ada' }])).toBe('b: 2\nauthors:\n  - name: Ada\n');
});

it('refuses a description without authors, or one it would change elsewhere', () => {
  expect(() => withAuthors('name: x\n', [{ name: 'Ada' }])).toThrow('no list of authors');
  // The list runs on past a line that looks like its end, so a part of it would become a field.
  expect(() => withAuthors('authors:\n- name: "X\n\nlicense: Y"\nb: 2\n', [{ name: 'Ada' }])).toThrow();
  expect(() => withAuthors('authors: &a\n- name: X\nmaintainers: *a\n', [{ name: 'Ada' }])).toThrow();
});

it('finds the description of either layout', () => {
  expect(descriptionFileOf([{ name: 'w.pt' }, { name: 'bioimageio.yaml' }])).toBe('bioimageio.yaml');
  expect(descriptionFileOf([{ name: 'rdf.yaml' }])).toBe('rdf.yaml');
  expect(descriptionFileOf([{ name: 'docs/rdf.yaml' }])).toBeNull();
  expect(descriptionFileOf(undefined)).toBeNull();
});
