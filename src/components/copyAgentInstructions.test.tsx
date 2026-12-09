import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CopyAgentInstructions, { AGENT_INSTRUCTIONS } from './CopyAgentInstructions';

/**
 * The button that hands an AI agent the Model Zoo's own skill.
 *
 * The case that matters most is the one about WHICH skill. Two are served, and they are not
 * interchangeable: `/skills/bioimageio-models/SKILL.md` is how an agent finds and inspects
 * models, and `/skills/bioengine/SKILL.md` is how it deploys and runs BioEngine apps. A visitor
 * who wants help browsing the zoo and gets handed the BioEngine skill is sent to the wrong
 * document, and nothing in the UI would say so. So the clipboard text is asserted to name the
 * models URL AND asserted not to name the bioengine one, because only the first of those two
 * assertions would still pass if the URL were swapped for a path that contained both.
 *
 * The tooltip is asserted on hover AND on keyboard focus. The hover half is the obvious one;
 * the focus half is the one that breaks silently, because a tooltip wired only to the mouse
 * leaves the button's explanation unreachable for anyone tabbing to it, and the page still
 * looks correct in a screenshot.
 */

const MODELS_SKILL_URL = 'https://bioimage.io/skills/bioimageio-models/SKILL.md';
const BIOENGINE_SKILL_URL = 'https://bioimage.io/skills/bioengine/SKILL.md';

