import fs from 'fs';
import path from 'path';

/**
 * A link such as `file.md#heading` in the published skills must name a page and a
 * heading that exist. scripts/check_doc_links.py does not read the skills' anchors.
 */
const ROOT = path.join(__dirname, '../../public/skills');
// Built from strings: the compiler target of this repository knows no `s` and `u` flags.
const FENCE = new RegExp('^\\s*(```|~~~)[^]*?^\\s*\\1[^\\S\\n]*$', 'gm');
const NOT_IN_AN_ID = new RegExp('[^\\p{L}\\p{M}\\p{N}\\p{Pc}\\- ]', 'gu');

const pages = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? pages(path.join(dir, e.name)) : e.name.endsWith('.md') ? [path.join(dir, e.name)] : [],
  );

/** The ids GitHub gives to the headings of a page, and explicit `<a id>`s. */
const anchorsOf = (markdown: string): Set<string> => {
  const text = markdown.replace(FENCE, '');
  const ids = new Set(Array.from(text.matchAll(/<a\s+(?:id|name)="([^"]+)"/g), (m) => m[1]));
  const seen: Record<string, number> = {};
  for (const [, heading] of Array.from(text.matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm))) {
    const slug = heading
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(NOT_IN_AN_ID, '')
      .replace(/ /g, '-');
    ids.add(slug in seen ? `${slug}-${seen[slug]}` : slug);
    seen[slug] = (seen[slug] ?? 0) + 1;
  }
  return ids;
};

const brokenAnchors = (file: string, markdown: string): string[] =>
  Array.from(markdown.replace(FENCE, '').matchAll(/\]\(([^)\s#]*)(?:#([^)\s]+))?\)/g))
    .filter(([, target]) => target === '' || (target.endsWith('.md') && !/^[a-z]+:/.test(target)))
    .filter(([, target, id]) => {
      const page = target ? path.join(path.dirname(file), target) : file;
      return !fs.existsSync(page) || (id !== undefined && !anchorsOf(target ? fs.readFileSync(page, 'utf8') : markdown).has(id));
    })
    .map(([, target, id]) => `${path.relative(ROOT, file)} -> ${target}${id ? `#${id}` : ''}`);

it('sees a missing heading, and knows how GitHub names one', () => {
  const page = path.join(ROOT, 'bioengine/SKILL.md');
  expect(brokenAnchors(page, '## `a()` & b: 1.2\n[x](#a--b-12) [y](#nosuch)')).toEqual(['bioengine/SKILL.md -> #nosuch']);
  expect(brokenAnchors(page, '[x](references/run-models.md#nosuch)')).toHaveLength(1);
  expect(brokenAnchors(page, '[x](references/nosuch.md) [y](references/run-models.md)')).toHaveLength(1);
});

it('finds every heading that the skills link to', () => {
  const files = pages(ROOT);
  expect(files.length).toBeGreaterThan(30);
  expect(files.flatMap((f) => brokenAnchors(f, fs.readFileSync(f, 'utf8')))).toEqual([]);
});
