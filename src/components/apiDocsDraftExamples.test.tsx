import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { useHyphaStore } from '../store/hyphaStore';
import ApiDocs from './ApiDocs';

// `version: "draft"` is no draft. It records a PUBLISHED version of that name, and uploading a file
// to it is then refused. Only `stage` makes a draft. The page taught the first one, so somebody who
// copied an example published an empty model, if they had the right to, and was refused otherwise.

const pristine = useHyphaStore.getState();

/** The text of every tab and language of the page, by name. */
async function everyPanel(): Promise<Record<string, string>> {
  const { container } = render(<MemoryRouter initialEntries={['/api']}><ApiDocs /></MemoryRouter>);
  const panels: Record<string, string> = {};
  for (const [tab, language] of [
    ['Getting Started', null], ['API Reference', null], ['FAQs', null],
    ['Hypha RPC Client', 'Python'], ['Hypha RPC Client', 'JavaScript'],
  ] as const) {
    await userEvent.click(screen.getByRole('button', { name: tab }));
    if (language) await userEvent.click(screen.getByRole('button', { name: language }));
    panels[`${tab} ${language ?? ''}`.trim()] = container.textContent || '';
  }
  return panels;
}

describe('ApiDocs, how to create a draft', () => {
  afterEach(() => {
    cleanup();
    act(() => { useHyphaStore.setState(pristine, true); });
  });

  it('creates a draft in every example', async () => {
    const panels = await everyPanel();
    const examples = [
      ['Getting Started', /artifact-manager\/create",/],
      ['Hypha RPC Client Python', /artifact_manager\.create\(/],
      ['Hypha RPC Client JavaScript', /artifactManager\.create\(/],
    ] as const;
    for (const [panel, call] of examples) {
      const at = panels[panel].search(call);
      // The call has to be there, or the line after it would pass over nothing.
      expect([panel, at >= 0]).toEqual([panel, true]);
      expect([panel, /\bstage["']?\s*[:=]\s*true/i.test(panels[panel].slice(at, at + 1200))]).toEqual([panel, true]);
    }
  });

  it('never calls a version a draft', async () => {
    const panels = await everyPanel();
    const wrong = Object.entries(panels)
      .filter(([, text]) => /version["']?\s*[:=]\s*["']draft["']|[Vv]ersion( identifier)? or "draft"/.test(text))
      .map(([panel]) => panel);
    expect(wrong).toEqual([]);
  });
});
