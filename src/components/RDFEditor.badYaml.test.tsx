// Loading a package whose rdf.yaml has an indentation error reported "Successfully
// loaded 7 files", rendered the simple form completely empty, and put `Error parsing YAML: gL`,
// a minified class name, in the console. The editor DID record an error in its state and nothing
// rendered it.
//
// Two assertions, and the second is the one that matters most. The reason is shown, AND the empty
// form is NOT shown: a contributor who fills in a blank form replaces a descriptor that had one
// fixable line wrong.
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import RDFEditor from './RDFEditor';

// jsdom has neither of these and the editor's surroundings expect them. Without the stubs the
// suite fails with a ReferenceError, which reads like a failing assertion and is not.
class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(global as any).ResizeObserver = (global as any).ResizeObserver || StubResizeObserver;

// The Monaco editor does not run under jsdom and is not what this is about.
jest.mock('@monaco-editor/react', () => ({
  __esModule: true,
  default: ({ value }: { value?: string }) => (
    <textarea data-testid="monaco-stub" value={value ?? ''} readOnly />
  ),
}));

const BAD_YAML = [
  'name: a model',
  'description: something',
  'inputs:',
  '  - axes: bcyx',
  ' - axes: wrongly indented',
  'license: MIT',
].join('\n');

const GOOD_YAML = ['name: a model', 'description: something', 'license: MIT'].join('\n');

describe('a descriptor that cannot be parsed', () => {
  test('says so, names the line, and does NOT offer an empty form', async () => {
    render(<RDFEditor content={BAD_YAML} onChange={() => {}} fileName="rdf.yaml" />);

    const banner = await waitFor(() => screen.getByTestId('yaml-parse-error'));
    expect(banner.textContent).toContain('rdf.yaml');
    expect(banner.textContent).toMatch(/at line \d+/);
    // not the minified class name the console used to get
    expect(banner.textContent).not.toMatch(/\bgL\b/);

    // The form's fields must be absent, not merely blank.
    expect(screen.queryByLabelText(/^name$/i)).toBeNull();
    expect(screen.queryByLabelText(/^description$/i)).toBeNull();
  });

  test('the excerpt is rendered with its line breaks, so the caret points at something', async () => {
    render(<RDFEditor content={BAD_YAML} onChange={() => {}} fileName="rdf.yaml" />);
    const snippet = await waitFor(() => screen.getByTestId('yaml-parse-error-snippet'));
    expect(snippet.textContent || '').toContain('\n');
    expect(snippet.textContent || '').toContain('^');
  });

  test('CONTROL a descriptor that parses shows no banner and does render the form', async () => {
    render(<RDFEditor content={GOOD_YAML} onChange={() => {}} fileName="rdf.yaml" />);
    await waitFor(() => expect(screen.queryByTestId('yaml-parse-error')).toBeNull());
    // something from the form must be present, or the assertion above proves nothing
    await waitFor(() => expect(screen.getByDisplayValue('a model')).toBeTruthy());
  });
});
