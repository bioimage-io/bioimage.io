import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import ReviewChecklistPanel from './ReviewChecklistPanel';
import ReviewWriter from './ReviewWriter';
import { useReviewChecklist } from '../hooks/useReviewChecklist';
import { generateReviewComment } from '../utils/reviewComment';
import { REVIEW_SECTIONS } from '../utils/reviewChecklist';

// WHAT THIS CAN AND CANNOT SEE.
//
// jsdom applies no CSS, so every Tailwind class here is inert: `hidden xl:block` does not hide
// anything and `sticky` does not stick. So these cases say nothing about the LAYOUT, which is
// the part of this change a person has to look at, and the screenshots on the row are the
// evidence for that. What they do cover is the part a screenshot cannot show: that one set of
// marks is behind both surfaces, that the progress line counts what was actually marked, and
// that a mark made in the panel reaches the generated review rather than a second copy of the
// checklist that happens to look the same.

const TOTAL_ITEMS = REVIEW_SECTIONS.reduce((n, section) => n + section.items.length, 0);

/** The panel, wired the way the review page wires it. */
const PanelHarness: React.FC<{ onOpen?: () => void }> = ({ onOpen = () => {} }) => {
  const checklist = useReviewChecklist();
  return (
    <>
      <ReviewChecklistPanel checklist={checklist} onWriteReview={onOpen} />
      <pre data-testid="generated">
        {generateReviewComment(checklist.sections, checklist.marks, checklist.additionalComments)}
      </pre>
    </>
  );
};

/** The panel and the dialog, sharing one checklist, as the review page builds them. */
const PanelAndDialogHarness: React.FC = () => {
  const checklist = useReviewChecklist();
  return (
    <>
      <ReviewChecklistPanel checklist={checklist} onWriteReview={() => {}} />
      <ReviewWriter isOpen onClose={() => {}} onSubmit={() => {}} checklist={checklist} />
    </>
  );
};

describe('the review checklist panel', () => {
  it('counts nothing before the reviewer has marked anything', () => {
    render(<PanelHarness />);
    expect(screen.getByTestId('review-checklist-progress')).toHaveTextContent(
      `0 of ${TOTAL_ITEMS} checked`,
    );
  });

  it('counts an item the moment it is marked', () => {
    render(<PanelHarness />);
    fireEvent.click(screen.getByLabelText('Fine: License is specified'));
    expect(screen.getByTestId('review-checklist-progress')).toHaveTextContent(
      `1 of ${TOTAL_ITEMS} checked`,
    );
  });

  it('counts a problem as checked too, since the reviewer looked at it', () => {
    render(<PanelHarness />);
    fireEvent.click(screen.getByLabelText('Problem: License is specified'));
    expect(screen.getByTestId('review-checklist-progress')).toHaveTextContent(
      `1 of ${TOTAL_ITEMS} checked`,
    );
  });

  it('stops counting an item whose mark is taken off again', () => {
    render(<PanelHarness />);
    const fine = screen.getByLabelText('Fine: License is specified');
    fireEvent.click(fine);
    fireEvent.click(fine);
    expect(screen.getByTestId('review-checklist-progress')).toHaveTextContent(
      `0 of ${TOTAL_ITEMS} checked`,
    );
  });

  it('puts a problem marked in the panel into the generated review', () => {
    render(<PanelHarness />);
    expect(screen.getByTestId('generated')).toHaveTextContent('');
    fireEvent.click(screen.getByLabelText('Problem: License is specified'));
    expect(screen.getByTestId('generated')).toHaveTextContent('License is specified');
  });

  it('does not put an item marked fine into the list of things to fix', () => {
    // The whole point of the three states: a reviewer who checked something and found it good
    // must not be made to ask the uploader for it.
    render(<PanelHarness />);
    fireEvent.click(screen.getByLabelText('Fine: Tags are relevant and help in discovery'));
    const generated = screen.getByTestId('generated').textContent ?? '';
    const improvements = generated.slice(generated.indexOf('Improvement'));
    expect(improvements).not.toContain('Tags are relevant');
  });

  it('shows the sub-items of an item once it has been marked', () => {
    render(<PanelHarness />);
    expect(screen.queryByLabelText("Fine: Model's purpose and use case")).toBeNull();
    fireEvent.click(screen.getByLabelText('Problem: Description clearly explains model details'));
    expect(screen.getByLabelText("Fine: Model's purpose and use case")).toBeInTheDocument();
  });

  it('asks the page to open the review dialog rather than writing the review itself', () => {
    const onOpen = jest.fn();
    render(<PanelHarness onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Write the review' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('is a landmark with a heading, so it can be reached without a mouse', () => {
    render(<PanelHarness />);
    const panel = screen.getByTestId('review-checklist-panel');
    expect(panel.tagName.toLowerCase()).toBe('aside');
    expect(panel).toHaveAttribute('aria-labelledby', 'review-checklist-heading');
    expect(document.getElementById('review-checklist-heading')).toHaveTextContent('Review Checklist');
  });
});

describe('the panel and the review dialog are one checklist', () => {
  it('a mark made in the panel is already there in the dialog', () => {
    // NOTHING IS ENTERED TWICE. Two components each holding their own useState would both look
    // right on their own and lose a reviewer's work between them, and no screenshot would show
    // it. The dialog's own counts line is the oracle: it is computed from the marks the dialog
    // holds, so if it moves, the dialog really is reading what the panel wrote.
    render(<PanelAndDialogHarness />);
    expect(screen.getByTestId('review-summary-counts')).toHaveTextContent('0 problems, 0 fine');

    // The panel renders its control first, so the first match is the panel's.
    fireEvent.click(screen.getAllByLabelText('Problem: License is specified')[0]);

    expect(screen.getByTestId('review-summary-counts')).toHaveTextContent('1 problem, 0 fine');
  });
});

describe('the panel belongs to the review page', () => {
  const read = (file: string) => readFileSync(path.join(__dirname, file), 'utf8');

  it('is rendered by the review page and by nothing else', () => {
    // A source check rather than a render, because "nowhere else" is a claim about every other
    // page, and rendering them all needs the Hypha store, a router and a signed-in user.
    //
    // EVERY file under src, not a hand-picked few. The first version of this listed five
    // components and would have stayed green if Home.tsx or ArtifactDetails.tsx had started
    // rendering the panel, which is exactly the case it exists to catch.
    const srcRoot = path.join(__dirname, '..');
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(full);
        return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
      });

    const allowed = new Set([
      path.join(__dirname, 'ReviewPublishArtifact.tsx'),
      path.join(__dirname, 'ReviewChecklistPanel.tsx'),
      path.join(__dirname, 'ReviewChecklistPanel.test.tsx'),
    ]);
    const files = walk(srcRoot);
    // The sweep really ran over the tree, rather than over an empty list.
    expect(files.length).toBeGreaterThan(50);

    const importers = files
      .filter(file => !allowed.has(file))
      .filter(file => readFileSync(file, 'utf8').includes('ReviewChecklistPanel'))
      .map(file => path.relative(srcRoot, file));
    expect(importers).toEqual([]);
    expect(read('ReviewPublishArtifact.tsx')).toContain('<ReviewChecklistPanel');
  });

  it('is shown to a reviewer, and only when the page has a checklist to show', () => {
    const source = read('ReviewPublishArtifact.tsx');
    const at = source.indexOf('<ReviewChecklistPanel');
    expect(at).toBeGreaterThan(-1);
    // The guard sits immediately above the element it guards.
    expect(source.slice(Math.max(0, at - 200), at)).toContain('{isReviewer && checklist && (');
  });
});