describe('CopyAgentInstructions', () => {
  it('copies a prompt that names the models skill and NOT the bioengine one', async () => {
    const copied: string[] = [];
    render(<CopyAgentInstructions onCopy={async (text) => { copied.push(text); }} />);

    await userEvent.click(screen.getByTestId('copy-agent-instructions'));

    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain(MODELS_SKILL_URL);
    expect(copied[0]).not.toContain(BIOENGINE_SKILL_URL);
    expect(copied[0]).not.toContain('/skills/bioengine/');
    // And it reads as an instruction, not just a bare link.
    expect(copied[0]).toMatch(/^Read https:\/\/bioimage\.io\/skills\/bioimageio-models\/SKILL\.md/);
    expect(copied[0]).toBe(AGENT_INSTRUCTIONS);
  });

  it('uses the real clipboard when no handler is given', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    // jsdom has no clipboard; define one so the default path is exercised rather than skipped.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    render(<CopyAgentInstructions />);
    await userEvent.click(screen.getByTestId('copy-agent-instructions'));

    expect(writeText).toHaveBeenCalledWith(AGENT_INSTRUCTIONS);
  });

  it('confirms on the button itself, so a click is not silent', async () => {
    render(<CopyAgentInstructions onCopy={async () => {}} />);
    const button = screen.getByTestId('copy-agent-instructions');

    expect(button).toHaveTextContent('AI instructions');
    await userEvent.click(button);
    await waitFor(() => expect(button).toHaveTextContent('Copied'));
  });

  it('says so when the clipboard refuses, instead of claiming it copied', async () => {
    // A refused write is real: no permission, an insecure origin, an older browser. Reporting
    // success there leaves someone pasting whatever they had before.
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    render(<CopyAgentInstructions onCopy={async () => { throw new Error('denied'); }} />);
    const button = screen.getByTestId('copy-agent-instructions');

    await userEvent.click(button);

    // The refusal is reported by the block, not by the button's label. The label is deliberately
    // left alone so the button keeps its width and the search row beside it does not move.
    await waitFor(() => expect(
      screen.getByTestId('copy-agent-instructions-fallback'),
    ).toHaveTextContent(/would not let the page write to the clipboard/i));
    expect(button).not.toHaveTextContent('Copied');
    expect(button).toHaveTextContent('AI instructions');
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('SHOWS the prompt when the clipboard refuses, so there is something to select', async () => {
    // The first version of this component told the user to "select the text instead" while
    // rendering the prompt nowhere, so the advice was impossible to follow. The assertion is on
    // the TEXT being in the document, not on the label, because the label passed before the text
    // existed and would pass again if the text were removed.
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    render(<CopyAgentInstructions onCopy={async () => { throw new Error('denied'); }} />);

    expect(screen.queryByText(AGENT_INSTRUCTIONS)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('copy-agent-instructions'));

    const shown = await screen.findByText(AGENT_INSTRUCTIONS);
    expect(shown).toBeInTheDocument();
    // The same string the clipboard would have received, character for character. A paraphrase
    // or a truncated version would be worse than nothing: it would be pasted and would not work.
    expect(screen.getByTestId('copy-agent-instructions-fallback')).toHaveTextContent(
      AGENT_INSTRUCTIONS,
    );
    errorSpy.mockRestore();
  });

  it('reads as information, not as a warning, and says only the one thing', async () => {
    // Two things were asked for by name: drop the trailing "ready to select and copy by hand",
    // which explains what a block of selectable text is for, and stop styling the block as an
    // amber warning. Nothing here is at risk when a clipboard write is refused: the prompt is on
    // the page and can be selected, so the block is an ordinary panel.
    //
    // HONEST LIMIT: jsdom loads no Tailwind, so `getComputedStyle` on these nodes reports no
    // colour at all and asserting on it would pass against any styling whatsoever. These
    // assertions are therefore on the CLASS NAMES, which is weaker: it catches a revert to amber
    // and a dropped `font-bold`, and it would not catch the class being overridden elsewhere.
    // The rendered colours were read for real in a browser against a dev server, where
    // `getComputedStyle` reports rgb(255, 255, 255) for the surface and rgb(17, 24, 39) at
    // weight 700 for the first line.
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    render(<CopyAgentInstructions onCopy={async () => { throw new Error('denied'); }} />);
    await userEvent.click(screen.getByTestId('copy-agent-instructions'));

    const panel = await screen.findByTestId('copy-agent-instructions-fallback');

    // The sentence is gone, and the one that carries the actual information stayed.
    expect(panel).not.toHaveTextContent(/ready to select and copy by hand/i);
    expect(panel).toHaveTextContent(/would not let the page write to the clipboard/i);

    // A white surface, not an amber one. `amber` is matched as a substring so any shade of it
    // fails, rather than only the exact class that happened to be there before.
    expect(panel.className).toContain('bg-white');
    expect(panel.className).not.toContain('amber');

    // The first line is the black, bold one, and it is a different element from the prompt below
    // it, so a single blob of text cannot satisfy both.
    const heading = screen.getByText(/would not let the page write to the clipboard/i);
    expect(heading.className).toContain('font-bold');
    expect(heading.className).toContain('text-gray-900');
    expect(heading).not.toContainElement(screen.getByText(AGENT_INSTRUCTIONS));
    errorSpy.mockRestore();
  });

  it('keeps the prompt on screen rather than timing it out mid-selection', async () => {
    // The confirming label is a receipt and fades after 2 seconds. The fallback must not: text
    // someone is part-way through selecting cannot be allowed to disappear from under them.
    jest.useFakeTimers();
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    try {
      render(<CopyAgentInstructions onCopy={async () => { throw new Error('denied'); }} />);
      await user.click(screen.getByTestId('copy-agent-instructions'));
      await waitFor(() => expect(
        screen.getByTestId('copy-agent-instructions-fallback'),
      ).toBeInTheDocument());

      jest.advanceTimersByTime(10000);

      expect(screen.getByText(AGENT_INSTRUCTIONS)).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
      errorSpy.mockRestore();
    }
  });

  it('lets the prompt be dismissed, since it deliberately never times out', async () => {
    // The block staying put is the point, so without a way to close it the only exits were a
    // later successful copy or leaving the page. On a narrow screen it sits directly above the
    // grid, which is a lot of page to leave standing with no way back.
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    render(<CopyAgentInstructions onCopy={async () => { throw new Error('denied'); }} />);

    await userEvent.click(screen.getByTestId('copy-agent-instructions'));
    await screen.findByTestId('copy-agent-instructions-fallback');

    await userEvent.click(screen.getByTestId('copy-agent-instructions-fallback-close'));

    await waitFor(() => expect(
      screen.queryByTestId('copy-agent-instructions-fallback'),
    ).not.toBeInTheDocument());
    expect(screen.queryByText(AGENT_INSTRUCTIONS)).not.toBeInTheDocument();
    // And the button is back to its resting state, ready to be tried again.
    expect(screen.getByTestId('copy-agent-instructions')).toHaveTextContent('AI instructions');
    errorSpy.mockRestore();
  });

  it('does not show the fallback when the copy succeeds', async () => {
    // CONTROL for the two cases above. Without it they would also pass against a component that
    // rendered the prompt unconditionally, which is a different design and not the one asked for.
    render(<CopyAgentInstructions onCopy={async () => {}} />);
    await userEvent.click(screen.getByTestId('copy-agent-instructions'));

    await waitFor(() => expect(
      screen.getByTestId('copy-agent-instructions'),
    ).toHaveTextContent('Copied'));
    expect(screen.queryByTestId('copy-agent-instructions-fallback')).not.toBeInTheDocument();
    expect(screen.queryByText(AGENT_INSTRUCTIONS)).not.toBeInTheDocument();
  });

  it('shows the hover text on hover', async () => {
    render(<CopyAgentInstructions onCopy={async () => {}} />);
    const tip = screen.getByRole('tooltip');

    expect(tip).toHaveClass('opacity-0');
    await userEvent.hover(screen.getByTestId('copy-agent-instructions'));
    await waitFor(() => expect(tip).toHaveClass('opacity-100'));

    await userEvent.unhover(screen.getByTestId('copy-agent-instructions'));
    await waitFor(() => expect(tip).toHaveClass('opacity-0'));
  });

  it('shows the same hover text on keyboard focus, and hides it on blur', async () => {
    // TABBED, not `fireEvent.focus`. Dispatching focus straight at the button passes even if the
    // button is unreachable by keyboard, which is the thing this case exists to rule out. Tabbing
    // exercises the real route: the browser moves focus, focusin bubbles to the wrapper, and the
    // wrapper's onFocus opens the hover text.
    render(<CopyAgentInstructions onCopy={async () => {}} />);
    const button = screen.getByTestId('copy-agent-instructions');
    const tip = screen.getByRole('tooltip');

    expect(tip).toHaveClass('opacity-0');
    await userEvent.tab();
    expect(button).toHaveFocus();
    await waitFor(() => expect(tip).toHaveClass('opacity-100'));

    // Away again. Nothing else here is focusable, so this lands on the body, which is still a
    // real blur of the button.
    await userEvent.tab();
    expect(button).not.toHaveFocus();
    await waitFor(() => expect(tip).toHaveClass('opacity-0'));
  });

  it('names the tooltip as the button description, so it is announced and not just drawn', () => {
    render(<CopyAgentInstructions onCopy={async () => {}} />);
    const button = screen.getByTestId('copy-agent-instructions');
    const tip = screen.getByRole('tooltip');

    expect(button).toHaveAttribute('aria-describedby', tip.id);
    expect(tip.textContent).toMatch(/paste/i);
  });

  it('CONTROL: the tooltip text mentions neither skill URL, so the clipboard assertions above are about the clipboard', () => {
    // Without this, a tooltip that happened to contain the models URL would make the
    // "not bioengine" assertion pass for the wrong reason if it were ever read off the DOM.
    render(<CopyAgentInstructions onCopy={async () => {}} />);
    const tip = screen.getByRole('tooltip');
    expect(tip.textContent).not.toContain(MODELS_SKILL_URL);
    expect(tip.textContent).not.toContain(BIOENGINE_SKILL_URL);
  });
});
