import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import UnsavedChangesDialog from './UnsavedChangesDialog';

/**
 * The dialog guards edits that exist only in the browser, so the thing worth
 * testing is not that it renders: it is that every way of dismissing it lands
 * on the SAFE side. Each case below asserts the absence of the destructive
 * call as well as the presence of the safe one, because a handler wired to
 * both would pass a presence-only test.
 */
describe('UnsavedChangesDialog', () => {
  const setup = (count = 2) => {
    const onCancel = jest.fn();
    const onDiscard = jest.fn();
    render(<UnsavedChangesDialog count={count} onCancel={onCancel} onDiscard={onDiscard} />);
    return { onCancel, onDiscard };
  };

  it('says how many files would be lost, and pluralises', () => {
    setup(2);
    expect(screen.getByText('2 files')).toBeInTheDocument();
  });

  it('says "1 file" rather than "1 files"', () => {
    setup(1);
    expect(screen.getByText('1 file')).toBeInTheDocument();
  });

  it('gives initial focus to Stay, not to the destructive button', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Stay' })).toHaveFocus();
  });

  it('Escape keeps the edits and does NOT discard', () => {
    const { onCancel, onDiscard } = setup();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    // The half that matters: the key people press to dismiss a dialog must not
    // be the one that throws the work away.
    expect(onDiscard).not.toHaveBeenCalled();
  });

  it('a backdrop click keeps the edits and does NOT discard', () => {
    const { onCancel, onDiscard } = setup();
    fireEvent.click(screen.getByRole('presentation'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onDiscard).not.toHaveBeenCalled();
  });

  it('a click inside the card does nothing at all', () => {
    const { onCancel, onDiscard } = setup();
    fireEvent.click(screen.getByRole('alertdialog'));
    expect(onCancel).not.toHaveBeenCalled();
    expect(onDiscard).not.toHaveBeenCalled();
  });

  it('only the explicit Discard button discards', () => {
    const { onCancel, onDiscard } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('Stay cancels', () => {
    const { onCancel, onDiscard } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onDiscard).not.toHaveBeenCalled();
  });
});

// The third option: Publish, Discard and Stay. The dialog had only the
// last two, so a user with work to lose had no way to keep it without cancelling and finding the
// Save control themselves.
describe('Publish, the third option', () => {
  it('is offered when a Save can succeed, and calls back', () => {
    const onSave = jest.fn();
    render(<UnsavedChangesDialog count={2} onCancel={() => {}} onDiscard={() => {}} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: /^Publish$/ }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  // Offering a Save that will be refused is worse than offering none: the user picks the option
  // that keeps their work and lands back here having been told it was available.
  it('is ABSENT when no Save is possible, and the reason is shown instead', () => {
    render(<UnsavedChangesDialog
      count={1}
      onCancel={() => {}}
      onDiscard={() => {}}
      saveUnavailableReason="Someone else changed this model while you were editing."
    />);
    expect(screen.queryByRole('button', { name: /^Publish$/ })).not.toBeInTheDocument();
    expect(screen.getByText(/someone else changed this model/i)).toBeInTheDocument();
  });

  it('CONTROL the reason is not shown when a Save IS offered', () => {
    render(<UnsavedChangesDialog
      count={1}
      onCancel={() => {}}
      onDiscard={() => {}}
      onSave={() => {}}
      saveUnavailableReason="should not appear"
    />);
    expect(screen.queryByText(/should not appear/i)).not.toBeInTheDocument();
  });

  // Keeping the edits stays the safe default even with a third button present.
  it('CONTROL Stay still takes initial focus, not Publish', () => {
    render(<UnsavedChangesDialog count={1} onCancel={() => {}} onDiscard={() => {}} onSave={() => {}} />);
    expect(screen.getByRole('button', { name: /^Stay$/ })).toHaveFocus();
  });

  it('CONTROL Publish does not discard', () => {
    const onDiscard = jest.fn();
    render(<UnsavedChangesDialog count={1} onCancel={() => {}} onDiscard={onDiscard} onSave={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /^Publish$/ }));
    expect(onDiscard).not.toHaveBeenCalled();
  });
});

describe('what is written in the review tab', () => {
  it('has words of its own when no file is changed, and nothing to publish', () => {
    render(<UnsavedChangesDialog count={0} hasWritten onCancel={() => {}} onDiscard={() => {}} />);
    expect(screen.getByText('Leave without posting?')).toBeInTheDocument();
    expect(screen.getByText(/what you have written in the review tab will be lost\. It has not been posted or saved yet\./)).toBeInTheDocument();
    expect(screen.queryByText(/0 files/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Discard', 'Stay']);
  });

  it('is named next to changed files', () => {
    render(<UnsavedChangesDialog count={2} hasWritten onCancel={() => {}} onDiscard={() => {}} onSave={() => {}} />);
    expect(screen.getByText('Leave without publishing?')).toBeInTheDocument();
    expect(screen.getByText(/2 files/).parentElement).toHaveTextContent('What you have written in the review tab will be lost either way. It has not been posted or saved yet.');
  });

  it('is asked about before the first publish, with an answer that says what it does', () => {
    const onDiscard = jest.fn();
    render(<UnsavedChangesDialog count={0} hasWritten beforePublish onCancel={() => {}} onDiscard={onDiscard} />);
    expect(screen.getByText('Publish without posting?')).toBeInTheDocument();
    expect(screen.getByText(/After this publish it cannot be posted any more\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stay' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Publish anyway' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it('CONTROL is not named when there is none', () => {
    render(<UnsavedChangesDialog count={2} onCancel={() => {}} onDiscard={() => {}} />);
    expect(screen.queryByText(/review tab/)).not.toBeInTheDocument();
  });
});

describe('while the changes are on their way to the server', () => {
  it.each(['published', 'saved'] as const)('offers only to stay, and says that they are being %s', (sending) => {
    render(<UnsavedChangesDialog count={1} onCancel={() => {}} onDiscard={() => {}} onSave={() => {}} sending={sending} />);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Stay']);
    expect(screen.getByText(`Your changes are being ${sending} right now. Please stay on this page until that is done.`)).toBeInTheDocument();
    expect(screen.queryByText(/will be lost/)).not.toBeInTheDocument();
  });
});

describe('the wording the design specifies', () => {
  it('says that leaving now loses the changes', () => {
    render(<UnsavedChangesDialog count={3} onCancel={() => {}} onDiscard={() => {}} />);
    expect(screen.getByText(/if you leave now, your changes will be lost/i)).toBeInTheDocument();
  });
});
