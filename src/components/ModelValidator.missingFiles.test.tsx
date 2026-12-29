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

const reportAway = jest.fn();

function fakeConnection(validate: jest.Mock, hasAny = true) {
  const modelRunners = {
    kth: { available: true } as any,
    denbi: { available: false } as any,
    selected: 'kth' as any,
    setSelected: () => {},
    activeRunner: { validate },
    activeServiceId: 'fake',
    hasAny,
    loading: false,
    reportAway,
  };
  return { modelRunners, baseRunners: modelRunners, serverUrl: '', serviceIdOverride: '' } as any;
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
        connection={fakeConnection(validate)}
        onValidationComplete={onValidationComplete}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Validate format' }));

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
        connection={fakeConnection(validate)}
        onValidationComplete={onValidationComplete}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Validate format' }));

    await waitFor(() => expect(onValidationComplete).toHaveBeenCalled());
    expect(validate).toHaveBeenCalled();
    expect(onValidationComplete.mock.calls[0][0].success).toBe(true);
  });

  test('a chosen folder or ZIP may have its own name in front of the paths', async () => {
    const validate = jest.fn(async () => ({ success: true, details: 'all good' }));
    const onValidationComplete = jest.fn();

    render(
      <ModelValidator
        rdfContent={RDF_WITH_MISSING_WEIGHTS}
        availableFiles={['my-model/rdf.yaml', 'my-model/doc.md', 'my-model/weights.pt']}
        connection={fakeConnection(validate)}
        onValidationComplete={onValidationComplete}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Validate format' }));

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
        connection={fakeConnection(validate)}
        onValidationComplete={onValidationComplete}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Validate format' }));

    await waitFor(() => expect(onValidationComplete).toHaveBeenCalled());
    expect(validate).toHaveBeenCalled();
    expect(onValidationComplete.mock.calls[0][0].success).toBe(true);
  });
});

describe('a page that has to ask for its files', () => {
  const validateWith = async (availableFiles: () => Promise<string[]>) => {
    useHyphaStore.setState({
      server: { id: 'fake-server' } as any,
      isLoggedIn: true,
      user: { email: 'someone@example.com' } as any,
    });
    const validate = jest.fn(async () => ({ success: true, details: 'all good' }));
    const onValidationComplete = jest.fn();
    render(
      <ModelValidator
        rdfContent={RDF_WITH_MISSING_WEIGHTS}
        connection={fakeConnection(validate)}
        availableFiles={availableFiles}
        onValidationComplete={onValidationComplete}
      />,
    );
    await userEvent.click(screen.getByText('Validate format'));
    await waitFor(() => expect(onValidationComplete).toHaveBeenCalled());
    return { validate, result: onValidationComplete.mock.calls[0][0] };
  };

  test('names the file that is missing, and does not ask the runner', async () => {
    const { validate, result } = await validateWith(async () => ['rdf.yaml', 'doc.md']);
    expect(result).toMatchObject({ success: false, details: expect.stringContaining('weights.pt') });
    expect(validate).not.toHaveBeenCalled();
  });

  test('takes no file of the same name in a folder for the missing one', async () => {
    const { validate, result } = await validateWith(async () => ['rdf.yaml', 'doc.md', 'old/weights.pt']);
    expect(result).toMatchObject({ success: false, details: expect.stringContaining('weights.pt') });
    expect(validate).not.toHaveBeenCalled();
  });

  test('passes a complete one on to the runner', async () => {
    const { validate, result } = await validateWith(async () => ['rdf.yaml', 'doc.md', 'weights.pt']);
    expect(validate).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
  });

  test('does not pass when the files could not be listed', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const { validate, result } = await validateWith(async () => { throw new Error('connection lost'); });
    expect(result).toMatchObject({ success: false, details: expect.stringContaining('could not be listed') });
    expect(validate).not.toHaveBeenCalled();
  });
});

test('cannot be pressed before there is a yaml to validate', () => {
  useHyphaStore.setState({
    server: { id: 'fake-server' } as any,
    isLoggedIn: true,
    user: { email: 'someone@example.com' } as any,
  });
  const props = { connection: fakeConnection(jest.fn()) };
  const { rerender } = render(<ModelValidator {...props} rdfContent="" />);
  const button = () => screen.getByText('Validate format').closest('button');
  expect(button()).toBeDisabled();
  rerender(<ModelValidator {...props} rdfContent={RDF_WITH_MISSING_WEIGHTS} />);
  expect(button()).toBeEnabled();
});

describe('a service that does not answer', () => {
  beforeEach(() => {
    reportAway.mockClear();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    useHyphaStore.setState({
      server: { id: 'fake-server' } as any,
      isLoggedIn: true,
      user: { email: 'someone@example.com' } as any,
    });
  });

  test('is said on the button, and nothing looks like an error', () => {
    render(<ModelValidator rdfContent="name: a" connection={fakeConnection(jest.fn(), false)} />);
    expect(screen.getByRole('button', { name: 'Format validation unavailable' })).toBeDisabled();
    expect(screen.getByRole('tooltip')).toHaveTextContent('Format validation is temporarily unavailable and will be back soon. Please check again later.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('after the press gives no result, neither here nor to the page', async () => {
    const onValidationComplete = jest.fn();
    const validate = jest.fn().mockRejectedValue(new Error('Method call timed out: validate'));
    render(<ModelValidator rdfContent="name: a" connection={fakeConnection(validate)} onValidationComplete={onValidationComplete} />);
    await userEvent.click(screen.getByRole('button', { name: 'Validate format' }));
    await waitFor(() => expect(reportAway).toHaveBeenCalledTimes(1));
    expect(onValidationComplete).not.toHaveBeenCalled();
    expect(screen.queryByTestId('run-state')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('CONTROL an error from a service that did answer stays a failure', async () => {
    const onValidationComplete = jest.fn();
    const validate = jest.fn().mockRejectedValue(new Error('Traceback: FileNotFoundError: weights.pt not found'));
    render(<ModelValidator rdfContent="name: a" connection={fakeConnection(validate)} onValidationComplete={onValidationComplete} />);
    await userEvent.click(screen.getByRole('button', { name: 'Validate format' }));
    await waitFor(() => expect(onValidationComplete).toHaveBeenCalledWith(expect.objectContaining({ success: false })));
    expect(reportAway).not.toHaveBeenCalled();
    expect(screen.getByTestId('run-state-text')).toHaveTextContent('Failed');
  });
});

test('a result is out of date as soon as the yaml is another one', async () => {
  useHyphaStore.setState({ server: { id: 'fake-server' } as any, isLoggedIn: true, user: { email: 'someone@example.com' } as any });
  const props = { connection: fakeConnection(jest.fn(async () => ({ success: true, details: 'fine' }))) };
  const { rerender } = render(<ModelValidator {...props} rdfContent="name: a" />);
  await userEvent.click(screen.getByRole('button', { name: 'Validate format' }));
  await waitFor(() => expect(screen.getByTestId('run-state-text')).toHaveTextContent('Passed'));
  rerender(<ModelValidator {...props} rdfContent="name: b" />);
  expect(screen.getByTestId('run-state-text')).toHaveTextContent('Out of date');

  // Nobody has looked at the new text either, so it stays that way.
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  props.connection.modelRunners.activeRunner.validate.mockRejectedValue(new Error('Method call timed out: validate'));
  reportAway.mockClear();
  await userEvent.click(screen.getByRole('button', { name: 'Validate format' }));
  await waitFor(() => expect(reportAway).toHaveBeenCalled());
  expect(screen.getByTestId('run-state-text')).toHaveTextContent('Out of date');
});
