import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RDFEditor from './RDFEditor';

class StubResizeObserver { observe() {} unobserve() {} disconnect() {} }
(global as any).ResizeObserver = (global as any).ResizeObserver || StubResizeObserver;
jest.mock('@monaco-editor/react', () => ({ __esModule: true, default: () => null }));

const TEXT = `# written by hand
name: a model  # the short name
description: "what it does"
license: {source: LICENSE.txt}
authors:
- name: Ada  # the first
  affiliation: Here
inputs:
- axes: [{type: channel, channel_names: [nuclei]}]
`;

const open = () => {
  const onChange = jest.fn();
  const Page = () => {
    const [content, setContent] = React.useState(TEXT);
    return <RDFEditor content={content} onChange={(text) => { onChange(text); setContent(text); }} fileName="rdf.yaml" />;
  };
  render(<Page />);
  return () => onChange.mock.calls[onChange.mock.calls.length - 1][0];
};

beforeEach(() => {
  global.fetch = jest.fn(async () => ({ json: async () => ({ licenses: [] }) })) as any;
});

it('typing in a field changes the line of that field and no other', async () => {
  const sent = open();
  await userEvent.type((await screen.findAllByLabelText(/^Name/))[0], ' x');
  expect(sent()).toBe(TEXT.replace('a model', 'a model x'));
});

it('an author added and removed again leaves the text as it was', async () => {
  const sent = open();
  await userEvent.click(await screen.findByRole('button', { name: /Add Author/i }));
  expect(sent()).toBe(TEXT.replace('  affiliation: Here\n', "  affiliation: Here\n- name: ''\n  affiliation: ''\n  orcid: ''\n"));
  const remove = screen.getAllByRole('button', { name: /Remove/i });
  await userEvent.click(remove[remove.length - 1]);
  expect(sent()).toBe(TEXT);
});

it.each([
  ['a list in it', '{enter}  - item', '|-\n  what it does\n    - item'],
  ['blank lines that are deleted again', '{enter}{enter}{enter}{backspace}{backspace}{backspace}', '"what it does"'],
  ['blank lines and a word', '{enter}{enter}{enter}word', '|-\n  what it does\n\n\n  word'],
])('typing %s into the description keeps the rest', async (_what, keys, expected) => {
  const sent = open();
  await userEvent.type(await screen.findByLabelText(/^Description/), keys);
  expect(sent()).toBe(TEXT.replace('"what it does"', expected));
});
