// The reported blocker, as a test of the path rather than of a helper.
//
// Validation sent the parsed descriptor to the model runner and nothing else, so a package whose
// descriptor named `weights.pt` while no such file was loaded got "Validation Passed" and enabled
// the Upload button. Measured on the upload page: 2 of 2 missing-file cases passed.
//
// This asserts two things, and the second is the one that makes it meaningful: validation fails
// AND the runner is never asked. A version that called the runner and then overrode its answer
// would still be sending a broken package to a service and waiting for it.
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ModelValidator from './ModelValidator';
import { useHyphaStore } from '../store/hyphaStore';

// jsdom has no ResizeObserver and the menu this component renders needs one. Without this the
// suite fails with a ReferenceError, which looks like the bug under test and is not: a red for the
// wrong reason proves as little as a green for the wrong reason.
class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(global as any).ResizeObserver = (global as any).ResizeObserver || StubResizeObserver;

const RDF_WITH_MISSING_WEIGHTS = [
  'name: a model',
  'documentation: doc.md',
  'weights:',
  '  torchscript:',
  '    source: weights.pt',
].join('\n');

function fakeRunners(validate: jest.Mock) {
  return {
    kth: { available: true } as any,
    denbi: { available: false } as any,
    selected: 'kth' as any,
    setSelected: () => {},
    activeRunner: { validate },
    activeServiceId: 'fake',
    hasAny: true,
    loading: false,
  } as any;
}

describe('validation refuses a package that is missing a file its descriptor names', () => {
  beforeEach(() => {
    useHyphaStore.setState({
      server: { id: 'fake-server' } as any,
      isLoggedIn: true,
      user: { email: 'someone@example.com' } as any,
    });
  });

  test('a missing weights file fails validation, and the runner is never called', async () => {
    const validate = jest.fn(async () => ({ success: true, details: 'all good' }));
    const onValidationComplete = jest.fn();

    render(
      <ModelValidator
        rdfContent={RDF_WITH_MISSING_WEIGHTS}
        availableFiles={['doc.md', 'rdf.yaml']}
        modelRunners={fakeRunners(validate)}
        onValidationComplete={onValidationComplete}
        hideRunnerToggle
      />
    );

    await userEvent.click(screen.getByRole('button', { name: /validate/i }));

    await waitFor(() => expect(onValidationComplete).toHaveBeenCalled());
    const result = onValidationComplete.mock.calls[0][0];
    expect(result.success).toBe(false);
    expect(result.details).toContain('weights.pt');
    expect(validate).not.toHaveBeenCalled();
  });

  test('CONTROL a complete package still reaches the runner and passes', async () => {
    const validate = jest.fn(async () => ({ success: true, details: 'all good' }));
    const onValidationComplete = jest.fn();

    render(
      <ModelValidator
        rdfContent={RDF_WITH_MISSING_WEIGHTS}
        availableFiles={['doc.md', 'weights.pt', 'rdf.yaml']}
        modelRunners={fakeRunners(validate)}
        onValidationComplete={onValidationComplete}
        hideRunnerToggle
      />
    );

    await userEvent.click(screen.getByRole('button', { name: /validate/i }));

    await waitFor(() => expect(onValidationComplete).toHaveBeenCalled());
    expect(validate).toHaveBeenCalled();
    expect(onValidationComplete.mock.calls[0][0].success).toBe(true);
  });

  test('CONTROL with no file list given, behaviour is unchanged and the runner decides', async () => {
    // The upload page supplies the list. Other callers do not, and must not start failing.
    const validate = jest.fn(async () => ({ success: true, details: 'all good' }));
    const onValidationComplete = jest.fn();

    render(
      <ModelValidator
        rdfContent={RDF_WITH_MISSING_WEIGHTS}
        modelRunners={fakeRunners(validate)}
        onValidationComplete={onValidationComplete}
        hideRunnerToggle
      />
    );

    await userEvent.click(screen.getByRole('button', { name: /validate/i }));

    await waitFor(() => expect(onValidationComplete).toHaveBeenCalled());
    expect(validate).toHaveBeenCalled();
    expect(onValidationComplete.mock.calls[0][0].success).toBe(true);
  });
});
