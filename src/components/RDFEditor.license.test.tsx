import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import yaml from 'js-yaml';
import RDFEditor from './RDFEditor';

class StubResizeObserver { observe() {} unobserve() {} disconnect() {} }
(global as any).ResizeObserver = (global as any).ResizeObserver || StubResizeObserver;
jest.mock('@monaco-editor/react', () => ({ __esModule: true, default: () => null }));

const FILE = { source: 'LICENSE.txt', sha256: 'a'.repeat(64) };
const open = (license: unknown, more: Partial<React.ComponentProps<typeof RDFEditor>> = {}) => {
  const onChange = jest.fn();
  const Page = () => {
    const [content, setContent] = React.useState(yaml.dump({ name: 'a model', description: 'x', license }));
    return <RDFEditor content={content} onChange={(text) => { onChange(text); setContent(text); }} fileName="rdf.yaml" {...more} />;
  };
  render(<Page />);
  return { sent: () => yaml.load(onChange.mock.calls[onChange.mock.calls.length - 1][0]) as any, onChange };
};
const field = () => screen.getByRole('combobox', { name: 'License' });

beforeEach(() => {
  global.fetch = jest.fn(async () => ({ json: async () => ({ licenses: [
    { licenseId: 'MIT', name: 'MIT License', reference: '' }, { licenseId: 'CC-BY-4.0', name: 'Creative Commons Attribution 4.0', reference: '' },
  ] }) })) as any;
});

it('keeps a license file when another field is changed', async () => {
  const { sent } = open(FILE);
  await userEvent.type((await screen.findAllByLabelText(/^Name/))[0], '!');
  expect(sent()).toMatchObject({ name: 'a model!', license: FILE });
});

it.each([
  ['a file', FILE, 'Custom license: LICENSE.txt'],
  ['a file as plain text', { source: './docs/LICENSE.md' }, 'Custom license: docs/LICENSE.md'],
  ['a name that is not in the list', 'MY-OWN', 'MY-OWN'],
  ['a known one', 'MIT', 'MIT - MIT License'],
])('shows %s and not an empty field', async (_what, license, shown) => {
  open(license);
  await waitFor(() => expect(field()).toHaveValue(shown));
});

it('opening the list and closing it again changes nothing', async () => {
  const { onChange } = open(FILE);
  await waitFor(() => expect(field()).toHaveValue('Custom license: LICENSE.txt'));
  await userEvent.click(field());
  await screen.findByRole('option', { name: /MIT/ });
  await userEvent.keyboard('{Escape}');
  await userEvent.tab();
  await waitFor(() => expect(field()).toHaveValue('Custom license: LICENSE.txt'));
  expect(onChange.mock.calls.every(([text]) => JSON.stringify((yaml.load(text) as any).license) === JSON.stringify(FILE))).toBe(true);
});

it('asks before a license file is replaced', async () => {
  const { sent, onChange } = open(FILE);
  const choose = async () => {
    await userEvent.click(field());
    await userEvent.click(await screen.findByRole('option', { name: /MIT/ }));
    return within(await screen.findByRole('dialog', { name: 'Replace the license file?' }));
  };
  const before = onChange.mock.calls.length;
  await userEvent.click((await choose()).getByRole('button', { name: 'Keep LICENSE.txt' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(onChange.mock.calls).toHaveLength(before);
  await waitFor(() => expect(field()).toHaveValue('Custom license: LICENSE.txt'));

  await userEvent.click((await choose()).getByRole('button', { name: 'Use MIT' }));
  await waitFor(() => expect(sent().license).toBe('MIT'));
});

it.each([['MIT', 'MIT - MIT License'], ['MY-OWN', 'MY-OWN'], [FILE, 'Custom license: LICENSE.txt']])('erasing the text and choosing nothing keeps %p', async (license, shown) => {
  const { onChange } = open(license);
  await waitFor(() => expect(field()).toHaveValue(shown));
  await userEvent.click(field());
  await userEvent.clear(field());
  await userEvent.keyboard('{Escape}');
  await userEvent.tab();
  await waitFor(() => expect(field()).toHaveValue(shown));
  onChange.mock.calls.forEach(([text]) => expect((yaml.load(text) as any).license).toEqual(license));
});

it('the cross at the end of the field still takes the license out', async () => {
  const { sent } = open('MIT');
  await waitFor(() => expect(field()).toHaveValue('MIT - MIT License'));
  await userEvent.click(screen.getByTitle('Clear'));
  expect(sent().license).toBe('');
});

it('shows a name with a space behind it', async () => {
  open('MIT ');
  await waitFor(() => expect(field()).toHaveValue('MIT - MIT License'));
});

it.each(['Keep LICENSE.txt', 'Use MIT'])('the question never shows an empty name while it closes after %s', async (button) => {
  open(FILE);
  await userEvent.click(field());
  await userEvent.click(await screen.findByRole('option', { name: /MIT/ }));
  const dialog = await screen.findByRole('dialog', { name: 'Replace the license file?' });
  const texts: string[] = [];
  const watch = new MutationObserver(() => texts.push(dialog.textContent ?? ''));
  watch.observe(dialog, { subtree: true, childList: true, characterData: true });
  await userEvent.click(within(dialog).getByRole('button', { name: button }));
  expect(dialog.textContent).toContain('license in LICENSE.txt. With MIT the');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  watch.disconnect();
  expect(texts.filter((text) => !text.includes('license in LICENSE.txt. With MIT the'))).toEqual([]);
});

it('replaces one from the list without a question', async () => {
  const { sent } = open('CC-BY-4.0');
  await userEvent.click(field());
  await userEvent.click(await screen.findByRole('option', { name: /MIT/ }));
  await waitFor(() => expect(sent().license).toBe('MIT'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['License', 'Tags'])('%s keeps the class that lets a long content wrap', async (name) => {
  open('MIT');
  const input = await screen.findByRole('combobox', { name });
  expect(input.closest('.MuiInputBase-root')).toHaveClass('MuiAutocomplete-inputRoot', 'rounded-md');
});
